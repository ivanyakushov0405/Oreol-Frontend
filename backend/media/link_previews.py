import asyncio
import codecs
import hashlib
import hmac
import html as html_lib
import http.client
import ipaddress
import json
import re
import secrets
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from fastapi.responses import Response

from backend.accounts.auth import current_user, unauthorized

router = APIRouter()

# Link previews (Open Graph). The server fetches the link itself, so only the public internet is allowed:
# private, loopback and reserved ranges are rejected, on every redirect too.

LINK_MAX_BYTES = 2 * 1024 * 1024  # YouTube puts ~850 KB of inline scripts before its og: tags
GIF_SITES = ("tenor.com", "giphy.com")
YOUTUBE_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"}
LINK_TIMEOUT = 5
LINK_CACHE_SEC = 3600
LINK_FAIL_CACHE_SEC = 120
LINK_CACHE_MAX = 500
_link_cache: dict[str, tuple[float, dict | None]] = {}
_link_pending: dict[str, asyncio.Task] = {}


def public_url(url: str) -> bool:
    try:
        u = urllib.parse.urlsplit(url)
    except ValueError:
        return False
    if u.scheme not in ("http", "https") or not u.hostname or u.username or u.password:
        return False
    try:
        port = u.port or (443 if u.scheme == "https" else 80)
    except ValueError:
        return False
    if port not in (80, 443, 8080, 8443):
        return False
    try:
        infos = socket.getaddrinfo(u.hostname, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError):
        return False
    return bool(infos) and all(ipaddress.ip_address(i[4][0].split("%")[0]).is_global for i in infos)


class _SafeRedirect(urllib.request.HTTPRedirectHandler):
    max_redirections = 4

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not public_url(newurl):
            raise urllib.error.URLError("redirect to a private address")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


# Check and connect using the same DNS answer. Otherwise a short-TTL site could resolve to a public IP
# for the check and to 127.0.0.1 for the connection (DNS rebinding).
def _public_socket(host: str, port: int, timeout) -> socket.socket:
    infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    if not infos or not all(ipaddress.ip_address(i[4][0].split("%")[0]).is_global for i in infos):
        raise OSError("private address")
    err: OSError | None = None
    for fam, typ, proto, _, addr in infos:
        sock = socket.socket(fam, typ, proto)
        sock.settimeout(timeout if isinstance(timeout, (int, float)) else LINK_TIMEOUT)
        try:
            sock.connect(addr)
            return sock
        except OSError as e:
            err = e
            sock.close()
    raise err or OSError("no address")


class _PublicHTTP(http.client.HTTPConnection):
    def connect(self):
        self.sock = _public_socket(self.host, self.port, self.timeout)


class _PublicHTTPS(http.client.HTTPSConnection):
    def connect(self):
        sock = _public_socket(self.host, self.port, self.timeout)
        self.sock = self._context.wrap_socket(sock, server_hostname=self.host)


class _PublicHTTPHandler(urllib.request.HTTPHandler):
    def http_open(self, req):
        return self.do_open(_PublicHTTP, req)


class _PublicHTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(_PublicHTTPS, req, context=self._context)


# no system proxies: connect straight to the verified address
_link_opener = urllib.request.build_opener(
    urllib.request.ProxyHandler({}), _PublicHTTPHandler, _PublicHTTPSHandler, _SafeRedirect
)


class _MetaParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.meta: dict[str, str] = {}
        self.title = ""
        self.icon = ""
        self._in_title = False
        self.done = False

    def handle_starttag(self, tag, attrs):
        a = {k.lower(): (v or "") for k, v in attrs}
        if tag == "meta":
            key = (a.get("property") or a.get("name") or "").lower()
            if key and "content" in a and key not in self.meta:
                self.meta[key] = a["content"]
        elif tag == "title":
            self._in_title = True
        elif tag == "link" and not self.icon and "icon" in a.get("rel", "").lower().split():
            self.icon = a.get("href", "")
        elif tag == "body":
            self.done = True

    def handle_endtag(self, tag):
        if tag == "title":
            self._in_title = False
        elif tag == "head":
            self.done = True

    def handle_data(self, data):
        if self._in_title and len(self.title) < 300:
            self.title += data


def _clip(s: str, n: int) -> str:
    s = " ".join(html_lib.unescape(s or "").split())
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


YOUTUBE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,20}$")
# YouTube's own oEmbed first; noembed.com mirrors it for networks where youtube.com does not resolve
YOUTUBE_OEMBED = ("https://www.youtube.com/oembed?format=json&url=", "https://noembed.com/embed?url=")


def youtube_id(url: str) -> str | None:
    u = urllib.parse.urlsplit(url)
    host = (u.hostname or "").lower()
    parts = [p for p in u.path.split("/") if p]
    if host == "youtu.be":
        vid = parts[0] if parts else ""
    elif parts[:1] == ["watch"]:
        vid = (urllib.parse.parse_qs(u.query).get("v") or [""])[0]
    elif len(parts) >= 2 and parts[0] in ("shorts", "live", "embed"):
        vid = parts[1]
    else:
        return None
    return vid if YOUTUBE_ID_RE.match(vid) else None


def youtube_preview(url: str) -> dict | None:
    """oEmbed is small and stable, unlike the 1.5 MB watch page. The video URL itself is never fetched."""
    vid = youtube_id(url)
    if not vid:
        return None
    canonical = "https://www.youtube.com/watch?v=" + vid
    data = None
    for base in YOUTUBE_OEMBED:
        req = urllib.request.Request(
            base + urllib.parse.quote(canonical, safe=""),
            headers={"User-Agent": "Mozilla/5.0 (compatible; OreolBot/1.0; link preview)"},
        )
        try:
            with _link_opener.open(req, timeout=LINK_TIMEOUT) as r:
                data = json.loads(r.read(64 * 1024))
        except Exception:
            continue
        if isinstance(data, dict) and data.get("title"):
            break
        data = None
    if not data:
        return None
    title = _clip(str(data.get("title") or ""), 160)
    image = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
    return {
        "url": url,
        "title": title,
        "description": _clip(str(data.get("author_name") or ""), 300),
        "image": link_image_path(image) if image.startswith("https://") else None,
        "site": "YouTube",
    }


def gif_site(host: str) -> bool:
    return any(host == d or host.endswith("." + d) for d in GIF_SITES)


def _int(v) -> int | None:
    try:
        n = int(str(v).strip())
    except (TypeError, ValueError):
        return None
    return n if 0 < n <= 10000 else None


def fetch_link_preview(url: str) -> dict | None:
    host = (urllib.parse.urlsplit(url).hostname or "").lower()
    if host in YOUTUBE_HOSTS:
        return youtube_preview(url)
    if not public_url(url):
        return None
    # a direct GIF file from Tenor/Giphy (media.tenor.com/....gif) is shown as is
    if gif_site(host) and urllib.parse.urlsplit(url).path.lower().endswith(".gif"):
        site = "Tenor" if host.endswith("tenor.com") else "GIPHY"
        return {"url": url, "title": "", "description": "", "image": link_image_path(url), "site": site, "gif": True}
    req = urllib.request.Request(
        url,
        headers={
            # many sites (YouTube, social networks) only serve Open Graph tags to preview bots
            "User-Agent": "Mozilla/5.0 (compatible; OreolBot/1.0; link preview)",
            "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
            "Accept-Language": "ru,en;q=0.8",
        },
    )
    try:
        with _link_opener.open(req, timeout=LINK_TIMEOUT) as r:
            final = r.geturl()
            ctype = r.headers.get("Content-Type", "")
            if "html" not in ctype.lower():
                return None
            try:
                decoder = codecs.getincrementaldecoder(r.headers.get_content_charset() or "utf-8")(errors="replace")
            except LookupError:
                decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
            p = _MetaParser()
            got = 0
            # stop as soon as <head> is over instead of downloading the whole page
            while got < LINK_MAX_BYTES and not p.done:
                chunk = r.read1(min(16 * 1024, LINK_MAX_BYTES - got))
                if not chunk:
                    break
                got += len(chunk)
                try:
                    p.feed(decoder.decode(chunk))
                except Exception:
                    break
    except Exception:
        return None
    m = p.meta
    title = _clip(m.get("og:title") or m.get("twitter:title") or p.title, 160)
    if not title:
        return None
    desc = _clip(m.get("og:description") or m.get("twitter:description") or m.get("description"), 300)
    image = m.get("og:image") or m.get("og:image:url") or m.get("twitter:image") or ""
    image = urllib.parse.urljoin(final, image.strip()) if image else ""
    if not image.startswith(("https://", "http://")) or len(image) > 2048:
        image = ""
    host = urllib.parse.urlsplit(final).hostname or ""
    site = _clip(m.get("og:site_name") or (host[4:] if host.startswith("www.") else host), 60)
    data = {"url": url, "title": title, "description": desc, "image": link_image_path(image) if image else None, "site": site}
    # GIF services: show the whole animation at its own aspect ratio instead of a cropped thumbnail
    if image and gif_site(host.lower()) and (m.get("og:image:type") == "image/gif" or image.lower().endswith(".gif")):
        data.update(gif=True, w=_int(m.get("og:image:width")), h=_int(m.get("og:image:height")))
    return data


# The browser loads preview images through us, so the third-party site never sees its IP or viewing time.
# The URL is signed: the proxy serves only images it found itself, it is not an open proxy.
_LINK_IMG_KEY = secrets.token_bytes(32)
LINK_IMG_MAX = 10 * 1024 * 1024  # full-size Tenor/Giphy GIFs
LINK_IMG_TYPES = {"image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"}


def _link_img_sig(url: str) -> str:
    return hmac.new(_LINK_IMG_KEY, url.encode(), hashlib.sha256).hexdigest()[:32]


def link_image_path(url: str) -> str:
    return f"/api/link-image?u={urllib.parse.quote(url, safe='')}&s={_link_img_sig(url)}"


def fetch_link_image(url: str) -> tuple[bytes, str] | None:
    got = _fetch_image(url)
    host = (urllib.parse.urlsplit(url).hostname or "").lower()
    if not got and host.endswith("ytimg.com"):
        # some networks cannot reach YouTube's image hosts; wsrv.nl relays the same thumbnail
        got = _fetch_image("https://wsrv.nl/?url=" + urllib.parse.quote(url.split("://", 1)[-1], safe=""))
    return got


def _fetch_image(url: str) -> tuple[bytes, str] | None:
    if not public_url(url):
        return None
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; OreolBot/1.0; link preview)", "Accept": "image/*"})
    try:
        with _link_opener.open(req, timeout=LINK_TIMEOUT) as r:
            ctype = (r.headers.get_content_type() or "").lower()
            if ctype not in LINK_IMG_TYPES:
                return None
            data = r.read(LINK_IMG_MAX + 1)
    except Exception:
        return None
    if len(data) > LINK_IMG_MAX:
        return None
    return data, ctype


def link_preview_cached(url: str) -> dict | None:
    now = time.time()
    hit = _link_cache.get(url)
    # a failed fetch is retried sooner than a good preview expires
    if hit and now - hit[0] < (LINK_CACHE_SEC if hit[1] else LINK_FAIL_CACHE_SEC):
        return hit[1]
    data = fetch_link_preview(url)
    if len(_link_cache) >= LINK_CACHE_MAX:
        for k in sorted(_link_cache, key=lambda k: _link_cache[k][0])[: LINK_CACHE_MAX // 5]:
            _link_cache.pop(k, None)
    _link_cache[url] = (now, data)
    return data


@router.get("/api/link-preview")
async def link_preview(url: str, request: Request):
    if not current_user(request):
        return unauthorized()
    url = url.strip()[:2048]
    if url not in _link_pending:
        async def load():
            try:
                return await asyncio.to_thread(link_preview_cached, url)
            finally:
                _link_pending.pop(url, None)

        _link_pending[url] = asyncio.create_task(load())
    data = await asyncio.shield(_link_pending[url])
    if not data:
        return JSONResponse({"error": "Нет предпросмотра"}, status_code=404)
    return data


@router.get("/api/link-image")
async def link_image(u: str, s: str):
    if not hmac.compare_digest(s.encode(), _link_img_sig(u).encode()):
        return JSONResponse({"error": "Нет картинки"}, status_code=404)
    got = await asyncio.to_thread(fetch_link_image, u)
    if not got:
        return JSONResponse({"error": "Нет картинки"}, status_code=404)
    data, ctype = got
    return Response(
        data,
        media_type=ctype,
        headers={"Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'"},
    )
