import asyncio
import json
from contextlib import closing
from uuid import uuid4

from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
from starlette.websockets import WebSocketDisconnected

from backend.accounts.auth import SESSION_COOKIE, current_user, public_user, same_origin, unauthorized, user_by_token
from backend.chat.messages import delete_room_data, reply_text, save_message_v2
from backend.media.attachments import purge_s3_keys
from backend.chat.presence import hub
from backend.core.database import DIRECT_BLOCKED_ERROR, db, direct_chat_blocked, member_direct_chat, member_server, server_banned
from backend.core.http import json_body
from backend.core.text import to_iso

from backend.voice.direct_calls import calls, end_after_disconnect, handle_call, restore_calls

router = APIRouter()


@router.websocket("/api/direct-chats/events")
async def direct_chat_events(websocket: WebSocket):
    if not same_origin(websocket.headers):
        await websocket.close(code=4403)
        return
    user = user_by_token(websocket.cookies.get(SESSION_COOKIE))
    if not user:
        await websocket.close(code=4401)
        return
    await websocket.accept()
    uid = user["id"]
    watchers = hub.direct_watchers.setdefault(uid, set())
    watchers.add(websocket)
    try:
        with closing(db()) as conn:
            memberships = conn.execute(
                "SELECT m.server_id, r.timeout_until FROM server_members m LEFT JOIN server_member_restrictions r "
                "ON r.server_id = m.server_id AND r.user_id = m.user_id WHERE m.user_id = ?", (uid,),
            ).fetchall()
        await websocket.send_json({
            "type": "server-memberships",
            "timeouts": {m["server_id"]: m["timeout_until"] for m in memberships},
        })
        await hub.join_presence(websocket, user["username"], websocket.query_params.get("hidden") == "1")
        await restore_calls(uid, websocket, websocket.query_params.get("resumeCall"))
        while True:
            try:
                data = json.loads(await websocket.receive_text())
            except ValueError:
                continue
            if isinstance(data, dict):
                if data.get("type") == "call":
                    await handle_call(user, websocket, data)
                elif data.get("type") == "hidden":
                    await hub.set_hidden(websocket, user["username"], bool(data.get("on")))
                elif data.get("type") == "ping":
                    await websocket.send_json({"type": "pong"})
    except (WebSocketDisconnect, WebSocketDisconnected):
        pass
    finally:
        watchers.discard(websocket)
        if not watchers:
            hub.direct_watchers.pop(uid, None)
        await hub.set_hidden(websocket, user["username"], True)
        call = calls.get(uid)
        if call and call.sockets.get(uid) is websocket:
            asyncio.create_task(end_after_disconnect(call, uid, websocket))


COMMON_SERVERS_COUNT = (
    "SELECT COUNT(*) FROM server_members mine "
    "JOIN server_members peer ON peer.server_id = mine.server_id "
    "WHERE mine.user_id = ? AND peer.user_id = "
)


@router.get("/api/direct-chats")
def direct_chats(request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    uid = user["id"]
    with closing(db()) as conn:
        rows = conn.execute(
            "SELECT d.room, u.*, s.pinned, m.content, m.id AS message_id, m.timestamp, m.username AS author, "
            f"({COMMON_SERVERS_COUNT}u.id) AS common_servers, "
            "b.user_id IS NOT NULL AS blocked_by_me, "
            "(b.user_id IS NOT NULL OR reverse_block.user_id IS NOT NULL) AS messaging_blocked, "
            "COALESCE(peer_read.last_id >= m.id, 0) AS peer_read, "
            "(SELECT COUNT(*) FROM messages unread WHERE unread.room = d.room AND unread.sys IS NULL "
            "AND unread.username != ? AND unread.id > COALESCE(r.last_id, 0) "
            "AND NOT EXISTS (SELECT 1 FROM message_hidden h WHERE h.user_id = ? AND h.message_id = unread.id)) AS unread "
            "FROM direct_chats d JOIN users u ON u.id = CASE WHEN d.first_id = ? THEN d.second_id ELSE d.first_id END "
            "LEFT JOIN user_blocks b ON b.user_id = ? AND b.blocked_id = u.id "
            "LEFT JOIN user_blocks reverse_block ON reverse_block.user_id = u.id AND reverse_block.blocked_id = ? "
            "LEFT JOIN chat_reads r ON r.room = d.room AND r.user_id = ? "
            "LEFT JOIN direct_list_settings s ON s.room = d.room AND s.user_id = ? "
            "LEFT JOIN chat_reads peer_read ON peer_read.room = d.room AND peer_read.user_id = u.id "
            "LEFT JOIN messages m ON m.id = (SELECT recent.id FROM messages recent "
            "WHERE recent.room = d.room AND recent.sys IS NULL AND NOT EXISTS "
            "(SELECT 1 FROM message_hidden h WHERE h.user_id = ? AND h.message_id = recent.id) "
            "ORDER BY recent.id DESC LIMIT 1) "
            "WHERE ? IN (d.first_id, d.second_id) AND (s.hidden_through IS NULL OR m.id > s.hidden_through) "
            "ORDER BY COALESCE(s.pinned, 0) DESC, m.id DESC, u.username",
            (uid, user["username"], uid, uid, uid, uid, uid, uid, uid, uid),
        ).fetchall()
        return {"chats": [{
            "room": row["room"], "user": public_user(row), "unread": row["unread"], "timestamp": to_iso(row["timestamp"]),
            "lastMessageId": row["message_id"], "author": row["author"],
            "commonServers": row["common_servers"],
            "blockedByMe": bool(row["blocked_by_me"]), "messagingBlocked": bool(row["messaging_blocked"]),
            "read": bool(row["peer_read"]), "pinned": bool(row["pinned"]),
            "preview": reply_text(conn, {"id": row["message_id"], "content": row["content"]}) if row["message_id"] else "",
        } for row in rows]}


def get_or_create_direct_room(conn, pair: tuple[int, int]):
    created = conn.execute(
        "INSERT INTO direct_chats (room, first_id, second_id) VALUES (?, ?, ?) "
        "ON CONFLICT (first_id, second_id) DO NOTHING",
        (f"dm-{uuid4().hex}", *pair),
    ).rowcount
    room = conn.execute("SELECT room FROM direct_chats WHERE first_id = ? AND second_id = ?", pair).fetchone()["room"]
    return room, created


@router.post("/api/direct-chats/{username}")
async def open_direct_chat(username: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        peer = conn.execute("SELECT * FROM users WHERE username = ? AND id != ?", (username, user["id"])).fetchone()
        if not peer:
            return JSONResponse({"error": "Пользователь не найден"}, status_code=404)
        pair = tuple(sorted((user["id"], peer["id"])))
        room, created = get_or_create_direct_room(conn, pair)
        restored = conn.execute("UPDATE direct_list_settings SET hidden_through = NULL WHERE room = ? AND user_id = ? AND hidden_through IS NOT NULL", (room, user["id"])).rowcount
        common_servers = conn.execute(COMMON_SERVERS_COUNT + "?", (user["id"], peer["id"])).fetchone()[0]
        blocks = {row["user_id"] for row in conn.execute(
            "SELECT user_id FROM user_blocks WHERE (user_id, blocked_id) IN ((?, ?), (?, ?))",
            (user["id"], peer["id"], peer["id"], user["id"]),
        )}
    if created or restored:
        await hub.nudge_unread(room)
    return {
        "room": room, "user": public_user(peer), "commonServers": common_servers,
        "blockedByMe": user["id"] in blocks, "messagingBlocked": bool(blocks),
    }


def update_user_block(conn, uid: int, peer: int, blocked: bool) -> dict:
    if blocked:
        conn.execute("INSERT OR IGNORE INTO user_blocks (user_id, blocked_id) VALUES (?, ?)", (uid, peer))
        conn.execute(
            "DELETE FROM friend_requests WHERE (sender_id, recipient_id) IN ((?, ?), (?, ?))",
            (uid, peer, peer, uid),
        )
        conn.execute(
            "DELETE FROM user_friends WHERE (user_id, friend_id) IN ((?, ?), (?, ?))",
            (uid, peer, peer, uid),
        )
    else:
        conn.execute("DELETE FROM user_blocks WHERE user_id = ? AND blocked_id = ?", (uid, peer))
    messaging_blocked = blocked or bool(conn.execute(
        "SELECT 1 FROM user_blocks WHERE (user_id, blocked_id) = (?, ?)", (peer, uid),
    ).fetchone())
    return {"blockedByMe": blocked, "messagingBlocked": messaging_blocked}


@router.put("/api/direct-chats/{room}/block")
@router.delete("/api/direct-chats/{room}/block")
async def change_direct_block(room: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    uid = user["id"]
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        chat = member_direct_chat(conn, uid, room)
        if not chat:
            return JSONResponse({"error": "Личный чат не найден"}, status_code=404)
        peer = chat["second_id"] if chat["first_id"] == uid else chat["first_id"]
        state = update_user_block(conn, uid, peer, request.method == "PUT")
    await hub.nudge_unread(room)
    await hub.send_direct_users({"type": "friends"}, uid, peer)
    return state


@router.put("/api/blocked/{username}")
@router.delete("/api/blocked/{username}")
async def change_user_block(username: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    uid = user["id"]
    blocked = request.method == "PUT"
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT id FROM users WHERE username = ? AND id != ?", (username, uid),
        ).fetchone()
        if not row:
            if not blocked:
                return {"ok": True, "blockedByMe": False, "messagingBlocked": False}
            return JSONResponse({"error": "Пользователь не найден"}, status_code=404)
        peer = row["id"]
        state = update_user_block(conn, uid, peer, blocked)
        chat = conn.execute(
            "SELECT room FROM direct_chats WHERE (first_id, second_id) = (?, ?)", tuple(sorted((uid, peer))),
        ).fetchone()
    if chat:
        await hub.nudge_unread(chat["room"])
    await hub.send_direct_users({"type": "friends"}, uid, peer)
    return {"ok": True, **state}


@router.put("/api/direct-chats/{room}/list-action/{action}")
async def direct_list_action(room: str, action: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        chat = member_direct_chat(conn, user["id"], room)
        if action not in ("pin", "unpin", "remove", "remove-both") or not chat:
            return JSONResponse({"error": "Личный чат не найден"}, status_code=404)
        hidden = None
        deleted = []
        orphans = []
        owners = (chat["first_id"], chat["second_id"]) if action == "remove-both" else (user["id"],)
        if action in ("remove", "remove-both"):
            hidden = conn.execute("SELECT COALESCE(MAX(id), 0) FROM messages WHERE room = ?", (room,)).fetchone()[0]
            if action == "remove-both":
                deleted, orphans = delete_room_data(conn, room)
            else:
                deleted = [row[0] for row in conn.execute("SELECT id FROM messages WHERE room = ?", (room,))]
                conn.execute("INSERT OR IGNORE INTO message_hidden (user_id, message_id) "
                             "SELECT ?, id FROM messages WHERE room = ?", (user["id"], room))
            conn.executemany("INSERT INTO chat_reads (user_id, room, last_id) VALUES (?, ?, ?) "
                         "ON CONFLICT(user_id, room) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)",
                         [(uid, room, hidden) for uid in owners])
        conn.executemany("INSERT INTO direct_list_settings (room, user_id, pinned, hidden_through) VALUES (?, ?, ?, ?) "
                     "ON CONFLICT(room, user_id) DO UPDATE SET pinned = excluded.pinned, hidden_through = excluded.hidden_through",
                     [(room, uid, int(action == "pin"), hidden) for uid in owners])
    if deleted:
        payload = {"type": "deleted", "ids": deleted}
        if action == "remove-both":
            await hub.send(room, payload)
        else:
            await hub.send_user(room, user["username"], payload)
    if orphans:
        purge_s3_keys(orphans)
    await hub.nudge_unread(room)
    return {"ok": True}


@router.post("/api/servers/{server_id}/invite-friend/{room}")
async def invite_friend(server_id: str, room: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        server = member_server(conn, user["id"], server_id)
        if not server or server["private"]:
            return JSONResponse({"error": "Пригласить друзей можно только на публичный сервер"}, status_code=403)
        chat = member_direct_chat(conn, user["id"], room)
        if not chat:
            return JSONResponse({"error": "Личный чат не найден"}, status_code=404)
        peer_id = chat["second_id"] if chat["first_id"] == user["id"] else chat["first_id"]
        if server_banned(conn, server_id, peer_id):
            return JSONResponse({"error": "Пользователь заблокирован на этом сервере"}, status_code=403)
        if direct_chat_blocked(conn, chat):
            return JSONResponse({"error": DIRECT_BLOCKED_ERROR}, status_code=403)
        link = str(request.base_url.replace(path=f"/servers/{server_id}"))
        message = save_message_v2(room, user["username"], link, None, owner_id=user["id"], connection=conn)
        if not message:
            return JSONResponse({"error": "Не удалось отправить приглашение"}, status_code=409)
    await hub.send(room, {"type": "message", "message": message})
    await hub.nudge_unread(room, message)
    return {"ok": True}


@router.post("/api/servers/{server_id}/invites", status_code=201)
async def send_server_invite(server_id: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    value = (await json_body(request)).get("username")
    username = value.strip().removeprefix("@").strip() if isinstance(value, str) else ""
    uid = user["id"]
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        server = member_server(conn, uid, server_id)
        if not server:
            return JSONResponse({"error": "Вы не участник этого сервера"}, status_code=403)
        if server["private"] and server["owner_id"] != uid:
            return JSONResponse({"error": "Приглашениями приватного сервера управляет только владелец"}, status_code=403)
        peer = conn.execute("SELECT id FROM users WHERE username = ? AND id != ?", (username, uid)).fetchone()
        if not peer:
            return JSONResponse({"error": "Пользователь не найден"}, status_code=404)
        peer_id = peer["id"]
        if server_banned(conn, server_id, peer_id):
            return JSONResponse({"error": "Пользователь заблокирован на этом сервере"}, status_code=403)
        if server["private"] and member_server(conn, peer_id, server_id):
            return JSONResponse({"error": "Пользователь уже состоит на сервере"}, status_code=409)
        if direct_chat_blocked(conn, {"first_id": uid, "second_id": peer_id}):
            return JSONResponse({"error": DIRECT_BLOCKED_ERROR}, status_code=403)
        room, _ = get_or_create_direct_room(conn, tuple(sorted((uid, peer_id))))
        link = str(request.base_url.replace(path=f"/servers/{server_id}"))
        message = save_message_v2(room, user["username"], link, None, owner_id=uid, connection=conn)
        if not message:
            conn.rollback()
            return JSONResponse({"error": "Не удалось отправить приглашение"}, status_code=409)
        if server["private"]:
            conn.execute(
                "INSERT INTO server_personal_invites (server_id, user_id, expires_at) "
                "VALUES (?, ?, datetime('now', '+7 days')) "
                "ON CONFLICT (server_id, user_id) DO UPDATE SET expires_at = excluded.expires_at",
                (server_id, peer_id),
            )
    await hub.send(room, {"type": "message", "message": message})
    await hub.nudge_unread(room, message)
    return {"ok": True}
