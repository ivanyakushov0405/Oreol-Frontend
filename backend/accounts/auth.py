import hashlib
import hmac
import json
import os
import re
import secrets
import urllib.parse
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse

from backend.core.config import DB_NAME
from backend.core.database import db
from backend.core.text import MAX_NAME_LEN, to_iso

NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9 ._-]{1,31}$")


# Names that cannot be taken: @everyone and @here ping the whole chat, the rest impersonate the system.
RESERVED_NAMES = {"everyone", "here", "all", "channel", "admin", "administrator", "moderator", "system", "oreol", "support"}
RESERVED_MSG = "Это имя зарезервировано, выберите другое"


def reserved_name(name: str) -> bool:
    return re.sub(r"[^a-z0-9]", "", name.lower()) in RESERVED_NAMES


def clean_name(value: str) -> str:
    name = " ".join((value or "").split())[:MAX_NAME_LEN]
    return name if NAME_RE.match(name) else ""


# Accounts: email + password, no email confirmation. Passwords use stdlib scrypt, sessions are random tokens
# in the sessions table. Avatars and banners are files in UPLOADS_DIR served from /api/uploads/.

UPLOADS_DIR = Path(os.getenv("UPLOADS_DIR", Path(DB_NAME).resolve().parent / "uploads"))
(UPLOADS_DIR / "avatars").mkdir(parents=True, exist_ok=True)
(UPLOADS_DIR / "banners").mkdir(parents=True, exist_ok=True)
(UPLOADS_DIR / "servers").mkdir(parents=True, exist_ok=True)

EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,24}$")
MIN_PASSWORD_LEN = 8
MAX_DISPLAY_LEN = 32
MAX_BIO_LEN = 190
IMAGE_TYPES = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif"}
MAX_IMAGE = {"avatars": 3 * 1024 * 1024, "banners": 6 * 1024 * 1024}

# A session lives 30 days after its last use: active users stay signed in, a stolen and abandoned token dies.
SESSION_DAYS = 30

STATUSES = ("online", "idle", "dnd", "offline")  # offline means invisible

def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${digest.hex()}"


def check_password(password: str, stored: str) -> bool:
    try:
        _, salt_hex, digest_hex = stored.split("$")
        digest = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt_hex), n=2**14, r=8, p=1, dklen=32)
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, TypeError):
        return False


def upload_url(kind: str, file: str | None) -> str | None:
    return f"/api/uploads/{kind}/{file}" if file else None


def public_user(row) -> dict:
    return {
        "username": row["username"],
        "displayName": row["display_name"],
        "bio": row["bio"],
        "avatar": upload_url("avatars", row["avatar"]),
        "banner": upload_url("banners", row["banner"]),
        "avatarFraming": json.loads(row["avatar_framing"]) if row["avatar_framing"] else None,
        "bannerFraming": json.loads(row["banner_framing"]) if row["banner_framing"] else None,
        "createdAt": to_iso(row["created_at"]),
        "lastSeen": to_iso(row["last_seen"]),
    }


def me_user(row) -> dict:
    return {**public_user(row), "id": row["id"], "email": row["email"], "phone": row["phone"], "status": row["status"]}


def new_session(user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    conn = db()
    conn.execute("INSERT INTO sessions (token, user_id, last_used) VALUES (?, ?, CURRENT_TIMESTAMP)", (token, user_id))
    conn.execute(
        "DELETE FROM sessions WHERE COALESCE(last_used, created_at) < datetime('now', ?)", (f"-{SESSION_DAYS} days",)
    )
    conn.commit()
    conn.close()
    return token


def user_by_token(token: str | None):
    if not token:
        return None
    conn = db()
    row = conn.execute(
        "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id "
        "WHERE s.token = ? AND COALESCE(s.last_used, s.created_at) >= datetime('now', ?)",
        (token, f"-{SESSION_DAYS} days"),
    ).fetchone()
    if row:
        # bump last_used at most hourly so not every request writes to the DB
        conn.execute(
            "UPDATE sessions SET last_used = CURRENT_TIMESTAMP WHERE token = ? "
            "AND (last_used IS NULL OR last_used < datetime('now', '-1 hour'))",
            (token,),
        )
        conn.commit()
    conn.close()
    return row


SESSION_COOKIE = "oreol_session"


def bearer(request: Request) -> str | None:
    auth = request.headers.get("authorization", "")
    return auth[7:].strip() if auth.lower().startswith("bearer ") else None


def session_token(request) -> str | None:
    # HttpOnly cookie is the primary carrier; Bearer stays for migrating old clients and scripts
    return request.cookies.get(SESSION_COOKIE) or bearer(request)


def current_user(request: Request):
    return user_by_token(session_token(request))


def set_session_cookie(resp, token: str, request: Request):
    https = request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"
    resp.set_cookie(
        SESSION_COOKIE, token, max_age=SESSION_DAYS * 86400, path="/", httponly=True, secure=https, samesite="lax"
    )
    return resp


def same_origin(headers) -> bool:
    """Cookie auth needs a CSRF guard: SameSite=Lax still lets sibling subdomains through."""
    site = headers.get("sec-fetch-site")
    if site:
        return site in ("same-origin", "none")
    origin = headers.get("origin")
    if not origin:
        return True
    return urllib.parse.urlsplit(origin).netloc == headers.get("host", "")


def unauthorized():
    return JSONResponse({"error": "Нужно войти в аккаунт"}, status_code=401)
