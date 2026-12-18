import asyncio
import io
import os
import re
import sqlite3
import threading
import urllib.parse
import uuid
from datetime import datetime
from datetime import timezone
from pathlib import Path

from PIL import Image
from PIL import ImageOps
from PIL import UnidentifiedImageError
from botocore.config import Config as BotoConfig
from botocore.exceptions import BotoCoreError
from botocore.exceptions import ClientError
from fastapi import APIRouter, Request
from fastapi.responses import FileResponse
from fastapi.responses import JSONResponse
from fastapi.responses import Response
from fastapi.responses import StreamingResponse
import boto3

from backend.accounts.auth import UPLOADS_DIR, current_user, unauthorized
from backend.core.config import DB_NAME
from backend.core.database import db, member_direct_chat

router = APIRouter()

# Attachments live in S3 (Timeweb Cloud) and are served through /api/media/<key>, so the bucket can stay private.
# Files are uploaded first (POST /api/attachments) and the message then references their ids.


S3_ENDPOINT = os.getenv("S3_ENDPOINT", "https://s3.twcstorage.ru")
S3_BUCKET = os.getenv("S3_BUCKET", "3e88f5e3-35cc-4a02-9d3c-95cfbb3707c0")
S3_REGION = os.getenv("S3_REGION", "ru-1")
S3_ACCESS_KEY = os.getenv("S3_ACCESS_KEY")
S3_SECRET_KEY = os.getenv("S3_SECRET_KEY")

MAX_PHOTO_BYTES = 10 * 1024 * 1024
MAX_VIDEO_BYTES = 50 * 1024 * 1024
MAX_PHOTO_SIDE = 8192
MAX_PHOTO_PIXELS = 40_000_000
MAX_PHOTO_RATIO = 16
MAX_GIF_SIDE = 2048
MAX_GIF_FRAME_PIXELS = 300_000_000
MIN_VIDEO_SIDE = 16
MAX_VIDEO_SIDE = 4096
MAX_VIDEO_RATIO = 4
MAX_PHOTOS = 10
STALE_UPLOAD_HOURS = 24  # uploaded but never sent: deleted after this
Image.MAX_IMAGE_PIXELS = MAX_PHOTO_PIXELS
# Format detected by Pillow -> (mime, ext). The Content-Type header is not trusted.
PHOTO_FORMATS = {"JPEG": ("image/jpeg", "jpg"), "PNG": ("image/png", "png"), "WEBP": ("image/webp", "webp"), "GIF": ("image/gif", "gif")}
MEDIA_KEY_RE = re.compile(r"^(?:photos/\d{4}/\d{2}/[0-9a-f]{32}\.(?:jpg|png|webp|gif|mp4|webm)|files/\d{4}/\d{2}/[0-9a-f]{32})$")
MAX_FILE_BYTES = MAX_VIDEO_BYTES
MAX_FILE_NAME = 180

_s3_client = None


def s3():
    global _s3_client
    if _s3_client is None:
        _s3_client = boto3.client(
            "s3",
            endpoint_url=S3_ENDPOINT,
            region_name=S3_REGION,
            aws_access_key_id=S3_ACCESS_KEY,
            aws_secret_access_key=S3_SECRET_KEY,
            config=BotoConfig(signature_version="s3v4", s3={"addressing_style": "path"}, retries={"max_attempts": 3}),
        )
    return _s3_client

def is_file_key(key: str) -> bool:
    return key.startswith("files/")


def clean_file_name(name: str) -> str:
    name = name.replace("\\", "/").rsplit("/", 1)[-1]
    name = "".join(ch for ch in name if ch.isprintable()).strip(" .")
    if len(name) > MAX_FILE_NAME:
        stem, dot, ext = name.rpartition(".")
        ext = ext[:16] if dot else ""
        name = (stem if dot else name)[: MAX_FILE_NAME - len(ext) - 1].rstrip() + ("." + ext if ext else "")
    return name or "file"


def media_url(key: str) -> str:
    return f"/api/media/{key}"


def attachments_of(conn, message_id: int) -> list[dict]:
    rows = conn.execute(
        "SELECT id, key, mime, width, height, name, size, color FROM attachments WHERE message_id = ? ORDER BY position, id",
        (message_id,),
    ).fetchall()
    return [att_json(a) for a in rows]


def att_json(a) -> dict:
    if is_file_key(a["key"]):
        return {"id": a["id"], "url": media_url(a["key"]), "w": 0, "h": 0, "file": True, "name": a["name"], "size": a["size"]}
    d = {"id": a["id"], "url": media_url(a["key"]), "w": a["width"], "h": a["height"]}
    if a["color"]:
        d["color"] = a["color"]
    if a["mime"].startswith("video/"):
        d["video"] = True
    elif has_thumb(a["key"], a["width"], a["height"]):
        d["thumb"] = f"/api/thumb/{a['key']}"
    return d


# Grid tiles: Chrome downscales a 4K photo to a tile with jagged edges, and the original is heavy to load.
THUMB_SIDE = 480
THUMB_MAX_SIDE = 2048
THUMB_RE = re.compile(r"^photos/\d{4}/\d{2}/[0-9a-f]{32}\.(?:jpg|png|webp)$")


def has_thumb(key: str, w: int, h: int) -> bool:
    return bool(THUMB_RE.match(key)) and min(w, h) > THUMB_SIDE * 1.25


def thumb_path(key: str) -> Path:
    return UPLOADS_DIR / "thumbs" / (key.replace("/", "_").rsplit(".", 1)[0] + ".webp")


def make_thumb(body: bytes) -> bytes:
    with Image.open(io.BytesIO(body)) as img:
        img.draft("RGB", (THUMB_SIDE * 2, THUMB_SIDE * 2))
        img = ImageOps.exif_transpose(img)
        w, h = img.size
        k = min(THUMB_SIDE / min(w, h), THUMB_MAX_SIDE / max(w, h), 1)
        img = img.convert("RGBA" if img.mode in ("RGBA", "LA", "P") else "RGB")
        img = img.resize((max(1, round(w * k)), max(1, round(h * k))), Image.LANCZOS, reducing_gap=3)
        out = io.BytesIO()
        img.save(out, "WEBP", quality=82, method=4)
        return out.getvalue()


_media_delete_lock = threading.Lock()


def flush_media_deletions(keys=None) -> int:
    """Delete queued objects, returning the number of requested keys still pending."""
    requested = set(keys) if keys is not None else None
    if requested is not None and not requested:
        return 0
    with _media_delete_lock:
        conn = db()
        try:
            with conn:
                # A queued object must never be deleted while another message references it.
                conn.execute("DELETE FROM media_deletions WHERE EXISTS (SELECT 1 FROM attachments a WHERE a.key = media_deletions.key)")
                pending = [row[0] for row in conn.execute("SELECT key FROM media_deletions") if requested is None or row[0] in requested]
        finally:
            conn.close()
        if not S3_ACCESS_KEY or not S3_SECRET_KEY:
            return len(pending)
        for i in range(0, len(pending), 1000):
            batch = pending[i : i + 1000]
            try:
                result = s3().delete_objects(
                    Bucket=S3_BUCKET, Delete={"Objects": [{"Key": key} for key in batch], "Quiet": True}
                )
            except (BotoCoreError, ClientError) as e:
                print(f"s3 delete: {e}")
                continue
            failed = {item["Key"] for item in result.get("Errors", []) if item.get("Code") != "NoSuchKey"}
            if failed:
                print(f"s3 delete: {len(failed)} objects pending retry")
            deleted = [key for key in batch if key not in failed]
            for key in deleted:
                try:
                    thumb_path(key).unlink(missing_ok=True)
                except OSError as e:
                    print(f"thumb delete: {e}")
            conn = db()
            try:
                with conn:
                    conn.executemany("DELETE FROM media_deletions WHERE key = ?", ((key,) for key in deleted))
            finally:
                conn.close()
        conn = db()
        try:
            return sum(1 for row in conn.execute("SELECT key FROM media_deletions") if requested is None or row[0] in requested)
        finally:
            conn.close()


def purge_s3_keys(keys) -> None:
    """Deletes bucket objects in the background so ordinary chat requests need not wait for S3."""
    keys = set(keys)
    if keys:
        threading.Thread(target=flush_media_deletions, args=(keys,), daemon=True).start()


async def retry_media_deletions():
    while True:
        try:
            await asyncio.to_thread(flush_media_deletions)
        except Exception as e:
            print(f"media cleanup: {e}")
        await asyncio.sleep(60)


def drop_attachments(conn, where: str, args: tuple) -> list[str]:
    """Delete attachment rows and queue keys nobody references anymore.
    A forwarded message shares the original's file. The caller commits both changes together.
    """
    keys = [r[0] for r in conn.execute(f"SELECT DISTINCT key FROM attachments WHERE {where}", args).fetchall()]
    conn.execute(f"DELETE FROM attachments WHERE {where}", args)
    if not keys:
        return []
    orphans = []
    for i in range(0, len(keys), 500):
        batch = keys[i : i + 500]
        marks = ",".join("?" * len(batch))
        still = {r[0] for r in conn.execute(f"SELECT DISTINCT key FROM attachments WHERE key IN ({marks})", batch)}
        orphans.extend(key for key in batch if key not in still)
    conn.executemany("INSERT OR IGNORE INTO media_deletions (key) VALUES (?)", ((key,) for key in orphans))
    return orphans


def photo_info(body: bytes):
    """(mime, ext, width, height) or an error message. Size as the browser displays it (EXIF rotation applied)."""
    try:
        with Image.open(io.BytesIO(body)) as img:
            fmt = PHOTO_FORMATS.get(img.format or "")
            if not fmt:
                return "Поддерживаются JPG, PNG, WEBP и GIF"
            w, h = img.size
            frames = getattr(img, "n_frames", 1) if img.format == "GIF" else 1
            try:
                if img.getexif().get(0x0112) in (5, 6, 7, 8):  # rotated by 90 degrees: sides swap
                    w, h = h, w
            except Exception:
                pass
    except Image.DecompressionBombError:
        return f"Слишком большое разрешение, максимум {MAX_PHOTO_PIXELS // 1_000_000} Мп"
    except (UnidentifiedImageError, OSError, ValueError):
        return "Файл не похож на изображение"
    if min(w, h) < 1:
        return "Пустое изображение"
    if max(w, h) > MAX_PHOTO_SIDE or w * h > MAX_PHOTO_PIXELS:
        return f"Слишком большое разрешение: до {MAX_PHOTO_SIDE} px по стороне и {MAX_PHOTO_PIXELS // 1_000_000} Мп"
    if max(w, h) > MAX_PHOTO_RATIO * min(w, h):
        return f"Слишком вытянутое изображение: стороны должны отличаться не больше чем в {MAX_PHOTO_RATIO} раз"
    if fmt[1] == "gif":
        if max(w, h) > MAX_GIF_SIDE:
            return f"GIF больше {MAX_GIF_SIDE} px по стороне"
        if w * h * frames > MAX_GIF_FRAME_PIXELS:
            return "В GIF слишком много кадров для такого размера"
    return (*fmt, w, h)


def photo_average_color(body: bytes) -> str | None:
    try:
        with Image.open(io.BytesIO(body)) as img:
            r, g, b, alpha = img.convert("RGBA").resize((1, 1), Image.Resampling.BOX).getpixel((0, 0))
            return f"#{r:02x}{g:02x}{b:02x}" if alpha else None
    except (OSError, ValueError):
        return None


def mp4_size(body: bytes) -> tuple[int, int] | None:

    def boxes(start: int, end: int):
        while start + 8 <= end:
            size = int.from_bytes(body[start : start + 4], "big")
            kind = body[start + 4 : start + 8]
            head = 8
            if size == 1:
                size = int.from_bytes(body[start + 8 : start + 16], "big")
                head = 16
            elif size == 0:
                size = end - start
            if size < head or start + size > end:
                return
            yield kind, start + head, start + size
            start += size

    for kind, a, b in boxes(0, len(body)):
        if kind != b"moov":
            continue
        for kind, ta, tb in boxes(a, b):
            if kind != b"trak":
                continue
            for kind, ha, hb in boxes(ta, tb):
                if kind != b"tkhd":
                    continue
                base = ha + (36 if body[ha] == 1 else 24)
                if hb - base < 60:
                    continue
                w = int.from_bytes(body[base + 52 : base + 56], "big") >> 16
                h = int.from_bytes(body[base + 56 : base + 60], "big") >> 16
                if w and h:
                    rotated = int.from_bytes(body[base + 16 : base + 20], "big") == 0
                    return (h, w) if rotated else (w, h)
    return None


def webm_size(body: bytes) -> tuple[int, int] | None:

    def vint(pos: int, keep_marker: bool):
        if pos >= len(body) or not body[pos]:
            return None, pos
        first = body[pos]
        n = 9 - first.bit_length()
        value = first if keep_marker else first & (0xFF >> n)
        for i in range(1, n):
            if pos + i >= len(body):
                return None, pos
            value = (value << 8) | body[pos + i]
        if not keep_marker and value == (1 << (7 * n)) - 1:
            value = -1
        return value, pos + n

    def walk(start: int, end: int):
        pos = start
        while pos < end:
            eid, p = vint(pos, True)
            if eid is None:
                return
            size, p = vint(p, False)
            if size is None:
                return
            stop = end if size < 0 else min(end, p + size)
            yield eid, p, stop
            pos = stop

    path = [0x18538067, 0x1654AE6B, 0xAE, 0xE0]

    def find(start: int, end: int, depth: int):
        for eid, a, b in walk(start, end):
            if eid == 0x1F43B675:
                return None
            if eid != path[depth]:
                continue
            if depth < len(path) - 1:
                got = find(a, b, depth + 1)
                if got:
                    return got
                continue
            dims = {vid: int.from_bytes(body[va:vb], "big") for vid, va, vb in walk(a, b) if vid in (0xB0, 0xBA)}
            if dims.get(0xB0) and dims.get(0xBA):
                return dims[0xB0], dims[0xBA]
        return None

    return find(0, len(body), 0)


def video_info(body: bytes, w: int, h: int):
    if body[:4] == bytes.fromhex("1a45dfa3"):
        mime, ext = "video/webm", "webm"
        size = webm_size(body)
    elif body[4:8] == b"ftyp":
        mime, ext = "video/mp4", "mp4"
        size = mp4_size(body)
    else:
        return None
    w, h = size or (w or 16, h or 9)
    if min(w, h) < MIN_VIDEO_SIDE:
        return "Слишком маленькое видео"
    if max(w, h) > MAX_VIDEO_SIDE:
        return f"Видео больше {MAX_VIDEO_SIDE} px по стороне"
    if max(w, h) > MAX_VIDEO_RATIO * min(w, h):
        return f"Слишком вытянутое видео: стороны должны отличаться не больше чем в {MAX_VIDEO_RATIO} раз"
    return mime, ext, w, h


def purge_stale_uploads():
    conn = sqlite3.connect(DB_NAME)
    keys = drop_attachments(
        conn, "message_id IS NULL AND created_at < datetime('now', ?)", (f"-{STALE_UPLOAD_HOURS} hours",)
    )
    conn.commit()
    conn.close()
    purge_s3_keys(keys)


@router.post("/api/attachments")
async def attachment_upload(request: Request):
    row = current_user(request)
    if not row:
        return unauthorized()
    if not S3_ACCESS_KEY or not S3_SECRET_KEY:
        return JSONResponse({"error": "Хранилище файлов не настроено на сервере"}, status_code=503)
    mb = lambda n: n // (1024 * 1024)  # noqa: E731
    too_big = JSONResponse({"error": f"Файл больше {mb(MAX_VIDEO_BYTES)} МБ"}, status_code=413)
    try:
        if int(request.headers.get("content-length") or 0) > MAX_VIDEO_BYTES:
            return too_big
    except ValueError:
        pass
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_VIDEO_BYTES:
            return too_big
    if not body:
        return JSONResponse({"error": "Пустой файл"}, status_code=400)
    body = bytes(body)

    def num(name):
        try:
            return int(request.query_params.get(name) or 0)
        except ValueError:
            return 0

    raw_name = request.query_params.get("name")
    if raw_name is not None:
        return await store_file(row, body, clean_file_name(raw_name))

    info = video_info(body, num("w"), num("h"))
    if isinstance(info, str):
        return JSONResponse({"error": info}, status_code=415)
    if not info:
        if len(body) > MAX_PHOTO_BYTES:
            return JSONResponse({"error": f"Фото больше {mb(MAX_PHOTO_BYTES)} МБ"}, status_code=413)
        info = await asyncio.to_thread(photo_info, body)
        if isinstance(info, str):
            return JSONResponse({"error": info.replace("Поддерживаются JPG, PNG, WEBP и GIF", "Поддерживаются JPG, PNG, WEBP, GIF, MP4, MOV и WEBM")}, status_code=415)
    mime, ext, w, h = info
    color = await asyncio.to_thread(photo_average_color, body) if mime.startswith("image/") else None
    now = datetime.now(timezone.utc)
    key = f"photos/{now:%Y}/{now:%m}/{uuid.uuid4().hex}.{ext}"
    try:
        await asyncio.to_thread(
            s3().put_object,
            Bucket=S3_BUCKET,
            Key=key,
            Body=body,
            ContentType=mime,
            CacheControl="public, max-age=31536000, immutable",
        )
    except (BotoCoreError, ClientError) as e:
        print(f"s3 upload: {e}")
        return JSONResponse({"error": "Не удалось сохранить фото, попробуйте ещё раз"}, status_code=502)
    conn = db()
    cur = conn.execute(
        "INSERT INTO attachments (user_id, key, mime, width, height, size, color) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (row["id"], key, mime, w, h, len(body), color),
    )
    conn.commit()
    conn.close()
    asyncio.create_task(asyncio.to_thread(purge_stale_uploads))
    return att_json({"id": cur.lastrowid, "key": key, "mime": mime, "width": w, "height": h, "color": color})


async def store_file(row, body: bytes, name: str):
    now = datetime.now(timezone.utc)
    key = f"files/{now:%Y}/{now:%m}/{uuid.uuid4().hex}"
    try:
        await asyncio.to_thread(
            s3().put_object,
            Bucket=S3_BUCKET,
            Key=key,
            Body=body,
            ContentType="application/octet-stream",
            CacheControl="private, max-age=31536000, immutable",
        )
    except (BotoCoreError, ClientError) as e:
        print(f"s3 upload: {e}")
        return JSONResponse({"error": "Не удалось сохранить файл, попробуйте ещё раз"}, status_code=502)
    conn = db()
    cur = conn.execute(
        "INSERT INTO attachments (user_id, key, mime, width, height, size, name) VALUES (?, ?, ?, 0, 0, ?, ?)",
        (row["id"], key, "application/octet-stream", len(body), name),
    )
    conn.commit()
    conn.close()
    asyncio.create_task(asyncio.to_thread(purge_stale_uploads))
    return att_json({"id": cur.lastrowid, "key": key, "mime": "application/octet-stream", "width": 0, "height": 0, "name": name, "size": len(body)})


def download_disposition(name: str) -> str:
    ascii_name = "".join(ch if 32 <= ord(ch) < 127 and ch not in '"\\;' else "_" for ch in name)
    return f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{urllib.parse.quote(name, safe='')}"


@router.delete("/api/attachments/{att_id}")
async def attachment_cancel(att_id: int, request: Request):
    row = current_user(request)
    if not row:
        return unauthorized()
    conn = db()
    keys = drop_attachments(conn, "id = ? AND user_id = ? AND message_id IS NULL", (att_id, row["id"]))
    conn.commit()
    conn.close()
    purge_s3_keys(keys)
    return {"ok": True}


RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


def media_access(conn, key: str, request: Request):
    rows = conn.execute(
        "SELECT a.mime, a.name, m.room FROM attachments a "
        "LEFT JOIN messages m ON m.id = a.message_id WHERE a.key = ?", (key,),
    ).fetchall()
    private_rooms = {row["room"] for row in rows if (row["room"] or "").startswith("dm-")}
    if private_rooms and not any(row["room"] and row["room"] not in private_rooms for row in rows):
        user = current_user(request)
        if not user or not any(member_direct_chat(conn, user["id"], room) for room in private_rooms):
            return None, True
    return (rows[0] if rows else None), bool(private_rooms)


@router.get("/api/media/{key:path}")
async def media(key: str, request: Request):
    # Only keys recorded in the DB: this route must not expose arbitrary bucket objects.
    if not MEDIA_KEY_RE.match(key):
        return JSONResponse({"error": "not found"}, status_code=404)
    conn = db()
    att, private = media_access(conn, key, request)
    conn.close()
    if not att or not S3_ACCESS_KEY:
        return JSONResponse({"error": "not found"}, status_code=404)
    cache_headers = {}
    etag = f'"{key}"'
    if not is_file_key(key):
        # A stable validator lets the browser reuse and combine ranges of the same video.
        cache_headers = {"ETag": etag, "Cache-Control": "public, max-age=31536000, immutable"}
        if private:
            cache_headers.update({"Cache-Control": "private, no-cache", "Vary": "Cookie, Authorization"})
        if etag in [tag.strip().removeprefix("W/") for tag in request.headers.get("if-none-match", "").split(",")]:
            return Response(status_code=304, headers=cache_headers)
    # Browsers (Safari especially) read video in Range chunks and will not play without it.
    rng = RANGE_RE.match(request.headers.get("range", "").strip())
    if rng and not (rng[1] or rng[2]):
        rng = None
    if rng and not is_file_key(key) and request.headers.get("if-range", etag) != etag:
        rng = None
    get = {"Bucket": S3_BUCKET, "Key": key}
    if rng:
        get["Range"] = f"bytes={rng[1]}-{rng[2]}"
    try:
        obj = await asyncio.to_thread(lambda: s3().get_object(**get))
    except ClientError as e:
        code = e.response.get("Error", {}).get("Code", "")
        if code in ("NoSuchKey", "404"):
            return JSONResponse({"error": "not found"}, status_code=404)
        if code == "InvalidRange":
            return Response(status_code=416)
        print(f"s3 get: {e}")
        return Response(status_code=502)
    except BotoCoreError as e:
        print(f"s3 get: {e}")
        return Response(status_code=502)
    headers = {"Cache-Control": "public, max-age=31536000, immutable", "Accept-Ranges": "bytes"}
    if is_file_key(key):
        # documents always download: an uploaded HTML or SVG must never render on our origin
        headers["Content-Disposition"] = download_disposition(att["name"] or "file")
        headers["Content-Security-Policy"] = "default-src 'none'; sandbox"
        headers["Cache-Control"] = "private, max-age=31536000, immutable"
    if private:
        headers["Cache-Control"] = "private, no-store"
    headers.update(cache_headers)
    if obj.get("ContentLength") is not None:
        headers["Content-Length"] = str(obj["ContentLength"])
    status = 200
    if rng and obj.get("ContentRange"):
        headers["Content-Range"] = obj["ContentRange"]
        status = 206
    # The body is read in chunks in a thread pool, large files are never held in memory whole.
    return StreamingResponse(obj["Body"].iter_chunks(64 * 1024), status_code=status, media_type=att["mime"], headers=headers)


@router.get("/api/thumb/{key:path}")
async def media_thumb(key: str, request: Request):
    if not THUMB_RE.match(key) or not S3_ACCESS_KEY:
        return JSONResponse({"error": "not found"}, status_code=404)
    path = thumb_path(key)
    conn = db()
    known, private = media_access(conn, key, request)
    conn.close()
    if not known:
        return JSONResponse({"error": "not found"}, status_code=404)
    headers = {"Cache-Control": "private, no-store" if private else "public, max-age=31536000, immutable"}
    if path.exists():
        return FileResponse(path, media_type="image/webp", headers=headers)
    try:
        obj = await asyncio.to_thread(lambda: s3().get_object(Bucket=S3_BUCKET, Key=key))
        body = await asyncio.to_thread(obj["Body"].read)
        data = await asyncio.to_thread(make_thumb, body)
    except ClientError as e:
        if e.response.get("Error", {}).get("Code", "") in ("NoSuchKey", "404"):
            return JSONResponse({"error": "not found"}, status_code=404)
        print(f"s3 get: {e}")
        return Response(status_code=502)
    except (BotoCoreError, OSError, ValueError) as e:
        print(f"thumb {key}: {e}")
        return Response(status_code=502)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".{uuid.uuid4().hex}.tmp")
    tmp.write_bytes(data)
    tmp.replace(path)
    return Response(data, media_type="image/webp", headers=headers)
