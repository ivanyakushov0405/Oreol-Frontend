import asyncio

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse

from backend.accounts.auth import current_user, unauthorized
from backend.chat.presence import hub, publish_welcome
from backend.core.database import add_server_member, db, member_server, server_banned
from backend.servers.routes import server_card_json, server_json
from backend.core.text import to_iso
from backend.voice.routes import rooms_participants

router = APIRouter()

PRIVATE_JOIN_HEADERS = {"Cache-Control": "no-store"}


@router.api_route("/api/servers/{server_id}/join", methods=["GET", "POST"])
async def server_join(server_id: str, request: Request, response: Response):
    user = current_user(request)
    if not user:
        return unauthorized()
    uid = user["id"]
    conn = db()
    try:
        with conn:
            joining = request.method == "POST"
            if joining:
                conn.execute("BEGIN IMMEDIATE")
            srv = conn.execute("SELECT * FROM servers WHERE id = ?", (server_id,)).fetchone()
            if not srv:
                if conn.execute("SELECT 1 FROM deleted_servers WHERE server_id = ?", (server_id,)).fetchone():
                    return JSONResponse({"error": "Сервер был удален"}, status_code=410)
                return JSONResponse({"error": "Сервер не найден"}, status_code=404)
            if server_banned(conn, server_id, uid):
                return JSONResponse({"error": "Вы заблокированы на этом сервере"}, status_code=403, headers=PRIVATE_JOIN_HEADERS)
            member = bool(member_server(conn, uid, server_id))
            grant = None
            if srv["private"]:
                response.headers.update(PRIVATE_JOIN_HEADERS)
            if srv["private"] and not member:
                grant = conn.execute(
                    "SELECT expires_at, expires_at <= CURRENT_TIMESTAMP AS expired "
                    "FROM server_personal_invites WHERE server_id = ? AND user_id = ?", (server_id, uid),
                ).fetchone()
                if not grant:
                    return JSONResponse(
                        {"error": "Сервер недоступен по прямой ссылке"}, status_code=404, headers=PRIVATE_JOIN_HEADERS,
                    )
                if grant["expired"]:
                    return JSONResponse({"error": "Приглашение истекло"}, status_code=410, headers=PRIVATE_JOIN_HEADERS)
            if joining:
                ids = add_server_member(conn, server_id, uid)
                if grant:
                    conn.execute(
                        "DELETE FROM server_personal_invites WHERE server_id = ? AND user_id = ?", (server_id, uid),
                    )
                conn.commit()
                if ids:
                    await hub.broadcast_presence()
                await publish_welcome(ids)
                return {"server": server_json(conn, srv)}
            usernames = {
                row["username"] for row in conn.execute(
                    "SELECT u.username FROM server_members m JOIN users u ON u.id = m.user_id WHERE m.server_id = ?",
                    (srv["id"],),
                )
            }
            voice_rooms = [row["lk_room"] for row in conn.execute(
                "SELECT lk_room FROM channels WHERE server_id = ? AND kind = 'voice' AND lk_room IS NOT NULL",
                (srv["id"],),
            )]
            result = {"serverId": srv["id"], "card": server_card_json(srv), "memberCount": len(usernames),
                      "member": member}
            if grant:
                result["expiresAt"] = to_iso(grant["expires_at"])
    finally:
        conn.close()
    result["onlineCount"] = len(usernames.intersection(hub.statuses()))
    try:
        participants = await asyncio.wait_for(rooms_participants(voice_rooms), timeout=2)
    except asyncio.TimeoutError:
        participants = {}
    result["voiceCount"] = len({person["identity"] for people in participants.values() for person in people})
    return result
