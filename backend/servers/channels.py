from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from backend.accounts.auth import current_user, unauthorized
from backend.core.database import db, member_server, welcome_room
from backend.core.http import json_body
from backend.chat.messages import delete_room_data
from backend.chat.presence import hub
from backend.media.attachments import purge_s3_keys
from backend.servers.routes import (
    CATEGORY_NAME_MSG,
    CHANNEL_NAME_MSG,
    MAX_CATEGORIES,
    MAX_CHANNELS,
    VOICE_NAME_MSG,
    channel_json,
    channels_changed,
    clean_category_name,
    clean_channel_name,
    close_channel_connections,
    ensure_server_layout,
    field_error,
    free_slug,
    name_taken,
    new_room,
    server_category,
    server_channel,
    server_json,
)

router = APIRouter()

@router.post("/api/servers/{server_id}/channels")
async def channel_create(server_id: str, request: Request):
    row = current_user(request)
    if not row:
        return unauthorized()
    data = await json_body(request)
    welcome = data.get("kind") == "welcome"
    kind = "voice" if data.get("kind") == "voice" else "text"
    name = clean_channel_name(data.get("name", ""), kind)
    # An unnamed welcome channel uses the reader's localized default.
    use_default_name = welcome and "name" not in data
    if not name and not use_default_name:
        return field_error(VOICE_NAME_MSG if kind == "voice" else CHANNEL_NAME_MSG)
    conn = db()
    try:
        conn.execute("BEGIN IMMEDIATE")
        srv = member_server(conn, row["id"], server_id)
        if not srv:
            return JSONResponse({"error": "Вы не участник этого сервера"}, status_code=403)
        if srv["owner_id"] != row["id"]:
            return JSONResponse({"error": "Каналами и категориями управляет только владелец сервера"}, status_code=403)
        if conn.execute("SELECT COUNT(*) FROM channels WHERE server_id = ?", (srv["id"],)).fetchone()[0] >= MAX_CHANNELS:
            return JSONResponse({"error": "На сервере уже максимум каналов"}, status_code=400)
        if welcome and conn.execute("SELECT 1 FROM channels WHERE room = ?", (welcome_room(server_id),)).fetchone():
            return field_error("Канал приветствий уже есть", 409)
        if name and name_taken(conn, srv["id"], kind, name):
            return field_error("Канал с таким названием уже есть", 409)
        if "category" in data:
            category = server_category(conn, srv["id"], data.get("category"))
        else:
            got = conn.execute("SELECT id FROM categories WHERE server_id = ? AND base = ?", (srv["id"], kind)).fetchone()
            category = got["id"] if got else None
        position = conn.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM channels WHERE server_id = ? AND category_id IS ?", (srv["id"], category)
        ).fetchone()[0]
        room = welcome_room(server_id) if welcome else new_room(server_id)
        conn.execute(
            "INSERT INTO channels (server_id, slug, name, kind, room, position, created_by, lk_room, category_id) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (srv["id"], free_slug(conn, srv["id"], name or "welcome"), name, kind, room, position, row["id"], room if kind == "voice" else None, category),
        )
        conn.commit()
        channel = conn.execute("SELECT * FROM channels WHERE room = ?", (room,)).fetchone()
        out = await channels_changed(conn, srv)
    finally:
        conn.close()
    return {"server": out, "channel": channel_json(channel)}


@router.get("/api/servers/{server_id}/channels/{slug}")
async def channel_info(server_id: str, slug: str, request: Request):
    """What deleting the channel would take away."""
    row = current_user(request)
    if not row:
        return unauthorized()
    conn = db()
    try:
        _, ch = server_channel(conn, row["id"], server_id, slug)
        if not ch:
            return JSONResponse({"error": "Канал не найден"}, status_code=404)
        count = conn.execute("SELECT COUNT(*) FROM messages WHERE room = ? AND sys IS NULL", (ch["room"],)).fetchone()[0]
    finally:
        conn.close()
    return {"channel": channel_json(ch), "messages": count}


@router.patch("/api/servers/{server_id}/channels/{slug}")
async def channel_rename(server_id: str, slug: str, request: Request):
    row = current_user(request)
    if not row:
        return unauthorized()
    data = await json_body(request)
    conn = db()
    try:
        srv, ch = server_channel(conn, row["id"], server_id, slug)
        if not ch:
            return JSONResponse({"error": "Канал не найден"}, status_code=404)
        if srv["owner_id"] != row["id"]:
            return JSONResponse({"error": "Каналами и категориями управляет только владелец сервера"}, status_code=403)
        name = clean_channel_name(data["name"], ch["kind"]) if "name" in data else ch["name"]
        if "name" in data and not name:
            return field_error(VOICE_NAME_MSG if ch["kind"] == "voice" else CHANNEL_NAME_MSG)
        if "name" in data and name_taken(conn, srv["id"], ch["kind"], name, skip_id=ch["id"]):
            return field_error("Канал с таким названием уже есть", 409)
        if ch["room"] == welcome_room(server_id) and "welcomeTemplate" in data:
            template = data["welcomeTemplate"]
            if not isinstance(template, str) or len(template.strip()) > 2000:
                return field_error("Приветствие должно содержать не более 2000 символов")
            conn.execute("UPDATE servers SET welcome_template = ? WHERE id = ?", (template.strip(), server_id))
            srv = member_server(conn, row["id"], server_id)
        conn.execute("UPDATE channels SET name = ? WHERE id = ?", (name, ch["id"]))
        conn.commit()
        channel = conn.execute("SELECT * FROM channels WHERE id = ?", (ch["id"],)).fetchone()
        out = await channels_changed(conn, srv)
    finally:
        conn.close()
    return {"server": out, "channel": channel_json(channel)}


def delete_channel_data(conn, channel):
    ids, orphans = ([], []) if channel["room"] == welcome_room(channel["server_id"]) else delete_room_data(conn, channel["room"])
    conn.execute("DELETE FROM channels WHERE id = ?", (channel["id"],))
    if channel["base"]:
        ensure_server_layout(conn, channel["server_id"])
    return len(ids), orphans


@router.delete("/api/servers/{server_id}/channels/{slug}")
async def channel_delete(server_id: str, slug: str, request: Request):
    row = current_user(request)
    if not row:
        return unauthorized()
    conn = db()
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            srv, ch = server_channel(conn, row["id"], server_id, slug)
            if not ch:
                return JSONResponse({"error": "Канал не найден"}, status_code=404)
            if srv["owner_id"] != row["id"]:
                return JSONResponse({"error": "Каналами и категориями управляет только владелец сервера"}, status_code=403)
            if ch["base"]:
                return JSONResponse({"error": "Основной канал нельзя удалить"}, status_code=400)
            _, orphans = delete_channel_data(conn, ch)
            out = server_json(conn, srv)
    finally:
        conn.close()
    purge_s3_keys(orphans)
    await hub.send_members(server_id, {"type": "server", "server": out})
    await close_channel_connections(ch)
    return {"server": out}


@router.post("/api/servers/{server_id}/categories")
async def category_create(server_id: str, request: Request):
    row = current_user(request)
    if not row:
        return unauthorized()
    name = clean_category_name((await json_body(request)).get("name", ""))
    if not name:
        return field_error(CATEGORY_NAME_MSG)
    conn = db()
    try:
        srv = member_server(conn, row["id"], server_id)
        if not srv:
            return JSONResponse({"error": "Вы не участник этого сервера"}, status_code=403)
        if srv["owner_id"] != row["id"]:
            return JSONResponse({"error": "Каналами и категориями управляет только владелец сервера"}, status_code=403)
        if conn.execute("SELECT COUNT(*) FROM categories WHERE server_id = ?", (srv["id"],)).fetchone()[0] >= MAX_CATEGORIES:
            return JSONResponse({"error": "На сервере уже максимум категорий"}, status_code=400)
        position = conn.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM categories WHERE server_id = ?", (srv["id"],)).fetchone()[0]
        cat = conn.execute(
            "INSERT INTO categories (server_id, name, position) VALUES (?, ?, ?)", (srv["id"], name, position)
        ).lastrowid
        conn.commit()
        out = await channels_changed(conn, srv)
    finally:
        conn.close()
    return {"server": out, "category": cat}


@router.patch("/api/servers/{server_id}/categories/{cat_id}")
async def category_rename(server_id: str, cat_id: int, request: Request):
    row = current_user(request)
    if not row:
        return unauthorized()
    name = clean_category_name((await json_body(request)).get("name", ""))
    if not name:
        return field_error(CATEGORY_NAME_MSG)
    conn = db()
    try:
        srv = member_server(conn, row["id"], server_id)
        if not srv or server_category(conn, srv["id"], cat_id) is None:
            return JSONResponse({"error": "Категория не найдена"}, status_code=404)
        if srv["owner_id"] != row["id"]:
            return JSONResponse({"error": "Каналами и категориями управляет только владелец сервера"}, status_code=403)
        conn.execute("UPDATE categories SET name = ? WHERE id = ?", (name, cat_id))
        conn.commit()
        out = await channels_changed(conn, srv)
    finally:
        conn.close()
    return {"server": out}


@router.delete("/api/servers/{server_id}/categories/{cat_id}")
async def category_delete(server_id: str, cat_id: int, request: Request):
    """Removes only the category: its channels stay, at the end of the channels outside categories."""
    row = current_user(request)
    if not row:
        return unauthorized()
    conn = db()
    try:
        srv = member_server(conn, row["id"], server_id)
        if not srv or server_category(conn, srv["id"], cat_id) is None:
            return JSONResponse({"error": "Категория не найдена"}, status_code=404)
        if srv["owner_id"] != row["id"]:
            return JSONResponse({"error": "Каналами и категориями управляет только владелец сервера"}, status_code=403)
        start = conn.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM channels WHERE server_id = ? AND category_id IS NULL", (srv["id"],)
        ).fetchone()[0]
        ids = [r[0] for r in conn.execute("SELECT id FROM channels WHERE category_id = ? ORDER BY position, id", (cat_id,))]
        for i, cid in enumerate(ids):
            conn.execute("UPDATE channels SET category_id = NULL, position = ? WHERE id = ?", (start + i, cid))
        conn.execute("DELETE FROM categories WHERE id = ?", (cat_id,))
        conn.commit()
        out = await channels_changed(conn, srv)
    finally:
        conn.close()
    return {"server": out}


@router.put("/api/servers/{server_id}/layout")
async def channels_layout(server_id: str, request: Request):
    """The whole order at once: categories, and every channel with its category, as the settings list shows them."""
    row = current_user(request)
    if not row:
        return unauthorized()
    data = await json_body(request)
    cats, chans, roots = data.get("categories"), data.get("channels"), data.get("rootOrder")
    if not isinstance(cats, list) or not isinstance(chans, list) or not all(isinstance(c, dict) for c in chans):
        return JSONResponse({"error": "Неверный порядок каналов"}, status_code=400)
    conn = db()
    try:
        srv = member_server(conn, row["id"], server_id)
        if not srv:
            return JSONResponse({"error": "Вы не участник этого сервера"}, status_code=403)
        if srv["owner_id"] != row["id"]:
            return JSONResponse({"error": "Каналами и категориями управляет только владелец сервера"}, status_code=403)
        have_cats = {r[0] for r in conn.execute("SELECT id FROM categories WHERE server_id = ?", (srv["id"],))}
        have_chans = {r[0] for r in conn.execute("SELECT slug FROM channels WHERE server_id = ?", (srv["id"],))}
        slugs = [str(c.get("id")) for c in chans]
        # Someone else changed the channels meanwhile: the client reloads the list instead of overwriting it.
        if sorted(cats, key=str) != sorted(have_cats, key=str) or len(cats) != len(have_cats) or sorted(slugs) != sorted(have_chans) or len(slugs) != len(have_chans):
            return JSONResponse({"error": "Каналы изменились, обновите список"}, status_code=409)
        assignments = [c.get("category") if type(c.get("category")) is int and c["category"] in have_cats else None for c in chans]
        slots = {}
        if roots is not None:
            expected = {f"cat:{cid}" for cid in have_cats}
            expected.update(f"ch:{slug}" for slug, cat in zip(slugs, assignments) if cat is None)
            if (not isinstance(roots, list) or not all(isinstance(key, str) for key in roots)
                    or len(roots) != len(expected) or set(roots) != expected):
                return JSONResponse({"error": "Неверный порядок каналов"}, status_code=400)
            slots = {key: pos for pos, key in enumerate(roots)}
        for pos, cid in enumerate(cats):
            conn.execute("UPDATE categories SET position = ? WHERE id = ?", (slots.get(f"cat:{cid}", pos), cid))
        seen: dict = {}
        for cat, slug in zip(assignments, slugs):
            pos = seen.get(cat, 0)
            seen[cat] = pos + 1
            conn.execute(
                "UPDATE channels SET category_id = ?, position = ?, root_position = ? WHERE server_id = ? AND slug = ?",
                (cat, pos, slots.get(f"ch:{slug}"), srv["id"], slug),
            )
        conn.commit()
        out = await channels_changed(conn, srv)
    finally:
        conn.close()
    return {"server": out}
