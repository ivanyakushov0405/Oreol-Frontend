import json
import re
import secrets
from typing import Annotated

from fastapi import APIRouter, Path, Request, HTTPException
from fastapi.responses import JSONResponse
from starlette.datastructures import UploadFile

from backend.media.attachments import purge_s3_keys
from backend.accounts.auth import (
    MAX_DISPLAY_LEN,
    MAX_IMAGE,
    UPLOADS_DIR,
    current_user,
    public_user,
    unauthorized,
    upload_url,
)
from backend.core.database import SERVER_GRADIENTS, add_server_member, db, member_server, remove_server_member, welcome_room
from backend.core.http import json_body
from backend.chat.messages import delete_room_data
from backend.chat.presence import hub, publish_welcome, server_member_counts_for
from backend.accounts.profile_images import image_framing, remove_upload, validate_profile_image
from backend.core.text import clean_text, to_iso
from backend.voice.routes import close_voice_room, room_participant_counts

router = APIRouter()

def server_card_json(srv) -> dict:
    return {
        "private": bool(srv["private"]),
        "short": srv["short"],
        "name": srv["name"],
        "about": srv["about"],
        "gradient": srv["gradient"],
        "bannerGradient": srv["banner_gradient"],
        "banner": upload_url("servers", srv["banner"]),
        "avatar": upload_url("servers", srv["avatar"]),
        "avatarFraming": json.loads(srv["avatar_framing"]) if srv["avatar_framing"] else None,
        "bannerFraming": json.loads(srv["banner_framing"]) if srv["banner_framing"] else None,
    }


def server_json(conn, srv) -> dict:
    categories = conn.execute(
        "SELECT id, name, base FROM categories WHERE server_id = ? ORDER BY position, id", (srv["id"],)
    ).fetchall()
    roots = conn.execute(
        "SELECT 'cat:' || id AS key, position AS slot, position AS fallback, id FROM categories WHERE server_id = ? "
        "UNION ALL SELECT 'ch:' || slug, root_position, position, id FROM channels "
        "WHERE server_id = ? AND category_id IS NULL ORDER BY slot, fallback, id",
        (srv["id"], srv["id"]),
    ).fetchall()
    channels = conn.execute(
        "SELECT c.server_id, c.slug, c.name, c.kind, c.room, c.category_id, c.base FROM channels c "
        "LEFT JOIN categories g ON g.id = c.category_id WHERE c.server_id = ? "
        "ORDER BY c.category_id IS NOT NULL, g.position, g.id, c.position, c.id",
        (srv["id"],),
    ).fetchall()
    return {
        "id": srv["id"],
        **server_card_json(srv),
        "ownerId": srv["owner_id"],
        "welcomeTemplate": srv["welcome_template"],
        "memberCount": conn.execute("SELECT COUNT(*) FROM server_members WHERE server_id = ?", (srv["id"],)).fetchone()[0],
        "roles": server_roles_json(conn, srv["id"]),
        "categories": [{"id": g["id"], "name": g["name"], "base": g["base"]} for g in categories],
        "channels": [channel_json(c) for c in channels],
        "rootOrder": [r["key"] for r in roots],
    }


def server_roles_json(conn, server_id: str) -> list[dict]:
    roles = {}
    for row in conn.execute(
        "SELECT r.id, r.name, r.color, u.username FROM server_roles r "
        "LEFT JOIN server_role_members rm ON rm.server_id = r.server_id AND rm.role_id = r.id "
        "LEFT JOIN users u ON u.id = rm.user_id WHERE r.server_id = ? ORDER BY r.position, r.id, u.username",
        (server_id,),
    ):
        role = roles.setdefault(row["id"], {"id": row["id"], "name": row["name"], "color": row["color"], "members": []})
        if row["username"] is not None:
            role["members"].append(row["username"])
    return list(roles.values())


@router.get("/api/servers")
async def servers_list(request: Request, members_for: str | None = None):
    row = current_user(request)
    if not row:
        return unauthorized()
    conn = db()
    rows = conn.execute(
        "SELECT s.* FROM servers s JOIN server_members m ON m.server_id = s.id WHERE m.user_id = ? ORDER BY s.position, s.created_at",
        (row["id"],),
    ).fetchall()
    out = [server_json(conn, r) for r in rows]
    result = {"servers": out}
    if members_for is not None and rows:
        srv = next((r for r in rows if r["id"] == members_for), rows[0])
        result["initialMembers"] = {"serverId": srv["id"], "members": server_member_rows(conn, srv)}
    conn.close()
    return result


@router.get("/api/servers/member-counts")
async def server_member_counts(request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    uid = user["id"]
    return {"counts": server_member_counts_for([uid], hub.statuses()).get(uid, {})}


@router.get("/api/servers/search")
async def search_public_servers(request: Request, q: str = "", exclude_joined: bool = False):
    user = current_user(request)
    if not user:
        return unauthorized()
    name = q.strip()
    if not 1 <= len(name) <= 48:
        return {"servers": []}

    conn = db()
    try:
        conn.create_function("casefold", 1, str.casefold, deterministic=True)
        rows = conn.execute(
            """
            SELECT s.* FROM servers s
            WHERE s.private = 0 AND instr(casefold(s.name), :name) > 0
              AND (NOT :exclude_joined OR NOT EXISTS (
                SELECT 1 FROM server_members m WHERE m.server_id = s.id AND m.user_id = :user_id
              ))
            ORDER BY CASE WHEN casefold(s.name) = :name THEN 0
                          WHEN instr(casefold(s.name), :name) = 1 THEN 1 ELSE 2 END,
                     casefold(s.name), s.id
            LIMIT 30
            """,
            {"name": name.casefold(), "exclude_joined": exclude_joined, "user_id": user["id"]},
        ).fetchall()
        if not rows:
            return {"servers": []}
        server_ids = json.dumps([row["id"] for row in rows])
        member_counts = {
            row["server_id"]: (row["total"], row["online"])
            for row in conn.execute(
                "SELECT m.server_id, COUNT(*) AS total, SUM(u.username IN (SELECT value FROM json_each(?))) AS online "
                "FROM server_members m JOIN users u ON u.id = m.user_id "
                "WHERE m.server_id IN (SELECT value FROM json_each(?)) GROUP BY m.server_id",
                (json.dumps(list(hub.statuses())), server_ids),
            )
        }
        voice_rooms = conn.execute(
            "SELECT server_id, lk_room FROM channels WHERE kind = 'voice' AND lk_room IS NOT NULL "
            "AND server_id IN (SELECT value FROM json_each(?))",
            (server_ids,),
        ).fetchall()
    finally:
        conn.close()

    room_counts = await room_participant_counts([room["lk_room"] for room in voice_rooms])
    voice_counts: dict[str, int] = {}
    for room in voice_rooms:
        sid = room["server_id"]
        voice_counts[sid] = voice_counts.get(sid, 0) + room_counts.get(room["lk_room"], 0)
    servers = []
    for row in rows:
        sid = row["id"]
        total, online = member_counts.get(sid, (0, 0))
        servers.append({"id": sid, **server_card_json(row), "memberCount": total, "onlineCount": online,
                        "voiceCount": voice_counts.get(sid, 0)})
    return {"servers": servers}


MAX_CHANNELS = 50
MAX_CATEGORIES = 20
MAX_CHANNEL_NAME = 32
CHANNEL_NAME_RE = re.compile(r"^[^\W_](?:[\w-]*[^\W_])?$")
VOICE_NAME_RE = re.compile(r"^[^\W_](?:[\w .'-]*[^\W_])?$")
# Path segments the router reads as screens of the server, not as a channel.
RESERVED_SLUGS = {"members", "settings", "chat"}
CHANNEL_NAME_MSG = "Буквы, цифры, дефис и _, до 32 символов"
VOICE_NAME_MSG = "Буквы, цифры, пробел, дефис и _, до 32 символов"
CATEGORY_NAME_MSG = "Название категории: от 1 до 32 символов"


def clean_channel_name(value, kind: str = "text") -> str:
    """Text channels are lowercase with dashes for spaces ("Raid Plans" is "raid-plans"); voice channels keep the case
    and single spaces ("Raid Night")."""
    text = clean_text(str(value))
    if kind == "voice":
        name = " ".join(text.split())
        ok = VOICE_NAME_RE
    else:
        name = re.sub(r"-{2,}", "-", "-".join(text.lower().split())).strip("-_")
        ok = CHANNEL_NAME_RE
    return name if len(name) <= MAX_CHANNEL_NAME and ok.match(name) else ""


def clean_category_name(value) -> str:
    name = " ".join(clean_text(str(value)).split())
    return name if 0 < len(name) <= MAX_CHANNEL_NAME and re.search(r"[^\W_]", name) else ""


def free_slug(conn, server_id: str, name: str) -> str:
    """The channel's address part: its name in text form, numbered when taken. It never changes after creation."""
    base = clean_channel_name(name) or "channel"
    taken = {r[0] for r in conn.execute("SELECT slug FROM channels WHERE server_id = ?", (server_id,))} | RESERVED_SLUGS
    slug, n = base, 2
    while slug in taken:
        suffix = f"-{n}"
        slug = base[: MAX_CHANNEL_NAME - len(suffix)] + suffix
        n += 1
    return slug


def name_taken(conn, server_id: str, kind: str, name: str, skip_id: int | None = None) -> bool:
    return any(
        r["name"].lower() == name.lower() and r["id"] != skip_id
        for r in conn.execute("SELECT id, name FROM channels WHERE server_id = ? AND kind = ?", (server_id, kind))
    )


def new_room(server_id: str) -> str:
    # The room is the key of messages, read marks and the call: random, so it never clashes with another server's.
    return f"{server_id}-{secrets.token_hex(6)}"


def ensure_server_layout(conn, server_id: str):
    """Every server has a base text and voice channel and, on first run, the two base categories they sit in.
    Base channels and categories with an empty name show their default name in the reader's language."""
    for kind, old_default in (("text", "general"), ("voice", "Лобби")):
        if conn.execute("SELECT 1 FROM channels WHERE server_id = ? AND kind = ? AND base = 1", (server_id, kind)).fetchone():
            continue
        first = conn.execute(
            "SELECT id, name FROM channels WHERE server_id = ? AND kind = ? AND room != ? ORDER BY position, id LIMIT 1", (server_id, kind, welcome_room(server_id))
        ).fetchone()
        if first:
            name = "" if first["name"] == old_default else first["name"]
            conn.execute("UPDATE channels SET base = 1, name = ? WHERE id = ?", (name, first["id"]))
        else:
            room = new_room(server_id)
            conn.execute(
                "INSERT INTO channels (server_id, slug, name, kind, room, position, base, lk_room) VALUES (?, ?, '', ?, ?, 0, 1, ?)",
                (server_id, free_slug(conn, server_id, "general" if kind == "text" else "voice"), kind, room, room if kind == "voice" else None),
            )
    if conn.execute("SELECT 1 FROM categories WHERE server_id = ?", (server_id,)).fetchone():
        return
    for pos, kind in enumerate(("text", "voice")):
        cat = conn.execute(
            "INSERT INTO categories (server_id, name, base, position) VALUES (?, '', ?, ?)", (server_id, kind, pos)
        ).lastrowid
        ids = [r[0] for r in conn.execute(
            "SELECT id FROM channels WHERE server_id = ? AND kind = ? ORDER BY position, id", (server_id, kind)
        )]
        for i, cid in enumerate(ids):
            conn.execute("UPDATE channels SET category_id = ?, position = ? WHERE id = ?", (cat, i, cid))


def init_channel_layout():
    conn = db()
    for (sid,) in conn.execute("SELECT id FROM servers").fetchall():
        ensure_server_layout(conn, sid)
    conn.commit()
    conn.close()




def channel_json(c) -> dict:
    return {
        "id": c["slug"],
        "name": c["name"],
        "kind": c["kind"],
        "welcome": c["room"] == welcome_room(c["server_id"]),
        "room": c["room"],
        "category": c["category_id"],
        "base": bool(c["base"]),
    }


def field_error(text: str, status: int = 400):
    return JSONResponse({"error": "Проверьте поля", "fields": {"name": text}}, status_code=status)

def server_channel(conn, user_id: int, server_id: str, slug: str):
    """(server, channel) of a member's server, or (server, None) / (None, None)."""
    srv = member_server(conn, user_id, server_id)
    if not srv:
        return None, None
    return srv, conn.execute("SELECT * FROM channels WHERE server_id = ? AND slug = ?", (srv["id"], slug)).fetchone()


def server_category(conn, server_id: str, cat_id) -> int | None:
    """The id if it is a category of this server, else None."""
    if not isinstance(cat_id, int) or isinstance(cat_id, bool):
        return None
    row = conn.execute("SELECT id FROM categories WHERE id = ? AND server_id = ?", (cat_id, server_id)).fetchone()
    return row["id"] if row else None


async def channels_changed(conn, srv) -> dict:
    out = server_json(conn, srv)
    await hub.send_members(srv["id"], {"type": "server", "server": out})
    return out


def clean_server_name(value) -> str:
    name = " ".join(clean_text(value).split()) if isinstance(value, str) else ""
    return name if 1 <= len(name) <= 48 else ""


def create_server_data(conn, sid: str, name: str, chosen: str, is_private: bool,
                       owner_id: int | None = None, auto_join: bool = False, avatar_name: str | None = None, about: str = ""):
    exist = conn.execute("SELECT 1 FROM channels WHERE server_id = ?", (sid,)).fetchone()
    if exist:
        raise HTTPException(status_code=409, detail="Id сервера уже занят")
    position = conn.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM servers").fetchone()[0]
    gradient = SERVER_GRADIENTS[int(chosen)] if chosen in {str(i) for i in range(len(SERVER_GRADIENTS))} else SERVER_GRADIENTS[position % len(SERVER_GRADIENTS)]

    conn.execute(
        "INSERT INTO servers (id, short, name, about, gradient, voice_room, auto_join, position, avatar, owner_id, private, welcome_template) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')",
        (sid, name[:1].upper(), name, about, gradient, new_room(sid), auto_join, position, avatar_name, owner_id, is_private),
    )
    if auto_join:
        for (uid,) in conn.execute("SELECT id FROM users ORDER BY id").fetchall():
            add_server_member(conn, sid, uid)
    if owner_id is not None:
        add_server_member(conn, sid, owner_id)
    ensure_server_layout(conn, sid)
    conn.execute(
        "INSERT INTO channels (server_id, slug, name, kind, room, position, root_position) VALUES (?, 'welcome', '', 'text', ?, -1, -1)",
        (sid, welcome_room(sid)),
    )
    return conn.execute("SELECT * FROM servers WHERE id = ?", (sid,)).fetchone()


@router.post("/api/servers", status_code=201)
async def server_create(request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    avatar = None
    if request.headers.get("content-type", "").startswith("multipart/form-data"):
        size = request.headers.get("content-length", "")
        if size.isdecimal() and int(size) > MAX_IMAGE["avatars"] + 65536:
            return JSONResponse({"error": f"Файл больше {MAX_IMAGE['avatars'] // (1024 * 1024)} МБ"}, status_code=413)
        async with request.form(max_files=1, max_fields=4) as form:
            data = dict(form)
            file = data.get("avatar")
            if isinstance(file, UploadFile):
                avatar = await file.read(MAX_IMAGE["avatars"] + 1)
    else:
        data = await json_body(request)
    name = clean_server_name(data.get("name"))
    if not name:
        return field_error("Название сервера должно содержать от 1 до 48 символов")
    value = data.get("about", "")
    about = clean_text(value).strip() if isinstance(value, str) else None
    if about is None or len(about) > 190:
        return JSONResponse({"error": "Проверьте поля", "fields": {"about": "Описание сервера должно содержать не более 190 символов"}}, status_code=400)
    sid = secrets.token_hex(12)
    chosen = str(data.get("gradient", ""))
    privacy = data.get("private")
    is_private = privacy is not False and privacy != "false"
    avatar_name = None
    if avatar is not None:
        ext, error = validate_profile_image(avatar, "avatars")
        if error is not None:
            return error
        avatar_name = f"{sid}.{ext}"
    conn = db()
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            srv = create_server_data(conn, sid, name, chosen, is_private, owner_id=user["id"], avatar_name=avatar_name, about=about)
            result = server_json(conn, srv)
            if avatar_name:
                (UPLOADS_DIR / "servers" / avatar_name).write_bytes(avatar)
    except Exception:
        remove_upload("servers", avatar_name)
        raise
    finally:
        conn.close()
    await hub.broadcast_presence()
    return {"server": result}


@router.patch("/api/servers/{server_id}")
async def server_update(server_id: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    images = {}
    if request.headers.get("content-type", "").startswith("multipart/form-data"):
        size = request.headers.get("content-length", "")
        if size.isdecimal() and int(size) > MAX_IMAGE["avatars"] + MAX_IMAGE["banners"] + 65536:
            return JSONResponse({"error": "Слишком большой запрос"}, status_code=413)
        async with request.form(max_files=2, max_fields=9) as form:
            data = dict(form)
            for column, kind in (("avatar", "avatars"), ("banner", "banners")):
                upload = form.get(column)
                if isinstance(upload, UploadFile):
                    body = await upload.read(MAX_IMAGE[kind] + 1)
                    ext, error = validate_profile_image(body, kind)
                    if error is not None:
                        return error
                    images[column] = (f"{server_id}-{column}-{secrets.token_hex(8)}.{ext}", body)
    else:
        data = await json_body(request)
    conn = db()
    written = []
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            srv = member_server(conn, user["id"], server_id)
            if not srv or srv["owner_id"] != user["id"]:
                return JSONResponse({"error": "Изменить сервер может только владелец"}, status_code=403)
            name = clean_server_name(data.get("name", srv["name"]))
            value = data.get("about", srv["about"])
            about = clean_text(value).strip() if isinstance(value, str) else None
            if not name:
                return field_error("Название сервера должно содержать от 1 до 48 символов")
            if about is None or len(about) > 190:
                return JSONResponse({"error": "Описание сервера должно содержать не более 190 символов"}, status_code=400)
            privacy = data.get("private", bool(srv["private"]))
            if isinstance(privacy, str) and privacy in ("true", "false"):
                privacy = privacy == "true"
            if not isinstance(privacy, bool):
                return JSONResponse({"error": "Некорректный тип сервера"}, status_code=400)
            short = name[:1].upper() if name != srv["name"] else srv["short"]
            files, framings, removed = {}, {}, set()
            for column, suffix, invalid, stale in (
                ("avatar", "Avatar", "Некорректное кадрирование аватара", "Аватар изменился. Откройте редактор заново."),
                ("banner", "Banner", "Некорректное кадрирование баннера", "Баннер изменился. Откройте редактор заново."),
            ):
                if data.get(f"remove{suffix}") in (True, "true") and column not in images:
                    removed.add(column)
                files[column] = images[column][0] if column in images else None if column in removed else srv[column]
                framings[column] = None if column in images or column in removed else srv[f"{column}_framing"]
                key = f"{column}Framing"
                if key not in data:
                    continue
                raw = data[key]
                if isinstance(raw, str):
                    try:
                        raw = json.loads(raw)
                    except ValueError:
                        raw = None
                framing = image_framing(raw)
                if framing is None:
                    return JSONResponse({"error": invalid}, status_code=400)
                if not files[column] or (
                    column not in images and data.get(f"{column}Source") != upload_url("servers", srv[column])
                ):
                    return JSONResponse({"error": stale}, status_code=409)
                framings[column] = json.dumps(framing)
            for file, body in images.values():
                written.append(file)
                (UPLOADS_DIR / "servers" / file).write_bytes(body)
            conn.execute(
                "UPDATE servers SET name = ?, about = ?, short = ?, avatar = ?, banner = ?, private = ?, "
                "avatar_framing = ?, banner_framing = ? WHERE id = ?",
                (name, about, short, files["avatar"], files["banner"], privacy, framings["avatar"], framings["banner"], server_id),
            )
            if privacy != bool(srv["private"]):
                conn.execute("DELETE FROM server_personal_invites WHERE server_id = ?", (server_id,))
            fresh = member_server(conn, user["id"], server_id)
            result = server_json(conn, fresh)
    except Exception:
        for file in written:
            remove_upload("servers", file)
        raise
    finally:
        conn.close()
    for column in images.keys() | removed:
        remove_upload("servers", srv[column])
    await hub.send_members(server_id, {"type": "server", "server": result})
    return {"server": result}


def delete_server_data(conn, server_id: str):
    channels = conn.execute("SELECT room, lk_room FROM channels WHERE server_id = ?", (server_id,)).fetchall()
    members = {row[0] for row in conn.execute(
        "SELECT u.username FROM users u JOIN server_members m ON m.user_id = u.id WHERE m.server_id = ?", (server_id,)
    )}
    orphans = []
    deleted = 0
    for room in {channel["room"] for channel in channels} | {welcome_room(server_id)}:
        ids, keys = delete_room_data(conn, room)
        deleted += len(ids)
        orphans.extend(keys)
    conn.execute("DELETE FROM server_personal_invites WHERE server_id = ?", (server_id,))
    conn.execute("DELETE FROM channels WHERE server_id = ?", (server_id,))
    conn.execute("DELETE FROM categories WHERE server_id = ?", (server_id,))
    conn.execute("DELETE FROM server_members WHERE server_id = ?", (server_id,))
    conn.execute("DELETE FROM server_members_opt_out WHERE server_id = ?", (server_id,))
    conn.execute("DELETE FROM server_bans WHERE server_id = ?", (server_id,))
    conn.execute("DELETE FROM server_member_restrictions WHERE server_id = ?", (server_id,))
    conn.execute("INSERT OR IGNORE INTO deleted_servers (server_id) VALUES (?)", (server_id,))
    conn.execute("DELETE FROM servers WHERE id = ?", (server_id,))
    return channels, members, deleted, orphans


async def close_channel_connections(channel):
    for ws, _ in list(hub.rooms.get(channel["room"], [])):
        try:
            await ws.close(code=4404)
        except Exception:
            pass
    if channel["lk_room"]:
        await close_voice_room(channel["lk_room"])


async def close_member_connections(username: str, rooms: list[str]):
    for room in rooms:
        for ws, name in list(hub.rooms.get(room, [])):
            if name == username:
                await hub.leave(ws, room)
                try:
                    await ws.close(code=4404)
                except Exception:
                    pass


async def finish_server_delete(srv, channels, members):
    await hub.broadcast_presence()
    await hub.send_users(members, {"type": "server-deleted", "serverId": srv["id"]})
    for channel in channels:
        await close_channel_connections(channel)
    remove_upload("servers", srv["avatar"])
    remove_upload("servers", srv["banner"])


@router.delete("/api/servers/{server_id}")
async def server_delete(server_id: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    name = (await json_body(request)).get("name")
    conn = db()
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            srv = member_server(conn, user["id"], server_id)
            if not srv or srv["owner_id"] != user["id"] or srv["auto_join"]:
                return JSONResponse({"error": "Удалить сервер может только владелец"}, status_code=403)
            if not isinstance(name, str) or name.strip() != srv["name"]:
                return JSONResponse({"error": "Название сервера не совпадает"}, status_code=400)
            channels, members, _, orphans = delete_server_data(conn, server_id)
    finally:
        conn.close()
    purge_s3_keys(orphans)
    await finish_server_delete(srv, channels, members)
    return {"ok": True}

@router.delete("/api/servers/{server_id}/membership")
async def server_leave(server_id: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    notices = None
    conn = db()
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            srv = member_server(conn, user["id"], server_id)
            if not srv:
                return {"ok": True}
            if srv["owner_id"] == user["id"]:
                return JSONResponse({"error": "Владелец не может выйти с сервера"}, status_code=403)
            remove_server_member(conn, srv, user["id"])
            rooms = [r["room"] for r in conn.execute("SELECT room FROM channels WHERE server_id = ?", (server_id,))]
            room = welcome_room(server_id)
            if room in rooms:
                message_id = conn.execute(
                    "INSERT INTO messages (room, username, content, sys) VALUES (?, ?, ?, 'member-left')",
                    (room, user["username"], user["display_name"]),
                ).lastrowid
                notices = (message_id,)
    finally:
        conn.close()
    await close_member_connections(user["username"], rooms)
    await hub.send_members(server_id, {"type": "server-member-removed", "serverId": server_id, "username": user["username"]})
    await hub.broadcast_presence()
    await publish_welcome(notices)
    return {"ok": True}


@router.get("/api/servers/{server_id}/members")
async def server_members(server_id: str, request: Request):
    row = current_user(request)
    if not row:
        return unauthorized()
    conn = db()
    srv = member_server(conn, row["id"], server_id)
    if not srv:
        conn.close()
        return JSONResponse({"error": "Вы не участник этого сервера"}, status_code=403)
    members = server_member_rows(conn, srv)
    conn.close()
    return {"members": members}


ROLE_COLOR_RE = re.compile(r"#[0-9a-fA-F]{6}")
RoleId = Annotated[int, Path(ge=1, le=2**63 - 1)]


@router.post("/api/servers/{server_id}/roles", status_code=201)
async def server_role_create(server_id: str, request: Request):
    return await save_server_role(server_id, request)


@router.put("/api/servers/{server_id}/roles/order")
async def server_roles_reorder(server_id: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    order = (await json_body(request)).get("roles")
    conn = db()
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            srv = member_server(conn, user["id"], server_id)
            if not srv or srv["owner_id"] != user["id"]:
                return JSONResponse({"error": "Управлять ролями может только владелец сервера"}, status_code=403)
            ids = {row["id"] for row in conn.execute("SELECT id FROM server_roles WHERE server_id = ?", (server_id,))}
            if (not isinstance(order, list) or len(order) != len(ids)
                    or any(type(role_id) is not int for role_id in order) or set(order) != ids):
                return JSONResponse({"error": "Список ролей изменился. Обновите страницу"}, status_code=409)
            conn.executemany(
                "UPDATE server_roles SET position = ? WHERE server_id = ? AND id = ?",
                ((position, server_id, role_id) for position, role_id in enumerate(order)),
            )
            result = server_json(conn, srv)
    finally:
        conn.close()
    await hub.send_members(server_id, {"type": "server", "server": result})
    return {"server": result}


@router.patch("/api/servers/{server_id}/roles/{role_id}")
async def server_role_update(server_id: str, role_id: RoleId, request: Request):
    return await save_server_role(server_id, request, role_id)


@router.delete("/api/servers/{server_id}/roles/{role_id}")
async def server_role_delete(server_id: str, role_id: RoleId, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    conn = db()
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            srv = member_server(conn, user["id"], server_id)
            if not srv or srv["owner_id"] != user["id"]:
                return JSONResponse({"error": "Управлять ролями может только владелец сервера"}, status_code=403)
            deleted = conn.execute(
                "DELETE FROM server_roles WHERE server_id = ? AND id = ?", (server_id, role_id)
            ).rowcount
            if not deleted:
                return JSONResponse({"error": "Роль не найдена"}, status_code=404)
            result = server_json(conn, srv)
    finally:
        conn.close()
    await hub.send_members(server_id, {"type": "server", "server": result})
    return {"server": result}


async def save_server_role(server_id: str, request: Request, role_id: int | None = None):
    user = current_user(request)
    if not user:
        return unauthorized()
    data = await json_body(request)
    raw_name, color = data.get("name"), data.get("color")
    name = " ".join(clean_text(raw_name).split()) if isinstance(raw_name, str) else ""
    conn = db()
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            srv = member_server(conn, user["id"], server_id)
            if not srv or srv["owner_id"] != user["id"]:
                return JSONResponse({"error": "Управлять ролями может только владелец сервера"}, status_code=403)
            if not 1 <= len(name) <= 32 or "\x00" in name:
                return field_error("Название роли должно содержать от 1 до 32 символов")
            if name.casefold() == "@everyone":
                return field_error("Название @everyone зарезервировано")
            if not isinstance(color, str) or not ROLE_COLOR_RE.fullmatch(color):
                return JSONResponse({"error": "Некорректный цвет роли"}, status_code=400)
            if role_id is None:
                position = conn.execute(
                    "SELECT COALESCE(MAX(position), -1) + 1 FROM server_roles WHERE server_id = ?", (server_id,)
                ).fetchone()[0]
                role_id = conn.execute(
                    "INSERT INTO server_roles (server_id, name, color, position) VALUES (?, ?, ?, ?)",
                    (server_id, name, color.lower(), position),
                ).lastrowid
            else:
                updated = conn.execute(
                    "UPDATE server_roles SET name = ?, color = ? WHERE server_id = ? AND id = ?",
                    (name, color.lower(), server_id, role_id),
                ).rowcount
                if not updated:
                    return JSONResponse({"error": "Роль не найдена"}, status_code=404)
            result = server_json(conn, srv)
    finally:
        conn.close()
    await hub.send_members(server_id, {"type": "server", "server": result})
    return {"server": result, "roleId": role_id}


@router.put("/api/servers/{server_id}/roles/{role_id}/members/{username}")
@router.delete("/api/servers/{server_id}/roles/{role_id}/members/{username}")
async def server_role_member(server_id: str, role_id: RoleId, username: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    conn = db()
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            srv = member_server(conn, user["id"], server_id)
            if not srv or srv["owner_id"] != user["id"]:
                return JSONResponse({"error": "Управлять ролями может только владелец сервера"}, status_code=403)
            if not conn.execute("SELECT 1 FROM server_roles WHERE server_id = ? AND id = ?", (server_id, role_id)).fetchone():
                return JSONResponse({"error": "Роль не найдена"}, status_code=404)
            member = conn.execute(
                "SELECT m.user_id FROM server_members m JOIN users u ON u.id = m.user_id "
                "WHERE m.server_id = ? AND u.username = ?",
                (server_id, username),
            ).fetchone()
            if not member:
                return JSONResponse({"error": "Участник сервера не найден"}, status_code=404)
            params = (server_id, member["user_id"], role_id)
            if request.method == "PUT":
                conn.execute("INSERT OR IGNORE INTO server_role_members (server_id, user_id, role_id) VALUES (?, ?, ?)", params)
            else:
                conn.execute("DELETE FROM server_role_members WHERE server_id = ? AND user_id = ? AND role_id = ?", params)
            result = server_json(conn, srv)
    finally:
        conn.close()
    await hub.send_members(server_id, {"type": "server", "server": result})
    return {"server": result}


@router.get("/api/servers/{server_id}/nickname")
@router.put("/api/servers/{server_id}/nickname")
async def server_nickname(server_id: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    changing = request.method == "PUT"
    value = (await json_body(request)).get("nickname") if changing else ""
    if not isinstance(value, str):
        return JSONResponse({"error": "Некорректный ник на сервере"}, status_code=400)
    nickname = " ".join(value.split())[:MAX_DISPLAY_LEN]
    params = (server_id, user["id"])
    conn = db()
    try:
        with conn:
            if changing:
                updated = conn.execute(
                    "UPDATE server_members SET nickname = ? WHERE server_id = ? AND user_id = ?",
                    (nickname, *params),
                ).rowcount
            else:
                member = conn.execute(
                    "SELECT nickname FROM server_members WHERE server_id = ? AND user_id = ?", params
                ).fetchone()
                updated = member is not None
                if member:
                    nickname = member["nickname"]
        if not updated:
            return JSONResponse({"error": "Вы не участник этого сервера"}, status_code=403)
    finally:
        conn.close()
    if changing:
        await hub.send_members(server_id, {"type": "server-nickname", "serverId": server_id,
                                           "username": user["username"], "nickname": nickname})
    return {"nickname": nickname}


def server_member_rows(conn, srv):
    rows = conn.execute(
        "SELECT u.*, m.joined_at, m.nickname, r.timeout_until FROM server_members m JOIN users u ON u.id = m.user_id "
        "LEFT JOIN server_member_restrictions r ON r.server_id = m.server_id AND r.user_id = m.user_id "
        "WHERE m.server_id = ? ORDER BY u.display_name COLLATE NOCASE",
        (srv["id"],),
    ).fetchall()
    statuses = hub.statuses()
    return [
            {**public_user(r), "joinedAt": to_iso(r["joined_at"]), "status": statuses.get(r["username"], "offline"),
             "serverOwner": r["id"] == srv["owner_id"], "serverNickname": r["nickname"], "timeoutUntil": r["timeout_until"]}
            for r in rows
    ]
