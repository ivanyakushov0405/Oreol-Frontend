import asyncio
import hmac
import os
import re
import secrets
from contextlib import closing

from fastapi import APIRouter, Depends, HTTPException, Path, Security
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field, StrictBool, model_validator

from backend.chat.messages import delete_room_data
from backend.chat.presence import hub
from backend.chat.presence import publish_welcome
from backend.core.database import SERVER_GRADIENTS, add_server_member, db, remove_server_member
from backend.media.attachments import flush_media_deletions
from backend.servers.channels import delete_channel_data
from backend.servers.routes import (
    channel_json,
    clean_server_name,
    close_channel_connections,
    close_member_connections,
    create_server_data,
    delete_server_data,
    finish_server_delete,
    server_json,
)
from backend.voice.routes import disconnect_voice_participant

ADMIN_TOKEN = os.getenv("ADMIN_TOKEN", "")
bearer = HTTPBearer(auto_error=False, scheme_name="AdminToken")


def admin_denial(credentials: HTTPAuthorizationCredentials | None):
    if not ADMIN_TOKEN:
        return 404, "not found"
    token = credentials.credentials.strip() if credentials else ""
    if not token or not hmac.compare_digest(token.encode(), ADMIN_TOKEN.encode()):
        return 403, "forbidden"
    return None


def require_admin(credentials: HTTPAuthorizationCredentials | None = Security(bearer)):
    denied = admin_denial(credentials)
    if denied:
        raise HTTPException(status_code=denied[0], detail=denied[1])


router = APIRouter(prefix="/api/admin", tags=["Admin"], dependencies=[Depends(require_admin)])
legacy_router = APIRouter(tags=["Admin"])


class UserTarget(BaseModel):
    username: str | None = None
    user_id: int | None = Field(default=None, gt=0)

    @model_validator(mode="after")
    def one_identifier(self):
        if (self.username is None) == (self.user_id is None):
            raise ValueError("Specify username or user_id")
        return self


class ServerCreate(BaseModel):
    id: str | None = None
    name: str
    auto_join: StrictBool = False
    private: StrictBool = True
    gradient: int | None = Field(default=None, ge=0, lt=len(SERVER_GRADIENTS))
    owner: UserTarget | None = None


class ServerMemberTarget(UserTarget):
    server_id: str


def find_user(conn, target: UserTarget | str):
    if isinstance(target, UserTarget):
        if target.user_id is not None:
            user = conn.execute(
                "SELECT id, username FROM users WHERE id = ?",
                (target.user_id,)
            ).fetchone()
        else:
            clean_username = target.username.strip().removeprefix("@")
            user = conn.execute(
                "SELECT id, username FROM users WHERE username = ?",
                (clean_username,)
            ).fetchone()
    else:
        clean_username = target.strip().removeprefix("@")
        user = conn.execute(
            "SELECT id, username FROM users WHERE username = ?",
            (clean_username,)
        ).fetchone()

    if not user:
        raise HTTPException(status_code=404, detail="Пользователь не найден")
    return user


def find_server(conn, server_id: str):
    server = conn.execute("SELECT * FROM servers WHERE id = ?", (server_id,)).fetchone()
    if not server:
        raise HTTPException(status_code=404, detail="Сервер не найден")
    return server


def find_channel(conn, room: str):
    channel = conn.execute("SELECT * FROM channels WHERE room = ?", (room,)).fetchone()
    if not channel:
        raise HTTPException(status_code=404, detail="Канал не найден")
    return channel


def admin_server_json(conn, server):
    owner = conn.execute("SELECT username FROM users WHERE id = ?", (server["owner_id"],)).fetchone()
    return {**server_json(conn, server), "auto_join": bool(server["auto_join"]), "owner_username": owner[0] if owner else None}


async def media_result(keys):
    keys = set(keys)
    pending = await asyncio.to_thread(flush_media_deletions, keys)
    return {"files": len(keys), "media_deleted": len(keys) - pending, "media_pending": pending}


@router.get("/users")
def users_list(username: str | None = None):
    with closing(db()) as conn:
        if username:
            row = conn.execute("SELECT id, username, phone, email, display_name FROM users WHERE username = ?",(username,),).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Пользователь не найден")
            return {"user": dict(row)}

        return {"users": [dict(row) for row in conn.execute("SELECT id, username, phone, email, display_name FROM users ORDER BY id")]}


ALLOWED_INCLUDES = {"all", "info", "categories", "channels", "members"}

def parse_include(include: str) -> set[str]:
    parts = {p.strip().lower() for p in re.split(r"[+,\s]+", include) if p.strip()}

    if not parts:
        return {"info", "categories", "channels", "members"}

    invalid = parts - ALLOWED_INCLUDES
    if invalid:
        raise HTTPException(
            status_code=400,
            detail=f"Недопустимые значения include: {', '.join(invalid)}"
        )

    if "all" in parts:
        return {"info", "categories", "channels", "members"}

    return parts

@router.get("/servers")
def servers_list(server_id: str | None = None, include: str = "all"):
    fields = parse_include(include)

    with closing(db()) as conn:
        def build_server(row) -> dict:
            base_info = admin_server_json(conn, row)
            id = base_info.pop("id", [])
            name = base_info.pop("name", [])
            private = base_info.pop("private", [])
            categories = base_info.pop("categories", [])
            channels = base_info.pop("channels", [])
            data = {"id": id, "name": name, "private": private}

            if "info" in fields:
                data["info"] = base_info

            if "categories" in fields:
                data["categories"] = categories

            if "channels" in fields:
                data["channels"] = channels

            if "members" in fields:
                if row["auto_join"]:
                    data["members"] = ["auto_join is true"]
                else:
                    m_rows = conn.execute(
                        "SELECT u.id, u.username FROM server_members m "
                        "JOIN users u ON u.id = m.user_id "
                        "WHERE m.server_id = ? ORDER BY u.id",
                        (row["id"],)
                    ).fetchall()
                    data["members"] = [{"id": r["id"], "username": r["username"]} for r in m_rows]

            return data

        if server_id:
            ser = find_server(conn, server_id)
            return {"server": build_server(ser)}

        rows = conn.execute("SELECT * FROM servers ORDER BY position, id").fetchall()
        return {"servers": [build_server(row) for row in rows]}


@router.post("/servers", status_code=201)
async def server_create(data: ServerCreate):
    name = clean_server_name(data.name)
    if not name:
        raise HTTPException(status_code=400, detail="Название сервера должно содержать от 1 до 48 символов")
    sid = (data.id.strip() if data.id else None) or secrets.token_hex(12)
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        owner_id = find_user(conn, data.owner)["id"] if data.owner else None
        server = create_server_data(conn, sid, name, str(data.gradient), data.private,
                                    owner_id=owner_id, auto_join=data.auto_join)
        result = admin_server_json(conn, server)
    await hub.broadcast_presence()
    return {"server": result}


@router.delete("/servers/{server_id}")
async def server_delete(server_id: str):
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        server = find_server(conn, server_id)
        channels, members, deleted, keys = delete_server_data(conn, server_id)
    await finish_server_delete(server, channels, members)
    media = await media_result(keys)
    return {"ok": True, "channels": len(channels), "messages": deleted, **media}


@router.get("/channels")
def channels_list(server_id: str | None = None):
    with closing(db()) as conn:
        if server_id is not None:
            find_server(conn, server_id)
        rows = conn.execute(
            "SELECT c.*, s.name AS server_name FROM channels c JOIN servers s ON s.id = c.server_id "
            "WHERE (? IS NULL OR c.server_id = ?) ORDER BY s.position, s.id, c.position, c.id", (server_id, server_id)
        ).fetchall()
        return {"channels": [{**channel_json(row), "channel_id": row["id"], "server_id": row["server_id"],
                              "server_name": row["server_name"]} for row in rows]}


@router.delete("/channels/{room}")
async def channel_delete(room: str):
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        channel = find_channel(conn, room)
        server = find_server(conn, channel["server_id"])
        deleted, keys = delete_channel_data(conn, channel)
        result = admin_server_json(conn, server)
    await hub.send_members(server["id"], {"type": "server", "server": result})
    await close_channel_connections(channel)
    media = await media_result(keys)
    return {"ok": True, "server": result, "messages": deleted, **media}


async def add_member(server_id: str, target: UserTarget):
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        server = find_server(conn, server_id)
        user = find_user(conn, target)
        added = add_server_member(conn, server["id"], user["id"])
        result = admin_server_json(conn, server)
    if added:
        await hub.broadcast_presence()
        await publish_welcome(added)
        await hub.send_members(server["id"], {"type": "server", "server": result})
    return {"ok": True, "added": bool(added), "user_id": user["id"], "username": user["username"], "server_id": server["id"]}


@router.post("/servers/{server_id}/members/{username}")
async def server_add_member(server_id: str, username: str):
    return await add_member(server_id, username)


@router.delete("/servers/{server_id}/members/{username}")
async def server_remove_member(server_id: str, username: str):
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        server = find_server(conn, server_id)
        user = find_user(conn, username)
        user_id = user["id"]
        removed = remove_server_member(conn, server, user_id)
        owner_removed = server["owner_id"] == user_id
        if owner_removed:
            conn.execute("UPDATE servers SET owner_id = NULL WHERE id = ?", (server_id,))
        channels = conn.execute("SELECT room, lk_room FROM channels WHERE server_id = ?", (server_id,)).fetchall()
        result = admin_server_json(conn, find_server(conn, server_id)) if owner_removed else None
    await hub.send_users({user["username"]}, {"type": "server-left", "serverId": server_id})
    await close_member_connections(user["username"], [channel["room"] for channel in channels])
    if removed:
        await hub.send_members(server_id, {"type": "server-member-removed", "serverId": server_id, "username": user["username"]})
        await hub.broadcast_presence()
    if result is not None:
        await hub.send_members(server_id, {"type": "server", "server": result})
    voice_disconnected = await disconnect_voice_participant(user["username"], [channel["lk_room"] for channel in channels if channel["lk_room"]])
    return {"ok": True, "removed": removed, "owner_removed": owner_removed, "user_id": user_id,
            "username": user["username"], "server_id": server_id, "voice_disconnected": voice_disconnected}


async def change_owner(server_id: str, target: UserTarget | None):
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        find_server(conn, server_id)
        owner_id = find_user(conn, target)["id"] if target else None
        ids = add_server_member(conn, server_id, owner_id) if owner_id is not None else None
        conn.execute("UPDATE servers SET owner_id = ? WHERE id = ?", (owner_id, server_id))
        server = admin_server_json(conn, find_server(conn, server_id))
    if ids:
        await hub.broadcast_presence()
    await publish_welcome(ids)
    await hub.send_members(server_id, {"type": "server", "server": server})
    return {"ok": True, "server": server}


@router.put("/servers/{server_id}/owner")
async def server_set_owner(server_id: str, target: UserTarget):
    return await change_owner(server_id, target)


@router.delete("/servers/{server_id}/owner")
async def server_remove_owner(server_id: str):
    return await change_owner(server_id, None)


@router.delete("/channels/{room}/messages")
async def clear_chat(room: str):
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        ids, keys = delete_room_data(conn, room)
    if ids:
        await hub.send(room, {"type": "deleted", "ids": ids})
        await hub.nudge_unread(room)
    media = await media_result(keys)
    return {"ok": True, "messages": len(ids), **media}


@legacy_router.delete("/clear_chat/{room_name}")
async def clear_chat_legacy(room_name: str, credentials: HTTPAuthorizationCredentials | None = Security(bearer)):
    denied = admin_denial(credentials)
    if denied:
        return JSONResponse({"error": denied[1]}, status_code=denied[0])
    return await clear_chat(room_name)
