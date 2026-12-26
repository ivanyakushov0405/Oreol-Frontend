import asyncio
from contextlib import closing
from dataclasses import dataclass, field
from time import monotonic
from uuid import uuid4

from fastapi import WebSocket

from backend.chat.messages import save_system_message, update_call_message
from backend.chat.presence import hub
from backend.core.config import LK_API_KEY, LK_API_SECRET
from backend.core.database import DIRECT_BLOCKED_ERROR, db, direct_chat_blocked, member_direct_chat


@dataclass
class Call:
    id: str
    room: str
    caller: int
    receiver: int
    names: dict[int, str]
    sockets: dict[int, WebSocket]
    ringing: bool = True
    media_checks: dict[int, object] = field(default_factory=dict)
    message_id: int | None = None
    answered_at: float | None = None
    started_at: float = field(default_factory=monotonic)

    def peer(self, uid: int) -> int:
        return self.receiver if uid == self.caller else self.caller


calls: dict[int, Call] = {}
rooms: dict[str, Call] = {}


async def emit(ws, state, call=None, peer=None, reason=None, *, peer_joined=False):
    try:
        await ws.send_json({"type": "call", "state": state, "id": call.id if call else None,
                            "room": call.room if call else None, "peer": peer, "reason": reason,
                            "peerJoined": peer_joined,
                            "elapsedMs": max(0, int((monotonic() - call.started_at) * 1000)) if call else None})
    except (RuntimeError, OSError):
        pass


async def publish(call, uid, target=None):
    peer_id = call.peer(uid)
    peer = call.names[peer_id]
    for ws in (target,) if target else tuple(hub.direct_watchers.get(uid, ())):
        if ws is call.sockets.get(uid):
            state = "outgoing" if call.ringing else "active"
        elif not call.sockets or uid in call.sockets:
            state = "ended"
        else:
            state = "incoming" if call.ringing and uid == call.receiver else "available"
        await emit(ws, state, call, peer, peer_joined=peer_id in call.sockets)


async def restore_calls(uid, ws, resume_id):
    for call in tuple(rooms.values()):
        if uid not in call.names:
            continue
        if uid in call.sockets and call.id == resume_id:
            previous = call.sockets[uid]
            call.sockets[uid] = ws
            expect_media(call, uid)
            if previous is not ws and previous in hub.direct_watchers.get(uid, ()):
                await emit(previous, "ended", call, call.names[call.peer(uid)])
        await publish(call, uid, ws)
    if resume_id:
        active = calls.get(uid)
        if not active or active.id != resume_id or active.sockets.get(uid) is not ws:
            await ws.send_json({"type": "call-resume-missed", "id": resume_id})


def detach(call, uid):
    was_ringing = call.ringing
    del call.sockets[uid], calls[uid]
    call.media_checks.pop(uid, None)
    call.ringing = False
    closed = not call.sockets
    if closed:
        rooms.pop(call.room, None)
    return was_ringing, closed


async def publish_leave(call, uid, was_ringing, closed):
    if closed:
        if call.answered_at is not None:
            await update_call_log(call, "call-finished", max(1, int(monotonic() - call.answered_at)))
        elif was_ringing:
            await update_call_log(call, "call-unanswered")
    await publish(call, uid)
    await publish(call, call.peer(uid))
    if closed:
        from backend.voice.routes import close_voice_room
        asyncio.create_task(close_voice_room(call.id))


async def leave(call, uid, ws):
    if call.sockets.get(uid) is ws:
        await publish_leave(call, uid, *detach(call, uid))


async def end_after_disconnect(call, uid, ws):
    from backend.voice.routes import voice_identity_present

    await asyncio.sleep(15)
    if call.sockets.get(uid) is not ws:
        return
    # Mobile browsers can suspend the chat socket while WebRTC is still active.
    # The existing media watcher handles a later disconnect.
    if await voice_identity_present(call.id, call.names[uid]) is not True:
        await leave(call, uid, ws)


async def watch_media(call, uid, check):
    from backend.voice.routes import voice_identity_present

    while call.media_checks.get(uid) is check:
        await asyncio.sleep(30)
        if call.media_checks.get(uid) is not check:
            return
        present = await voice_identity_present(call.id, call.names[uid])
        if present is False and call.media_checks.get(uid) is check:
            await leave(call, uid, call.sockets[uid])
            return


def expect_media(call, uid):
    check = call.media_checks[uid] = object()
    asyncio.create_task(watch_media(call, uid, check))


async def stop_ringing(call, *, declined=False):
    if rooms.get(call.room) is call and call.ringing:
        call.ringing = False
        await update_call_log(call, "call-declined" if declined else "call-unanswered")
        await publish(call, call.caller)
        await publish(call, call.receiver)


async def broadcast_call_message(call, message, event_type):
    await hub.send(call.room, {"type": event_type, "message": message})
    await hub.send_direct(call.room, {"type": "call-message", "message": message, "update": event_type == "update"})


async def update_call_log(call, kind, duration=None):
    if call.message_id is None:
        return
    message = update_call_message(call.room, call.message_id, kind, duration)
    if message:
        await broadcast_call_message(call, message, "update")


async def expire(call):
    await asyncio.sleep(45)
    await stop_ringing(call)


async def line_busy(uid, ws, data):
    current = calls.get(uid)
    if not current:
        return False
    owner = current.sockets[uid]
    # An explicit join can replace a call hidden from the requesting client.
    if owner is not ws or ("activeId" in data and data["activeId"] != current.id):
        await leave(current, uid, owner)
        current = calls.get(uid)
        if not current:
            return False
    if current.sockets.get(uid) is ws:
        await publish(current, uid, ws)
    await emit(ws, "error", reason="Линия занята")
    return True


async def handle_call(user, ws, data):
    uid = user["id"]
    action = data.get("action")
    if action == "start":
        if not LK_API_KEY or not LK_API_SECRET:
            return await emit(ws, "error", reason="LiveKit не настроен на сервере")
        with closing(db()) as conn:
            chat = member_direct_chat(conn, uid, str(data.get("room") or ""))
            if not chat:
                return await emit(ws, "error", reason="Личный чат не найден")
            if direct_chat_blocked(conn, chat):
                return await emit(ws, "error", reason=DIRECT_BLOCKED_ERROR)
            peer = chat["second_id"] if uid == chat["first_id"] else chat["first_id"]
            recipient = conn.execute("SELECT username, status FROM users WHERE id = ?", (peer,)).fetchone()
        call = rooms.get(chat["room"])
        if not call:
            if recipient["status"] == "dnd":
                return await emit(ws, "error", reason="У собеседника включён режим «Не беспокоить»")
            if await line_busy(uid, ws, data):
                return
            call = rooms.get(chat["room"])
        if not call:
            call = Call("call-" + uuid4().hex, chat["room"], uid, peer,
                        {uid: user["username"], peer: recipient["username"]}, {uid: ws})
            message = save_system_message(call.room, call.names[uid], "call-started")
            call.message_id = message["id"]
            rooms[call.room] = calls[uid] = call
            expect_media(call, uid)
            asyncio.create_task(expire(call))
            await broadcast_call_message(call, message, "message")
            await publish(call, uid)
            await publish(call, peer)
            return
        action = "accept"
    else:
        call = rooms.get(str(data.get("room") or ""))
        if not call or call.id != data.get("id") or uid not in call.names:
            return
    if action == "accept":
        with closing(db()) as conn:
            chat = member_direct_chat(conn, uid, call.room)
            if not chat or direct_chat_blocked(conn, chat):
                return await emit(ws, "error", reason=DIRECT_BLOCKED_ERROR)
        if calls.get(uid) is call:
            previous = call.sockets[uid]
            call.sockets[uid] = ws
            expect_media(call, uid)
            if previous is not ws:
                await emit(previous, "ended", call, call.names[call.peer(uid)])
            await publish(call, uid, ws)
            return
        current = calls.get(uid)
        previous = detach(current, uid) if current else None
        call.sockets[uid] = ws
        calls[uid] = call
        expect_media(call, uid)
        call.ringing = False
        if call.answered_at is None:
            call.answered_at = monotonic()
            await update_call_log(call, "call-answered")
        if current and previous is not None:
            await publish_leave(current, uid, *previous)
        await publish(call, uid)
        await publish(call, call.peer(uid))
    elif action == "end":
        if uid in call.sockets:
            await leave(call, uid, ws)
        elif uid == call.receiver:
            await stop_ringing(call, declined=True)
