import io
import secrets
from pathlib import Path

from PIL import Image
from fastapi import Request
from fastapi.responses import JSONResponse

from backend.accounts.auth import IMAGE_TYPES, MAX_IMAGE, UPLOADS_DIR, current_user, me_user, public_user, unauthorized
from backend.core.database import db
from backend.chat.presence import hub

def remove_upload(kind: str, file: str | None):
    if file:
        try:
            (UPLOADS_DIR / kind / Path(file).name).unlink(missing_ok=True)
        except OSError:
            pass


# Avatars are cropped to a circle and banners to a wide strip, so extreme shapes would just be cut away
PROFILE_IMAGE = {
    "avatars": {"min": (64, 64), "max_side": 4096, "ratio": (0.5, 2.0)},
    "banners": {"min": (300, 75), "max_side": 4096, "ratio": (1.5, 6.0)},
}
MAX_PROFILE_GIF_FRAMES = 300


def image_framing(value):
    limits = {"x": (0, 100), "y": (0, 100), "zoom": (100, 200)}
    if not isinstance(value, dict) or any(
        type(value.get(key)) is not int or not low <= value[key] <= high
        for key, (low, high) in limits.items()
    ):
        return None
    return {key: value[key] for key in limits}


def profile_image_problem(kind: str, size: tuple[int, int], frames: int) -> str | None:
    rule = PROFILE_IMAGE[kind]
    w, h = size
    what = "Аватар" if kind == "avatars" else "Баннер"
    if w < rule["min"][0] or h < rule["min"][1]:
        return f"{what} слишком маленький: нужно минимум {rule['min'][0]}×{rule['min'][1]} px"
    if max(w, h) > rule["max_side"]:
        return f"{what} больше {rule['max_side']} px по стороне"
    lo, hi = rule["ratio"]
    if not lo <= w / h <= hi:
        shape = "почти квадратная картинка, стороны до 1:2" if kind == "avatars" else "широкая картинка, от 3:2 до 6:1"
        return f"Для {'аватара' if kind == 'avatars' else 'баннера'} нужна {shape}"
    if frames > MAX_PROFILE_GIF_FRAMES:
        return f"В GIF больше {MAX_PROFILE_GIF_FRAMES} кадров"
    return None


def validate_profile_image(body: bytes, kind: str):
    if not body:
        return None, JSONResponse({"error": "Пустой файл"}, status_code=400)
    if len(body) > MAX_IMAGE[kind]:
        mb = MAX_IMAGE[kind] // (1024 * 1024)
        return None, JSONResponse({"error": f"Файл больше {mb} МБ"}, status_code=413)
    # format from the content, not the header, so HTML or scripts cannot pass as an image
    try:
        with Image.open(io.BytesIO(body)) as im:
            fmt, size = im.format, im.size
            frames = getattr(im, "n_frames", 1)
            im.verify()
    except Exception:
        return None, JSONResponse({"error": "Файл повреждён или это не картинка"}, status_code=415)
    ext = {"PNG": "png", "JPEG": "jpg", "WEBP": "webp", "GIF": "gif"}.get(fmt or "")
    if not ext:
        return None, JSONResponse({"error": "Поддерживаются PNG, JPG, WEBP и GIF"}, status_code=415)
    problem = profile_image_problem(kind, size, frames)
    if problem:
        return None, JSONResponse({"error": problem}, status_code=415)
    return ext, None


async def save_image(request: Request, kind: str):
    row = current_user(request)
    if not row:
        return unauthorized()
    ctype = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if ctype not in IMAGE_TYPES:
        return JSONResponse({"error": "Поддерживаются PNG, JPG, WEBP и GIF"}, status_code=415)
    body = await request.body()
    ext, error = validate_profile_image(body, kind)
    if error is not None:
        return error
    column = "avatar" if kind == "avatars" else "banner"
    name = f"{row['id']}-{secrets.token_hex(6)}.{ext}"
    (UPLOADS_DIR / kind / name).write_bytes(body)
    conn = db()
    conn.execute(f"UPDATE users SET {column} = ?, {column}_framing = NULL WHERE id = ?", (name, row["id"]))
    conn.commit()
    fresh = conn.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()
    conn.close()
    remove_upload(kind, row[column])
    await hub.broadcast_all({"type": "profile", "user": public_user(fresh)})
    return {"user": me_user(fresh)}


async def delete_image(request: Request, kind: str):
    row = current_user(request)
    if not row:
        return unauthorized()
    column = "avatar" if kind == "avatars" else "banner"
    conn = db()
    conn.execute(f"UPDATE users SET {column} = NULL, {column}_framing = NULL WHERE id = ?", (row["id"],))
    conn.commit()
    fresh = conn.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()
    conn.close()
    remove_upload(kind, row[column])
    await hub.broadcast_all({"type": "profile", "user": public_user(fresh)})
    return {"user": me_user(fresh)}
