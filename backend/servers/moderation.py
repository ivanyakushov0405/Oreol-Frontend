import asyncio
import time
from contextlib import closing

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from livekit import api

from backend.accounts.auth import current_user, public_user, unauthorized
from backend.chat.presence import hub
from backend.core.config import LK_API_KEY, LK_API_SECRET, LK_API_URL
from backend.core.database import db, member_server, remove_server_member, set_member_restriction
from backend.core.http import json_body
from backend.servers.routes import close_member_connections, server_json
from backend.voice.routes import NON_MIC_SOURCES, disconnect_voice_participant

router = APIRouter(prefix="/api/servers/{server_id}")
OWNER_ERROR = "Управлять участниками может только владелец сервера"
VOICE_ERROR = "Не удалось выполнить действие в голосовом канале"
moderation_lock = asyncio.Lock()


def error(message: str, status: int):
    return JSONResponse({"error": message}, status_code=status)


def owned_server(conn, server_id: str, user):
    server = member_server(conn, user["id"], server_id)
    return server if server and server["owner_id"] == user["id"] else None


@router.get("/bans")
async def bans(server_id: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    with closing(db()) as conn:
        if not owned_server(conn, server_id, user):
            return error(OWNER_ERROR, 403)
        rows = conn.execute(
            "SELECT u.* FROM server_bans b JOIN users u ON u.id = b.user_id WHERE b.server_id = ? "
            "ORDER BY u.display_name COLLATE NOCASE", (server_id,),
        )
        return {"bans": [public_user(row) for row in rows]}


@router.delete("/bans/{username}")
async def unban(server_id: str, username: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    async with moderation_lock:
        with closing(db()) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            if not owned_server(conn, server_id, user):
                return error(OWNER_ERROR, 403)
            conn.execute(
                "DELETE FROM server_bans WHERE server_id = ? AND user_id = (SELECT id FROM users WHERE username = ?)",
                (server_id, username),
            )
    return {"ok": True}


@router.post("/members/{username}/moderation")
async def moderate(server_id: str, username: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    data = await json_body(request)
    action = data.get("action")
    async with moderation_lock:
        with closing(db()) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            server = owned_server(conn, server_id, user)
            if not server:
                return error(OWNER_ERROR, 403)
            member = conn.execute(
                "SELECT m.user_id, u.username, COALESCE(r.voice_muted, 0) AS voice_muted, "
                "COALESCE(r.voice_deafened, 0) AS voice_deafened FROM server_members m JOIN users u ON u.id = m.user_id "
                "LEFT JOIN server_member_restrictions r ON r.server_id = m.server_id AND r.user_id = m.user_id "
                "WHERE m.server_id = ? AND u.username = ? AND m.user_id != ?",
                (server_id, username, user["id"]),
            ).fetchone()
            if not member:
                return error("Участник не найден", 404)
            username = member["username"]
            uid = member["user_id"]
            if action in ("kick", "ban"):
                if action == "ban":
                    conn.execute("INSERT OR IGNORE INTO server_bans VALUES (?, ?)", (server_id, uid))
                conn.execute("DELETE FROM server_personal_invites WHERE server_id = ? AND user_id = ?", (server_id, uid))
                remove_server_member(conn, server, uid)
                channels = conn.execute("SELECT room, lk_room FROM channels WHERE server_id = ?", (server_id,)).fetchall()
                updated = server_json(conn, server)
            elif action == "timeout":
                seconds = data.get("seconds")
                if type(seconds) is not int or not 0 <= seconds <= 7 * 86400:
                    return error("Недопустимый срок тайм-аута", 400)
                until = int(time.time()) + seconds if seconds else None
                set_member_restriction(conn, server_id, uid, "timeout_until", until)
            elif action in ("mute", "deafen", "move", "disconnect"):
                rooms = {
                    row["room"]: row["lk_room"] for row in conn.execute(
                        "SELECT room, lk_room FROM channels WHERE server_id = ? AND kind = 'voice'", (server_id,),
                    )
                }
                source = data.get("room")
                destination = data.get("destination")
                if not isinstance(source, str) or source not in rooms or (
                    action == "move" and (not isinstance(destination, str) or destination not in rooms or source == destination)
                ):
                    return error("Голосовой канал не найден", 404)
                if action in ("mute", "deafen") and type(data.get("enabled")) is not bool:
                    return error("Недопустимое действие модерации", 400)
            else:
                return error("Недопустимое действие модерации", 400)

        if action in ("kick", "ban"):
            await hub.send_direct_users({"type": "server-removed", "serverId": server_id, "banned": action == "ban"}, uid)
            await close_member_connections(username, [channel["room"] for channel in channels])
            await hub.send_members(server_id, {"type": "server-member-removed", "serverId": server_id, "username": username})
            await hub.send_members(server_id, {"type": "server", "server": updated})
            await hub.broadcast_presence()
            complete = await disconnect_voice_participant(username, [ch["lk_room"] for ch in channels if ch["lk_room"]])
            return {"ok": True, "voiceFailed": not complete}
        if action == "timeout":
            payload = {"type": "server-timeout", "serverId": server_id, "username": username, "timeoutUntil": until}
            await hub.send_direct_users(payload, uid, user["id"])
            return {"ok": True}
        return await moderate_voice(action, data, server_id, member, username, rooms[source])


async def moderate_voice(action, data, server_id, member, username, lk_room):
    if not LK_API_KEY or not LK_API_SECRET:
        return error("LiveKit не настроен на сервере", 503)
    uid = member["user_id"]
    if action == "move" and not hub.direct_watchers.get(uid):
        return error("Приложение участника не подключено", 409)
    identity = api.RoomParticipantIdentity(room=lk_room, identity=username)
    column = {"mute": "voice_muted", "deafen": "voice_deafened"}.get(action)
    if column:
        with closing(db()) as conn, conn:
            set_member_restriction(conn, server_id, uid, column, data["enabled"])
    updated = False
    try:
        async with api.LiveKitAPI(LK_API_URL, LK_API_KEY, LK_API_SECRET) as lk:
            if action in ("move", "disconnect"):
                await lk.room.remove_participant(identity)
            else:
                enabled = data["enabled"]
                participant = await lk.room.get_participant(identity)
                permission = participant.permission
                if action == "mute":
                    permission.can_publish = True
                    permission.ClearField("can_publish_sources")
                    if enabled:
                        permission.can_publish_sources.extend(getattr(api.TrackSource, source.upper()) for source in NON_MIC_SOURCES)
                else:
                    permission.can_subscribe = not enabled
                await lk.room.update_participant(api.UpdateParticipantRequest(
                    room=lk_room, identity=username, permission=permission,
                ))
                updated = True
    except api.TwirpError as exc:
        if exc.code == api.TwirpErrorCode.NOT_FOUND:
            return error("Участник больше не в этом голосовом канале", 409)
        print(f"voice moderation {action}: {exc}")
        return error(VOICE_ERROR, 502)
    except Exception as exc:
        print(f"voice moderation {action}: {exc}")
        return error(VOICE_ERROR, 502)
    finally:
        if column and not updated:
            with closing(db()) as conn, conn:
                if conn.execute("SELECT 1 FROM server_member_restrictions WHERE server_id = ? AND user_id = ?", (server_id, uid)).fetchone():
                    set_member_restriction(conn, server_id, uid, column, member[column])

    if action == "move":
        delivered = await hub.send_direct_users({
            "type": "voice-move", "serverId": server_id, "source": data["room"], "destination": data["destination"],
        }, uid)
        if not delivered:
            return error("Участник отключён. Переподключение в другой канал не удалось", 409)
    elif action == "disconnect":
        await hub.send_direct_users({"type": "voice-disconnect", "serverId": server_id, "source": data["room"]}, uid)
    await hub.send_members(server_id, {"type": "voice", "user": username})
    return {"ok": True}
