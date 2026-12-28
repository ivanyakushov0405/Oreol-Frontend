import asyncio
import base64
import hashlib
import os
import re
import urllib.parse
from contextlib import asynccontextmanager, suppress
from pathlib import Path

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException

from backend.accounts.routes import router as accounts_router
from backend.admin.routes import legacy_router as legacy_admin_router, router as admin_router
from backend.chat.direct import router as direct_router
from backend.chat.routes import router as chat_router
from backend.media.attachments import retry_media_deletions, router as attachments_router
from backend.media.link_previews import router as link_previews_router
from backend.servers.channels import router as channels_router
from backend.servers.invites import router as invites_router
from backend.servers.moderation import router as moderation_router
from backend.servers.routes import router as servers_router
from backend.voice.routes import router as voice_router
from backend.accounts.auth import SESSION_COOKIE, UPLOADS_DIR, same_origin
from backend.core.config import LK_SERVER_URL, PROJECT_ROOT
from backend.core.database import init_attachments_db, init_auth_db, init_chat_features, init_db, init_servers_db
from backend.servers.routes import init_channel_layout

init_db()
init_chat_features()
init_attachments_db()
init_auth_db()
init_servers_db()
init_channel_layout()

@asynccontextmanager
async def lifespan(app: FastAPI):
    cleanup = asyncio.create_task(retry_media_deletions())
    try:
        yield
    finally:
        cleanup.cancel()
        with suppress(asyncio.CancelledError):
            await cleanup


app = FastAPI(lifespan=lifespan)
for router in (
    accounts_router,
    admin_router,
    legacy_admin_router,
    attachments_router,
    voice_router,
    chat_router,
    direct_router,
    servers_router,
    invites_router,
    moderation_router,
    channels_router,
    link_previews_router,
):
    app.include_router(router)
app.mount("/api/uploads", StaticFiles(directory=UPLOADS_DIR), name="uploads")


WEB_DIST = Path(os.getenv("WEB_DIST", PROJECT_ROOT / "web" / "dist"))


# Security headers. Page CSP: own scripts only (the inline theme script in index.html is allowed by hash),
# external resources only for Google Fonts, no framing by other sites.
_csp_cache: tuple[float, str] | None = None


def _origins(url: str) -> str:
    """wss://host/rtc -> "wss://host https://host": LiveKit uses both WebSocket and HTTP."""
    u = urllib.parse.urlsplit(url)
    if not u.netloc:
        return ""
    http = {"wss": "https", "ws": "http"}.get(u.scheme, u.scheme)
    return f"{u.scheme}://{u.netloc} {http}://{u.netloc}"


def page_csp() -> str:
    global _csp_cache
    index = WEB_DIST / "index.html"
    try:
        mtime = index.stat().st_mtime
    except OSError:
        mtime = 0.0
    if _csp_cache and _csp_cache[0] == mtime:
        return _csp_cache[1]
    hashes = []
    if mtime:
        page = index.read_text(encoding="utf-8")
        for body in re.findall(r"<script(?![^>]*\ssrc=)[^>]*>(.*?)</script>", page, re.S):
            digest = base64.b64encode(hashlib.sha256(body.encode()).digest()).decode()
            hashes.append(f"'sha256-{digest}'")
    csp = "; ".join(
        [
            "default-src 'self'",
            "script-src 'self' blob: 'wasm-unsafe-eval' " + " ".join(hashes),
            "worker-src 'self' blob:",
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
            "font-src 'self' data: https://fonts.gstatic.com",
            "img-src 'self' data: blob:",
            "media-src 'self' blob:",
            f"connect-src 'self' {_origins(LK_SERVER_URL)}".rstrip(),
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'none'",
        ]
    )
    _csp_cache = (mtime, csp)
    return csp


@app.middleware("http")
async def security_headers(request: Request, call_next):
    if (
        request.method not in ("GET", "HEAD", "OPTIONS")
        and request.cookies.get(SESSION_COOKIE)
        and not same_origin(request.headers)
    ):
        return JSONResponse({"error": "Запрос с чужого сайта"}, status_code=403)
    resp = await call_next(request)
    h = resp.headers
    h.setdefault("X-Content-Type-Options", "nosniff")
    h.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    h.setdefault("X-Frame-Options", "DENY")
    h.setdefault("Permissions-Policy", "camera=(self), microphone=(self), display-capture=(self), geolocation=()")
    if request.headers.get("x-forwarded-proto") == "https" or request.url.scheme == "https":
        h.setdefault("Strict-Transport-Security", "max-age=31536000")
    if h.get("content-type", "").startswith("text/html"):
        h.setdefault("Content-Security-Policy", page_csp())
    return resp


class SpaStatic(StaticFiles):
    """SPA routing: page URLs (/servers/..., /settings/...) get index.html and the UI parses them.
    Missing files (with an extension) and /api still return 404.
    """

    async def get_response(self, path, scope):
        page = not path.startswith("api") and "." not in path.rsplit("/", 1)[-1]
        try:
            resp = await super().get_response(path, scope)
        except HTTPException as e:
            if e.status_code == 404 and page:
                return await super().get_response("index.html", scope)
            raise
        # A custom 404.html is returned as a response, not raised
        if resp.status_code == 404 and page:
            return await super().get_response("index.html", scope)
        return resp


if WEB_DIST.is_dir():
    app.mount("/", SpaStatic(directory=WEB_DIST, html=True), name="web")


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000)
