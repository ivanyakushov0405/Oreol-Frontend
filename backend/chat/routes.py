import asyncio
import json
import re
import urllib.parse

from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse

from backend.media.attachments import MAX_PHOTOS, att_json, drop_attachments, purge_s3_keys
from backend.accounts.auth import SESSION_COOKIE, current_user, same_origin, unauthorized, user_by_token
from backend.core.database import CHAT_TIMEOUT_ERROR, chat_timeout, db, direct_chat_blocked, member_chat, welcome_room
from backend.chat.messages import (
    MAX_REACTIONS_PER_USER,
    MSG_COLS,
    REACTION_EMOJI,
    as_ids,
    chat_conn,
    get_history_v2,
    get_message,
    get_pinned,
    get_reads,
    join_floor,
    join_floor_in,
    mark_read,
    msg_json,
    reactions_of,
    save_message_v2,
    save_system_message,
)
from backend.chat.presence import hub
from backend.core.text import MAX_MESSAGE_LEN, clean_text, to_iso

router = APIRouter()

@router.websocket("/api/ws/{room}")
async def api_ws(websocket: WebSocket, room: str):
    if not same_origin(websocket.headers):
        await websocket.close(code=4403)
        return
    await websocket.accept()
    # the cookie arrives with the handshake; tabs opened before the cookie switch send {"type":"auth"} first
    token = websocket.cookies.get(SESSION_COOKIE) or websocket.query_params.get("token")
    if not token:
        try:
            first = json.loads(await asyncio.wait_for(websocket.receive_text(), timeout=10))
            token = first.get("token") if isinstance(first, dict) and first.get("type") == "auth" else None
        except (asyncio.TimeoutError, WebSocketDisconnect, ValueError):
            token = None
    row = user_by_token(token if isinstance(token, str) else None)
    user = row["username"] if row else ""
    conn = db()
    channel = member_chat(conn, row["id"], room) if row else None
    timeout_until = chat_timeout(conn, channel, row["id"]) if channel else None
    conn.close()
    if not channel:
        await websocket.close(code=4400)
        return

    uid = row["id"]
    is_welcome = "server_id" in channel.keys() and room == welcome_room(channel["server_id"])
    history = get_history_v2(room, limit=101, user_id=uid)
    await websocket.send_json(
        {
            "type": "history",
            "messages": history[-100:],
            "more": len(history) > 100,
            "pinned": get_pinned(room, uid),
            "reads": get_reads(room),
            "floor": join_floor(uid, room),
            "timeoutUntil": timeout_until,
        }
    )
    conn = db()
    still_member = member_chat(conn, uid, room)
    conn.close()
    if not still_member:
        await websocket.close(code=4404)
        return
    await hub.join(websocket, room, user)
    try:
        while True:
            raw = await websocket.receive_text()
            try:
                data = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(data, dict):
                continue
            kind = data.get("type")
            if kind in ("message", "edit", "react", "pin", "delete", "forward", "read", "typing"):
                conn = db()
                allowed = member_chat(conn, uid, room)
                timeout_until = chat_timeout(conn, allowed, uid) if allowed and kind in ("message", "edit", "typing") else None
                conn.close()
                if not allowed:
                    await websocket.close(code=4404)
                    break
                if timeout_until:
                    if kind != "typing":
                        await websocket.send_json({"type": "chat-timeout", "timeoutUntil": timeout_until, "error": CHAT_TIMEOUT_ERROR})
                    continue
            if is_welcome and kind not in ("read", "react"):
                continue
            if kind == "message":
                content = clean_text(str(data.get("content", ""))).strip()[:MAX_MESSAGE_LEN]
                reply_to = as_ids(data.get("reply_to"))[:1] if data.get("reply_to") is not None else []
                photos = as_ids(data.get("attachments") or [])[:MAX_PHOTOS]
                if content or photos:
                    msg = save_message_v2(
                        room, user, content, reply_to[0] if reply_to else None, owner_id=uid, attachment_ids=photos
                    )
                    if msg:
                        payload = {"type": "message", "message": msg}
                        send_id = data.get("clientSendId")
                        if isinstance(send_id, str) and 0 < len(send_id) <= 64:
                            await hub.send(room, payload, skip=websocket)
                            try:
                                await websocket.send_json({**payload, "clientSendId": send_id})
                            finally:
                                await hub.nudge_unread(room, msg)
                        else:
                            await hub.send(room, payload)
                            await hub.nudge_unread(room, msg)
            elif kind == "edit":
                content = clean_text(str(data.get("content", ""))).strip()[:MAX_MESSAGE_LEN]
                found = get_message(as_ids(data.get("id"))[0]) if as_ids(data.get("id")) else None
                if content and found and found[0]["room"] == room and found[0]["username"] == user and not found[0]["sys"]:
                    conn = chat_conn()
                    conn.execute(
                        "UPDATE messages SET content = ?, edited_at = CURRENT_TIMESTAMP WHERE id = ?",
                        (content, found[0]["id"]),
                    )
                    conn.commit()
                    conn.close()
                    await hub.send(room, {"type": "update", "message": get_message(found[0]["id"])[1]})
                    if room.startswith("dm-"):
                        await hub.nudge_unread(room)
            elif kind == "react":
                emoji = data.get("emoji")
                if not isinstance(emoji, str) or emoji not in REACTION_EMOJI:
                    continue
                ids = as_ids(data.get("id"))
                found = get_message(ids[0]) if ids else None
                if found and found[0]["room"] == room and (
                    found[0]["sys"] in ("member-joined", "member-left")
                    or (not is_welcome and not found[0]["sys"])
                ):
                    mid = found[0]["id"]
                    conn = chat_conn()
                    had = conn.execute(
                        "SELECT 1 FROM message_reactions WHERE message_id = ? AND username = ? AND emoji = ?", (mid, user, emoji)
                    ).fetchone()
                    if had:
                        conn.execute(
                            "DELETE FROM message_reactions WHERE message_id = ? AND username = ? AND emoji = ?", (mid, user, emoji)
                        )
                    else:
                        mine = conn.execute(
                            "SELECT emoji FROM message_reactions WHERE message_id = ? AND username = ? ORDER BY created_at, rowid",
                            (mid, user),
                        ).fetchall()
                        # at the limit the user's oldest reaction makes room for the new one
                        for (old,) in mine[: max(0, len(mine) - MAX_REACTIONS_PER_USER + 1)]:
                            conn.execute(
                                "DELETE FROM message_reactions WHERE message_id = ? AND username = ? AND emoji = ?", (mid, user, old)
                            )
                        conn.execute("INSERT INTO message_reactions (message_id, username, emoji) VALUES (?, ?, ?)", (mid, user, emoji))
                    conn.commit()
                    reactions = reactions_of(conn, mid)
                    conn.close()
                    await hub.send(room, {"type": "reactions", "id": mid, "reactions": reactions})
            elif kind == "pin":
                found = get_message(as_ids(data.get("id"))[0]) if as_ids(data.get("id")) else None
                if found and found[0]["room"] == room and not found[0]["sys"]:
                    on = bool(data.get("pinned"))
                    conn = chat_conn()
                    conn.execute("UPDATE messages SET pinned = ? WHERE id = ?", (1 if on else 0, found[0]["id"]))
                    conn.commit()
                    conn.close()
                    await hub.send(room, {"type": "update", "message": get_message(found[0]["id"])[1]})
                    if on != bool(found[0]["pinned"]):
                        note = save_system_message(room, user, "pin" if on else "unpin", found[0]["id"])
                        if note:
                            await hub.send(room, {"type": "message", "message": note})
            elif kind == "delete":
                ids = as_ids(data.get("ids"))
                conn = chat_conn()
                marks = ",".join("?" * len(ids)) or "NULL"
                rows = conn.execute(
                    f"SELECT id, username FROM messages WHERE room = ? AND id IN ({marks})", (room, *ids)
                ).fetchall()
                if data.get("scope") == "all":
                    mine = [r["id"] for r in rows if r["username"] == user]
                    if mine:
                        m2 = ",".join("?" * len(mine))
                        conn.execute(f"DELETE FROM messages WHERE id IN ({m2})", mine)
                        conn.execute(f"DELETE FROM message_hidden WHERE message_id IN ({m2})", mine)
                        conn.execute(f"DELETE FROM message_reactions WHERE message_id IN ({m2})", mine)
                        orphans = drop_attachments(conn, f"message_id IN ({m2})", tuple(mine))
                        conn.commit()
                        purge_s3_keys(orphans)
                        await hub.send(room, {"type": "deleted", "ids": mine})
                else:
                    own = [r["id"] for r in rows]
                    conn.executemany(
                        "INSERT OR IGNORE INTO message_hidden (user_id, message_id) VALUES (?, ?)",
                        [(uid, i) for i in own],
                    )
                    conn.commit()
                    if own:
                        await hub.send_user(room, user, {"type": "deleted", "ids": own})
                conn.close()
                if rows and room.startswith("dm-"):
                    await hub.nudge_unread(room)
            elif kind == "forward":
                target = str(data.get("to", ""))
                conn = db()
                allowed = member_chat(conn, uid, target)
                timeout_until = chat_timeout(conn, allowed, uid) if allowed else None
                conn.close()
                if timeout_until:
                    await websocket.send_json({"type": "chat-timeout", "error": CHAT_TIMEOUT_ERROR})
                    continue
                ids = as_ids(data.get("ids"))
                if allowed and ids and not ("server_id" in allowed.keys() and target == welcome_room(allowed["server_id"])):
                    conn = chat_conn()
                    marks = ",".join("?" * len(ids))
                    rows = conn.execute(
                        f"SELECT id, username, content, timestamp, fwd_user, fwd_ts FROM messages WHERE room = ? AND id IN ({marks}) AND sys IS NULL ORDER BY id",
                        (room, *ids),
                    ).fetchall()
                    conn.close()
                    forwarded = 0
                    for r in rows:
                        msg = save_message_v2(
                            target,
                            user,
                            r["content"],
                            None,
                            r["fwd_user"] or r["username"],
                            r["fwd_ts"] or r["timestamp"],
                            owner_id=uid,
                            copy_attachments_from=r["id"],
                        )
                        if msg:
                            forwarded += 1
                            await hub.send(target, {"type": "message", "message": msg})
                            if target.startswith("dm-"):
                                await hub.nudge_unread(target, msg)
                    if not target.startswith("dm-"):
                        await hub.nudge_unread(target)
                    await websocket.send_json({"type": "forwarded", "to": target, "count": forwarded})
            elif kind == "read":
                ids = as_ids(data.get("id"))
                if ids:
                    conn = chat_conn()
                    top = conn.execute("SELECT MAX(id) FROM messages WHERE room = ?", (room,)).fetchone()[0] or 0
                    conn.close()
                    last = min(ids[0], top)
                    if last and mark_read(uid, room, last):
                        await hub.send(room, {"type": "read", "user": user, "id": last})
                        if room.startswith("dm-"):
                            await hub.send_direct(room, {"type": "read", "user": user, "id": last})
            elif kind == "typing":
                if room.startswith("dm-"):
                    conn = db()
                    blocked = direct_chat_blocked(conn, channel)
                    conn.close()
                    if blocked:
                        continue
                event = {"type": "typing", "user": user}
                await hub.send(room, event, skip=websocket)
                if room.startswith("dm-"):
                    await hub.send_direct(room, event, skip_user=uid)
            elif kind == "ping":
                await websocket.send_json({"type": "pong"})
            elif kind == "voice":
                # someone joined or left voice: everyone refreshes the roster now instead of waiting for the poll
                await hub.broadcast_all({"type": "voice", "user": user})
    except WebSocketDisconnect:
        pass
    finally:
        await hub.leave(websocket, room)

# Same rule as the client (mentions.tsx): a handle is the name with spaces as dots, compared without case.
MENTION_RE = re.compile(r"(?:^|[^\w.@])(@\w(?:[\w.]*\w)?)")
MENTION_ALL = ("@everyone", "@here")


def handle_of(name: str) -> str:
    return "@" + re.sub(r"\s+", ".", name)


def mentions_tag(text: str, tag: str) -> bool:
    mine = tag.lower()
    return any(m.lower() == mine or m.lower() in MENTION_ALL for m in MENTION_RE.findall(text))


@router.get("/api/unread")
async def unread_counts(request: Request):
    """Unread messages per server for the rail badges: others' messages past the user's read mark."""
    row = current_user(request)
    if not row:
        return unauthorized()
    conn = db()
    rooms = conn.execute(
        "SELECT c.server_id, c.room FROM channels c JOIN server_members m ON m.server_id = c.server_id WHERE m.user_id = ?",
        (row["id"],),
    ).fetchall()
    conn.close()
    out: dict[str, dict] = {}
    per_room: dict[str, dict] = {}
    me = row["username"]
    tag = handle_of(me)
    conn = chat_conn()
    for r in rooms:
        floor = join_floor_in(conn, row["id"], r["room"])
        unread = conn.execute(
            "SELECT content, sys, welcome_data FROM messages WHERE room = ? "
            "AND (sys IS NULL OR sys IN ('pin', 'member-joined', 'member-left', 'server-welcome')) AND username != ? "
            "AND id > COALESCE((SELECT last_id FROM chat_reads WHERE user_id = ? AND room = ?), ?) "
            "AND id NOT IN (SELECT message_id FROM message_hidden WHERE user_id = ?)",
            (r["room"], me, row["id"], r["room"], floor, row["id"]),
        ).fetchall()
        n = len(unread)
        at = 0
        for u in unread:
            if u["sys"] in ("member-joined", "member-left"):
                continue
            parts = json.loads(u["welcome_data"] or "{}").get("parts")
            mentioned = mentions_tag(u["content"] or "", tag) if parts is None else any(
                mentions_tag(part["text"], tag) if part["type"] == "text" else
                part["type"] == "mention" and part.get("user", "").lower() == me.lower()
                for part in parts
            )
            at += int(mentioned)
        cur = out.setdefault(r["server_id"], {"count": 0, "mentions": 0})
        cur["count"] += n
        cur["mentions"] += at
        latest = conn.execute(
            "SELECT id FROM messages WHERE room = ? AND id > ? AND (sys IS NULL OR sys = 'server-welcome') "
            "AND id NOT IN (SELECT message_id FROM message_hidden WHERE user_id = ?) ORDER BY id DESC LIMIT 1",
            (r["room"], floor, row["id"]),
        ).fetchone()
        per_room[r["room"]] = {"count": n, "mentions": at, "lastMessageId": latest["id"] if latest else 0}
    conn.close()
    # Rooms let the channel list show its badges before the channel's socket delivers history.
    return {"servers": out, "rooms": per_room}

@router.get("/api/chat/{room}/history")
async def chat_history(room: str, request: Request, before: int | None = None, limit: int = 100):
    row = current_user(request)
    if not row:
        return unauthorized()
    conn = db()
    ok = member_chat(conn, row["id"], room)
    conn.close()
    if not ok:
        return JSONResponse({"error": "Нет доступа к этому чату"}, status_code=403)
    limit = max(1, min(limit, 200))
    msgs = get_history_v2(room, limit=limit + 1, user_id=row["id"], before=before)
    result = {"messages": msgs[-limit:], "more": len(msgs) > limit}
    if before is None:
        result["reads"] = get_reads(room)
        result["floor"] = join_floor(row["id"], room)
    return result


CHAT_MEDIA_KINDS = {
    "photo": "a.mime LIKE 'image/%' AND a.mime != 'image/gif'",
    "gif": "a.mime = 'image/gif'",
    "video": "a.mime LIKE 'video/%'",
    "file": "a.key LIKE 'files/%'",
}
LINK_RE = re.compile(r"(?<![\w./@])(?:https?://|www\.)[^\s<>\"]+[^\s<>\".,;:!?)\]}'»]", re.I)


def chat_access(request: Request, room: str):
    row = current_user(request)
    if not row:
        return None, unauthorized()
    conn = db()
    ok = member_chat(conn, row["id"], room)
    conn.close()
    if not ok:
        return None, JSONResponse({"error": "Нет доступа к этому чату"}, status_code=403)
    return row, None


@router.get("/api/chat/{room}/media")
async def chat_media(room: str, kind: str, request: Request, before: int | None = None, limit: int = 60, before_message: int | None = None):
    """Chat showcase: photos, GIFs, videos, files or links, newest first. `next` is the cursor for older items."""
    row, err = chat_access(request, room)
    if err:
        return err
    limit = max(1, min(limit, 100))
    conn = chat_conn()
    hidden = "m.id NOT IN (SELECT message_id FROM message_hidden WHERE user_id = ?)"
    if kind in CHAT_MEDIA_KINDS:
        rows = conn.execute(
            "SELECT a.id, a.key, a.mime, a.width, a.height, a.name, a.size, a.color, m.id AS msg, m.username, m.timestamp "
            f"FROM attachments a JOIN messages m ON m.id = a.message_id WHERE m.room = ? AND {hidden} "
            f"AND {CHAT_MEDIA_KINDS[kind]} AND m.id < ? AND a.id < ? ORDER BY a.id DESC LIMIT ?",
            (room, row["id"], before_message or 2**62, before or 2**62, limit),
        ).fetchall()
        conn.close()
        items = [{**att_json(r), "msg": r["msg"], "user": r["username"], "ts": to_iso(r["timestamp"])} for r in rows]
        return {"items": items, "next": rows[-1]["id"] if len(rows) == limit else None}
    if kind not in ("link", "invite"):
        conn.close()
        return JSONResponse({"error": "Неизвестный раздел"}, status_code=400)
    items, cursor, done = [], min(before or 2**62, before_message or 2**62), False
    # links are pulled out of message text, so messages are scanned in pages until enough links are found
    while len(items) < limit and not done:
        rows = conn.execute(
            f"SELECT m.id, m.username, m.content, m.timestamp FROM messages m WHERE m.room = ? AND {hidden} "
            "AND m.id < ? AND (m.content LIKE '%http%' OR m.content LIKE '%www.%') ORDER BY m.id DESC LIMIT 200",
            (room, row["id"], cursor),
        ).fetchall()
        done = len(rows) < 200
        for r in rows:
            cursor = r["id"]
            for u in dict.fromkeys(m.group(0) for m in LINK_RE.finditer(r["content"] or "")):
                url = u if u.lower().startswith("http") else "https://" + u
                try:
                    parsed = urllib.parse.urlsplit(url)
                    invite = parsed.netloc.lower() == request.url.netloc.lower() and bool(
                        re.fullmatch(r"/servers/[a-f0-9]{24}/?", parsed.path)
                    )
                except ValueError:
                    invite = False
                if bool(invite) == (kind == "invite"):
                    items.append({"url": url, "msg": r["id"], "user": r["username"], "ts": to_iso(r["timestamp"])})
            if len(items) >= limit:
                done = done and r["id"] == rows[-1]["id"]
                break
    conn.close()
    return {"items": items, "next": None if done else cursor}


@router.get("/api/chat/{room}/search")
async def chat_search(room: str, q: str, request: Request, before: int | None = None, limit: int = 30):
    """Messages containing q (case-insensitive, Cyrillic included), newest first."""
    row, err = chat_access(request, room)
    if err:
        return err
    q = q.strip().lower()[:100]
    if not q:
        return {"messages": [], "next": None}
    limit = max(1, min(limit, 50))
    conn = chat_conn()
    # SQLite's LIKE only folds ASCII case, so compare Python-lowercased text
    conn.create_function("ulower", 1, lambda t: t.lower() if isinstance(t, str) else t, deterministic=True)
    pattern = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    rows = conn.execute(
        f"SELECT {MSG_COLS} FROM messages WHERE room = ? AND sys IS NULL "
        "AND id NOT IN (SELECT message_id FROM message_hidden WHERE user_id = ?) "
        "AND id < ? AND ulower(content) LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT ?",
        (room, row["id"], before or 2**62, pattern, limit),
    ).fetchall()
    out = [msg_json(conn, r) for r in rows]
    conn.close()
    return {"messages": out, "next": rows[-1]["id"] if len(rows) == limit else None}


@router.post("/api/chat/{room}/read")
async def chat_read(room: str, request: Request):
    """Read mark over HTTP: the client falls back to it when the socket did not confirm the mark (a phone back from
    the background can hold a socket that looks open but no longer delivers)."""
    row, err = chat_access(request, room)
    if err:
        return err
    try:
        data = await request.json()
    except Exception:
        data = None
    ids = as_ids(data.get("id")) if isinstance(data, dict) else []
    read_all = isinstance(data, dict) and data.get("all") is True
    if not ids and not read_all:
        return JSONResponse({"error": "Нет сообщения"}, status_code=400)
    conn = chat_conn()
    top = conn.execute("SELECT MAX(id) FROM messages WHERE room = ?", (room,)).fetchone()[0] or 0
    conn.close()
    last = top if read_all else min(ids[0], top)
    changed = bool(last) and mark_read(row["id"], room, last)
    if changed:
        await hub.send(room, {"type": "read", "user": row["username"], "id": last})
        if room.startswith("dm-"):
            await hub.send_direct(room, {"type": "read", "user": row["username"], "id": last})
    # changed tells the client its socket lost the mark, so it should reconnect
    return {"ok": True, "changed": changed}


@router.get("/api/chat/{room}/reads/{msg_id}")
async def message_reads(room: str, msg_id: int, request: Request):
    """Who read a message and when: the first time a member's mark reached it or moved past it.
    Reads from before the log existed have no time (at = null).
    """
    row = current_user(request)
    if not row:
        return unauthorized()
    conn = db()
    ok = member_chat(conn, row["id"], room)
    conn.close()
    if not ok:
        return JSONResponse({"error": "Нет доступа к этому чату"}, status_code=403)
    conn = chat_conn()
    author = conn.execute("SELECT username FROM messages WHERE id = ? AND room = ?", (msg_id, room)).fetchone()
    rows = conn.execute(
        "SELECT u.username, (SELECT MIN(l.at) FROM chat_read_log l WHERE l.user_id = r.user_id AND l.room = r.room AND l.last_id >= ?) AS at "
        "FROM chat_reads r JOIN users u ON u.id = r.user_id WHERE r.room = ? AND r.last_id >= ?",
        (msg_id, room, msg_id),
    ).fetchall()
    conn.close()
    who = author["username"] if author else None
    out = [{"user": r["username"], "at": r["at"]} for r in rows if r["username"] != who]
    out.sort(key=lambda x: x["at"] or "", reverse=True)
    return {"reads": out}
