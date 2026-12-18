import hashlib
import re
import secrets

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from backend.accounts.auth import current_user, unauthorized
from backend.chat.presence import publish_welcome
from backend.core.database import add_server_member, db, member_server
from backend.core.http import json_body
from backend.servers.routes import server_card_json, server_json
from backend.core.text import clean_text, to_iso

router = APIRouter()

INVITE_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{12}(?:[A-Za-z0-9_-]{20})?")
MAX_ACTIVE_INVITES = 5


def active_invites(conn, server_id: str):
    return conn.execute(
        "SELECT * FROM server_invites WHERE server_id = ? AND revoked_at IS NULL AND expires_at > CURRENT_TIMESTAMP "
        "ORDER BY expires_at DESC, rowid DESC", (server_id,),
    ).fetchall()


def invite_item(invite, srv, user_id: int):
    return {
        "id": invite["token_hash"], "token": invite["token"], "expiresAt": to_iso(invite["expires_at"]),
        "label": invite["label"], "canRevoke": user_id == srv["owner_id"],
    }


def insert_invite(conn, server_id: str, creator_id: int, label: str):
    while True:
        token = secrets.token_urlsafe(9)
        digest = hashlib.sha256(token.encode()).hexdigest()
        if conn.execute("SELECT 1 FROM deleted_server_invites WHERE token_hash = ?", (digest,)).fetchone():
            continue
        if conn.execute(
            "INSERT OR IGNORE INTO server_invites (token_hash, server_id, expires_at, token, created_by, label) "
            "VALUES (?, ?, datetime('now', '+7 days'), ?, ?, ?)", (digest, server_id, token, creator_id, label),
        ).rowcount:
            return conn.execute("SELECT * FROM server_invites WHERE token_hash = ?", (digest,)).fetchone()


@router.get("/api/servers/{server_id}/invites")
async def invites_list(server_id: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    conn = db()
    try:
        srv = member_server(conn, user["id"], server_id)
        if not srv:
            return JSONResponse({"error": "Вы не участник этого сервера"}, status_code=403)
        if not srv["private"]:
            return {"public": True, "invites": []}
        if srv["owner_id"] != user["id"]:
            return JSONResponse({"error": "Приглашениями приватного сервера управляет только владелец"}, status_code=403)
        return {"public": False, "invites": [invite_item(row, srv, user["id"]) for row in active_invites(conn, server_id)]}
    finally:
        conn.close()


@router.post("/api/servers/{server_id}/invites", status_code=201)
async def invite_create(server_id: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    value = (await json_body(request)).get("label", "")
    label = " ".join(clean_text(value).split()) if isinstance(value, str) else ""
    if len(label) > 60:
        return JSONResponse({"error": "Название приглашения должно содержать не более 60 символов"}, status_code=400)
    conn = db()
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            srv = member_server(conn, user["id"], server_id)
            if not srv:
                return JSONResponse({"error": "Вы не участник этого сервера"}, status_code=403)
            if not srv["private"]:
                return JSONResponse({"error": "У публичного сервера одна постоянная ссылка"}, status_code=409)
            if srv["owner_id"] != user["id"]:
                return JSONResponse({"error": "Приглашениями приватного сервера управляет только владелец"}, status_code=403)
            if len(active_invites(conn, server_id)) >= MAX_ACTIVE_INVITES:
                return JSONResponse({"error": "На сервере уже 5 активных приглашений"}, status_code=409)
            invite = insert_invite(conn, server_id, user["id"], label)
        return invite_item(invite, srv, user["id"])
    finally:
        conn.close()


@router.delete("/api/servers/{server_id}/invites/{invite_id}")
async def invite_revoke(server_id: str, invite_id: str, request: Request):
    return change_invite(server_id, invite_id, request, replace=False)


@router.post("/api/servers/{server_id}/invites/{invite_id}/refresh")
async def invite_refresh(server_id: str, invite_id: str, request: Request):
    return change_invite(server_id, invite_id, request, replace=True)


def change_invite(server_id: str, invite_id: str, request: Request, replace: bool):
    user = current_user(request)
    if not user:
        return unauthorized()
    conn = db()
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            srv = member_server(conn, user["id"], server_id)
            if not srv:
                return JSONResponse({"error": "Вы не участник этого сервера"}, status_code=403)
            if srv["owner_id"] != user["id"]:
                return JSONResponse({"error": "Приглашениями приватного сервера управляет только владелец"}, status_code=403)
            invite = conn.execute(
                "SELECT created_by, label, revoked_at, expires_at > CURRENT_TIMESTAMP AS active "
                "FROM server_invites WHERE token_hash = ? AND server_id = ?", (invite_id, server_id)
            ).fetchone()
            if not invite:
                return JSONResponse({"error": "Приглашение недействительно или истекло"}, status_code=404)
            if replace and (not srv["private"] or invite["revoked_at"] or not invite["active"]):
                return JSONResponse({"error": "Приглашение уже недействительно"}, status_code=409)
            conn.execute("UPDATE server_invites SET revoked_at = CURRENT_TIMESTAMP, token = NULL WHERE token_hash = ?", (invite_id,))
            if replace:
                fresh = insert_invite(conn, server_id, invite["created_by"] or user["id"], invite["label"])
                return invite_item(fresh, srv, user["id"])
        return {"ok": True}
    finally:
        conn.close()


@router.api_route("/api/invites/{token}", methods=["GET", "POST"])
async def server_invite(token: str, request: Request):
    digest = hashlib.sha256(token.encode()).hexdigest() if INVITE_TOKEN_RE.fullmatch(token) else None
    return await server_join(
        request,
        "SELECT s.*, i.expires_at AS invite_expires_at FROM servers s JOIN server_invites i ON i.server_id = s.id "
        "WHERE i.token_hash = ? AND i.expires_at > CURRENT_TIMESTAMP AND i.revoked_at IS NULL AND s.private = 1",
        digest,
        "Приглашение недействительно или истекло",
        invite=True,
    )


@router.api_route("/api/servers/{server_id}/join", methods=["GET", "POST"])
async def public_server_join(server_id: str, request: Request):
    return await server_join(
        request, "SELECT * FROM servers WHERE id = ? AND private = 0", server_id,
        "Сервер не найден",
    )


async def server_join(request: Request, query: str, value: str | None, unavailable: str, invite: bool = False):
    user = current_user(request)
    if not user:
        return unauthorized()
    conn = db()
    try:
        with conn:
            joining = request.method == "POST"
            if joining:
                conn.execute("BEGIN IMMEDIATE")
            srv = conn.execute(query, (value,)).fetchone()
            if not srv:
                if not invite and conn.execute("SELECT 1 FROM deleted_servers WHERE server_id = ?", (value,)).fetchone():
                    return JSONResponse({"error": "Сервер был удален"}, status_code=410)
                if not invite and conn.execute(
                    "SELECT 1 FROM servers WHERE id = ? AND private = 1", (value,)
                ).fetchone():
                    return JSONResponse({"error": "Сервер недоступен по прямой ссылке"}, status_code=404)
                if invite and conn.execute("SELECT 1 FROM deleted_server_invites WHERE token_hash = ?", (value,)).fetchone():
                    return JSONResponse({"error": "Сервер был удален"}, status_code=410)
                if invite and conn.execute(
                    "SELECT 1 FROM server_invites i JOIN servers s ON s.id = i.server_id "
                    "WHERE i.token_hash = ? AND (i.revoked_at IS NOT NULL OR s.private = 0)", (value,),
                ).fetchone():
                    return JSONResponse({"error": "Приглашение отозвано"}, status_code=410)
                if invite and conn.execute(
                    "SELECT 1 FROM server_invites WHERE token_hash = ? AND expires_at <= CURRENT_TIMESTAMP", (value,)
                ).fetchone():
                    return JSONResponse({"error": "Приглашение истекло"}, status_code=410)
                return JSONResponse({"error": unavailable}, status_code=404)
            if joining:
                ids = add_server_member(conn, srv["id"], user["id"])
                conn.commit()
                await publish_welcome(ids)
                return {"server": server_json(conn, srv)}
            count = conn.execute("SELECT COUNT(*) FROM server_members WHERE server_id = ?", (srv["id"],)).fetchone()[0]
            result = {"serverId": srv["id"], "card": server_card_json(srv), "memberCount": count,
                      "member": bool(member_server(conn, user["id"], srv["id"]))}
            if invite:
                result["expiresAt"] = to_iso(srv["invite_expires_at"])
            return result
    finally:
        conn.close()
