import json
import sqlite3
from contextlib import closing
from pathlib import Path

from backend.accounts.auth import upload_url
from backend.media.attachments import MAX_PHOTOS, attachments_of, drop_attachments, media_url, purge_s3_keys
from backend.core.config import DB_NAME
from backend.core.database import chat_timeout, db, direct_chat_blocked, member_chat, welcome_room
from backend.core.text import to_iso

def purge_room(room_name: str) -> tuple[list[int], list[str]]:
    """Delete a room's messages and schedule cleanup of unreferenced storage keys."""
    conn = sqlite3.connect(DB_NAME)
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            ids, orphans = delete_room_data(conn, room_name)
    finally:
        conn.close()
    purge_s3_keys(orphans)
    return ids, orphans


def delete_room_data(conn, room_name: str) -> tuple[list[int], list[str]]:
    ids = [r[0] for r in conn.execute("SELECT id FROM messages WHERE room = ?", (room_name,)).fetchall()]
    in_room = "message_id IN (SELECT id FROM messages WHERE room = ?)"
    # Photos and videos of these messages, from the DB and storage (unless a forwarded copy elsewhere still uses the file).
    orphans = drop_attachments(conn, in_room, (room_name,))
    conn.execute(f"DELETE FROM message_reactions WHERE {in_room}", (room_name,))
    conn.execute(f"DELETE FROM message_hidden WHERE {in_room}", (room_name,))
    conn.execute("DELETE FROM messages WHERE room = ?", (room_name,))
    conn.execute("DELETE FROM chat_reads WHERE room = ?", (room_name,))
    conn.execute("DELETE FROM chat_read_log WHERE room = ?", (room_name,))
    return ids, orphans

MSG_COLS = "id, room, username, content, timestamp, reply_to, edited_at, pinned, fwd_user, fwd_ts, sys, welcome_data"


def reply_text(conn, q) -> str:
    if q["content"]:
        return q["content"][:200]
    n, v, f, name = conn.execute(
        "SELECT COUNT(*), SUM(mime LIKE 'video/%'), SUM(key LIKE 'files/%'), MAX(name) FROM attachments WHERE message_id = ?",
        (q["id"],),
    ).fetchone()
    if not n:
        return ""
    if f == n:
        return name if n == 1 and name else f"Файлы · {n}"
    label = "Видео" if v == n else "Фото" if not v and not f else "Вложения"
    return label if n == 1 else f"{label} · {n}"


def first_photo(conn, message_id: int) -> str | None:
    a = conn.execute(
        "SELECT key FROM attachments WHERE message_id = ? AND mime LIKE 'image/%' ORDER BY position, id LIMIT 1",
        (message_id,),
    ).fetchone()
    return media_url(a[0]) if a else None


# Generated from the Unicode emoji catalog in web/src/features/chat/emojiData.ts.
REACTION_EMOJI = frozenset(Path(__file__).with_name("reaction_emoji.txt").read_text(encoding="utf-8").splitlines())
MAX_REACTIONS_PER_USER = 3  # distinct reactions per user per message


def reactions_of(conn, message_id: int) -> list[dict]:
    rows = conn.execute(
        "SELECT emoji, username FROM message_reactions WHERE message_id = ? ORDER BY created_at, rowid", (message_id,)
    ).fetchall()
    out: dict[str, list[str]] = {}
    for e, u in rows:
        out.setdefault(e, []).append(u)
    return [{"e": e, "users": us} for e, us in out.items()]


def msg_json(conn, r) -> dict:
    reply = None
    if r["reply_to"]:
        q = conn.execute("SELECT id, username, content FROM messages WHERE id = ?", (r["reply_to"],)).fetchone()
        reply = (
            {"id": q["id"], "user": q["username"], "content": reply_text(conn, q), "photo": first_photo(conn, q["id"])}
            if q
            else {"id": r["reply_to"], "deleted": True}
        )
    author = None
    join_avatar = None
    join_banner = None
    if r["sys"] == "member-joined":
        member = conn.execute("SELECT avatar, banner FROM users WHERE username = ?", (r["username"],)).fetchone()
        if member:
            join_avatar = upload_url("avatars", member["avatar"])
            join_banner = upload_url("banners", member["banner"])
    if r["sys"] == "server-welcome":
        server = conn.execute(
            "SELECT id, name, short, gradient, avatar, avatar_framing FROM servers WHERE id = ?", (r["room"][:-len("-welcome")],),
        ).fetchone()
        if server:
            author = dict(server)
            framing = author.pop("avatar_framing")
            if framing:
                author["avatarFraming"] = json.loads(framing)
            if author["avatar"]:
                author["avatar"] = "/api/uploads/servers/" + author["avatar"]
            channel = conn.execute("SELECT slug, name FROM channels WHERE room = ?", (r["room"],)).fetchone()
            if channel:
                author["channelId"] = channel["slug"]
                author["channelName"] = channel["name"]
    return {
        **({"serverAuthor": author} if author else {}),
        **({"joinAvatar": join_avatar} if join_avatar else {}),
        **({"joinBanner": join_banner} if join_banner else {}),
        **({"welcomeData": json.loads(r["welcome_data"])} if r["welcome_data"] else {}),
        "id": r["id"],
        "user": r["username"],
        "content": r["content"],
        "ts": to_iso(r["timestamp"]),
        "edited": to_iso(r["edited_at"]),
        "pinned": bool(r["pinned"]),
        "reply": reply,
        "fwd": {"user": r["fwd_user"], "ts": to_iso(r["fwd_ts"])} if r["fwd_user"] else None,
        "sys": r["sys"],
        "attachments": attachments_of(conn, r["id"]),
        "reactions": reactions_of(conn, r["id"]),
        "replies": conn.execute(
            "SELECT COUNT(*) FROM messages WHERE reply_to = ? AND sys IS NULL", (r["id"],)
        ).fetchone()[0],
    }


def chat_conn():
    conn = sqlite3.connect(DB_NAME)
    conn.row_factory = sqlite3.Row
    return conn


def get_history_v2(room: str, limit: int = 100, user_id: int | None = None, before: int | None = None):
    """The last `limit` messages of a room; `before` pages older history."""
    conn = chat_conn()
    hidden = "AND id NOT IN (SELECT message_id FROM message_hidden WHERE user_id = ?)" if user_id else ""
    older = "AND id < ?" if before else ""
    args = [room]
    if user_id:
        args.append(user_id)
    if before:
        args.append(before)
    args.append(limit)
    rows = conn.execute(
        f"SELECT {MSG_COLS} FROM messages WHERE room = ? {hidden} {older} ORDER BY id DESC LIMIT ?", args
    ).fetchall()
    out = [msg_json(conn, r) for r in reversed(rows)]
    conn.close()
    return out


def get_pinned(room: str, user_id: int | None = None):
    conn = chat_conn()
    hidden = "AND id NOT IN (SELECT message_id FROM message_hidden WHERE user_id = ?)" if user_id else ""
    args = (room, user_id) if user_id else (room,)
    rows = conn.execute(f"SELECT {MSG_COLS} FROM messages WHERE room = ? AND pinned = 1 {hidden} ORDER BY id", args).fetchall()
    out = [msg_json(conn, r) for r in rows]
    conn.close()
    return out


def get_message(msg_id) -> dict | None:
    conn = chat_conn()
    r = conn.execute(f"SELECT {MSG_COLS} FROM messages WHERE id = ?", (msg_id,)).fetchone()
    out = (dict(r), msg_json(conn, r)) if r else None
    conn.close()
    return out


def save_system_message(room: str, user: str, kind: str, ref_id: int | None = None):
    conn = chat_conn()
    conn.execute("BEGIN IMMEDIATE")
    if ref_id is not None and not conn.execute("SELECT 1 FROM messages WHERE id = ? AND room = ?", (ref_id, room)).fetchone():
        conn.close()
        return None
    cur = conn.execute(
        "INSERT INTO messages (room, username, content, reply_to, sys) VALUES (?, ?, '', ?, ?)",
        (room, user, ref_id, kind),
    )
    conn.commit()
    r = conn.execute(f"SELECT {MSG_COLS} FROM messages WHERE id = ?", (cur.lastrowid,)).fetchone()
    out = msg_json(conn, r)
    conn.close()
    return out


def update_call_message(room: str, message_id: int, kind: str, duration: int | None):
    with closing(chat_conn()) as conn, conn:
        updated = conn.execute(
            "UPDATE messages SET sys = ?, content = ? WHERE id = ? AND room = ? AND sys LIKE 'call-%'",
            (kind, str(duration) if duration is not None else "", message_id, room),
        )
        if not updated.rowcount:
            return None
        row = conn.execute(f"SELECT {MSG_COLS} FROM messages WHERE id = ?", (message_id,)).fetchone()
        return msg_json(conn, row)


def save_message_v2(
    room: str,
    user: str,
    content: str,
    reply_to=None,
    fwd_user=None,
    fwd_ts=None,
    owner_id: int | None = None,
    attachment_ids: list[int] | None = None,
    copy_attachments_from: int | None = None,
    connection=None,
):
    """attachment_ids: the owner's uploaded, unsent files. copy_attachments_from: forwarding reuses the original's files.
    An empty message without attachments is not saved and None is returned.
    """
    conn = connection if connection is not None else chat_conn()
    if connection is None:
        conn.execute("BEGIN IMMEDIATE")
    channel = member_chat(conn, owner_id, room) if owner_id is not None else None
    if owner_id is not None and (
        not channel
        or chat_timeout(conn, channel, owner_id)
        or (room.startswith("dm-") and direct_chat_blocked(conn, channel))
        or ("server_id" in channel.keys() and room == welcome_room(channel["server_id"]))
    ):
        if connection is None:
            conn.close()
        return None
    if reply_to is not None:
        ok = conn.execute("SELECT 1 FROM messages WHERE id = ? AND room = ? AND sys IS NULL", (reply_to, room)).fetchone()
        if not ok:
            reply_to = None
    ids: list[int] = []
    if attachment_ids and owner_id is not None:
        wanted = list(dict.fromkeys(attachment_ids))[:MAX_PHOTOS]
        marks = ",".join("?" * len(wanted))
        free = {
            r[0]
            for r in conn.execute(
                f"SELECT id FROM attachments WHERE id IN ({marks}) AND user_id = ? AND message_id IS NULL", (*wanted, owner_id)
            ).fetchall()
        }
        ids = [i for i in wanted if i in free]
    copy_from = copy_attachments_from is not None and conn.execute(
        "SELECT 1 FROM attachments WHERE message_id = ?", (copy_attachments_from,)
    ).fetchone()
    if not content and not ids and not copy_from:
        if connection is None:
            conn.close()
        return None
    cur = conn.execute(
        "INSERT INTO messages (room, username, content, reply_to, fwd_user, fwd_ts) VALUES (?, ?, ?, ?, ?, ?)",
        (room, user, content, reply_to, fwd_user, fwd_ts),
    )
    for pos, att in enumerate(ids):
        conn.execute("UPDATE attachments SET message_id = ?, position = ? WHERE id = ?", (cur.lastrowid, pos, att))
    if copy_from:
        conn.execute(
            "INSERT INTO attachments (message_id, user_id, key, mime, width, height, size, position, name) "
            "SELECT ?, user_id, key, mime, width, height, size, position, name FROM attachments WHERE message_id = ?",
            (cur.lastrowid, copy_attachments_from),
        )
    r = conn.execute(f"SELECT {MSG_COLS} FROM messages WHERE id = ?", (cur.lastrowid,)).fetchone()
    out = msg_json(conn, r)
    if connection is None:
        conn.commit()
        conn.close()
    return out


def get_reads(room: str) -> dict:
    conn = chat_conn()
    rows = conn.execute(
        "SELECT u.username, r.last_id FROM chat_reads r JOIN users u ON u.id = r.user_id WHERE r.room = ?", (room,)
    ).fetchall()
    conn.close()
    return {r["username"]: r["last_id"] for r in rows}


def mark_read(user_id: int, room: str, last_id: int) -> bool:
    """Moves the mark forward only. True if it changed."""
    conn = chat_conn()
    cur = conn.execute("SELECT last_id FROM chat_reads WHERE user_id = ? AND room = ?", (user_id, room)).fetchone()
    if cur and cur["last_id"] >= last_id:
        conn.close()
        return False
    conn.execute(
        "INSERT INTO chat_reads (user_id, room, last_id) VALUES (?, ?, ?) "
        "ON CONFLICT(user_id, room) DO UPDATE SET last_id = excluded.last_id",
        (user_id, room, last_id),
    )
    conn.execute("INSERT INTO chat_read_log (user_id, room, last_id) VALUES (?, ?, ?)", (user_id, room, last_id))
    conn.commit()
    conn.close()
    return True


def as_ids(value) -> list[int]:
    items = value if isinstance(value, list) else [value]
    out = []
    for v in items[:100]:
        try:
            out.append(int(v))
        except (TypeError, ValueError):
            pass
    return out

# Last message of the room from before the user joined its server: with no read mark yet, only later ones are unread.
JOIN_FLOOR_SQL = (
    "SELECT MAX(id) FROM messages WHERE room = ? AND timestamp <= (SELECT m.joined_at FROM server_members m "
    "JOIN channels c ON c.server_id = m.server_id WHERE c.room = ? AND m.user_id = ?)"
)


def join_floor(user_id: int, room: str) -> int:
    conn = db()
    got = join_floor_in(conn, user_id, room)
    conn.close()
    return got or 0


def join_floor_in(conn, user_id: int, room: str) -> int:
    if room.endswith('-welcome'):
        joined = conn.execute(
            "SELECT MAX(m.id) FROM messages m JOIN users u ON u.username = m.username "
            "WHERE m.room = ? AND m.sys = 'member-joined' AND u.id = ?", (room, user_id)
        ).fetchone()[0]
        if joined is not None:
            return joined
    return conn.execute(JOIN_FLOOR_SQL, (room, room, user_id)).fetchone()[0] or 0
