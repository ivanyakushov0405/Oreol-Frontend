import json
import re
from contextlib import closing

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from backend.media.attachments import drop_attachments, purge_s3_keys
from backend.accounts.auth import (
    EMAIL_RE,
    MAX_BIO_LEN,
    MAX_DISPLAY_LEN,
    MIN_PASSWORD_LEN,
    RESERVED_MSG,
    SESSION_COOKIE,
    STATUSES,
    check_password,
    clean_name,
    current_user,
    hash_password,
    me_user,
    new_session,
    public_user,
    reserved_name,
    session_token,
    set_session_cookie,
    unauthorized,
    upload_url,
    user_by_token,
)
from backend.chat.presence import publish_welcome
from backend.core.database import db, join_auto_servers
from backend.core.http import json_body
from backend.chat.messages import delete_room_data
from backend.chat.presence import hub
from backend.accounts.profile_images import delete_image, image_framing, remove_upload, save_image
from backend.core.text import MAX_NAME_LEN, clean_text, to_iso

router = APIRouter()

@router.post("/api/auth/register")
async def auth_register(request: Request):
    data = await request.json()
    email = str(data.get("email", "")).strip().lower()
    username = clean_name(str(data.get("username", "")))
    display = " ".join(str(data.get("displayName", "")).split())[:MAX_DISPLAY_LEN] or username
    password = str(data.get("password", ""))
    errors = {}
    if not EMAIL_RE.match(email):
        errors["email"] = "Введите корректный email"
    if not username:
        errors["username"] = "Латиница, цифры, пробел, точка, дефис и _; начинается с буквы, 2–32 символа"
    elif reserved_name(username):
        errors["username"] = RESERVED_MSG
    if len(password) < MIN_PASSWORD_LEN:
        errors["password"] = f"Минимум {MIN_PASSWORD_LEN} символов"
    if errors:
        return JSONResponse({"error": "Проверьте поля", "fields": errors}, status_code=400)

    conn = db()
    if conn.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
        errors["email"] = "Этот email уже зарегистрирован"
    if conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
        errors["username"] = "Это имя пользователя уже занято"
    if errors:
        conn.close()
        return JSONResponse({"error": "Проверьте поля", "fields": errors}, status_code=409)
    cur = conn.execute(
        "INSERT INTO users (email, username, display_name, password_hash) VALUES (?, ?, ?, ?)",
        (email, username, display, hash_password(password)),
    )
    user_id = cur.lastrowid
    welcomes = join_auto_servers(conn, user_id)
    conn.commit()
    row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    conn.close()
    for ids in welcomes:
        await publish_welcome(ids)
    return set_session_cookie(JSONResponse({"user": me_user(row)}), new_session(user_id), request)


@router.post("/api/auth/login")
async def auth_login(request: Request):
    data = await request.json()
    email = str(data.get("email", "")).strip().lower()
    password = str(data.get("password", ""))
    conn = db()
    row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    conn.close()
    if not row or not check_password(password, row["password_hash"]):
        return JSONResponse({"error": "Неверный email или пароль"}, status_code=401)
    return set_session_cookie(JSONResponse({"user": me_user(row)}), new_session(row["id"]), request)


@router.get("/api/auth/me")
async def auth_me(request: Request):
    token = session_token(request)
    row = user_by_token(token)
    if not row:
        resp = unauthorized()
        resp.delete_cookie(SESSION_COOKIE, path="/")
        return resp
    # refreshing the cookie keeps active users signed in and moves old localStorage tokens into the cookie
    return set_session_cookie(JSONResponse({"user": me_user(row)}), token, request)


@router.post("/api/auth/logout")
async def auth_logout(request: Request):
    token = session_token(request)
    if token:
        conn = db()
        conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
        conn.commit()
        conn.close()
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(SESSION_COOKIE, path="/")
    return resp


@router.get("/api/users")
async def users_list(request: Request):
    if not current_user(request):
        return unauthorized()
    conn = db()
    rows = conn.execute("SELECT * FROM users ORDER BY username").fetchall()
    conn.close()
    return {"users": [public_user(r) for r in rows]}


@router.patch("/api/profile")
async def profile_update(request: Request):
    row = current_user(request)
    if not row:
        return unauthorized()
    data = await request.json()
    fields, values = [], []
    if "displayName" in data:
        display = " ".join(str(data["displayName"]).split())[:MAX_DISPLAY_LEN]
        if not display:
            return JSONResponse({"error": "Отображаемое имя не может быть пустым"}, status_code=400)
        fields.append("display_name = ?")
        values.append(display)
    if "bio" in data:
        fields.append("bio = ?")
        values.append(clean_text(str(data["bio"])).strip()[:MAX_BIO_LEN])
    images = (
        ("avatar", "Некорректное кадрирование аватара", "Аватар изменился. Откройте редактор заново."),
        ("banner", "Некорректное кадрирование баннера", "Баннер изменился. Откройте редактор заново."),
    )
    framing_updates = []
    for image, invalid, stale in images:
        key = f"{image}Framing"
        if key not in data:
            continue
        framing = image_framing(data[key])
        if framing is None:
            return JSONResponse({"error": invalid}, status_code=400)
        framing_updates.append((image, stale))
        fields.append(f"{image}_framing = ?")
        values.append(json.dumps(framing))
    with closing(db()) as conn, conn:
        if framing_updates:
            conn.execute("BEGIN IMMEDIATE")
            current = conn.execute("SELECT avatar, banner FROM users WHERE id = ?", (row["id"],)).fetchone()
            for image, stale in framing_updates:
                source = upload_url(f"{image}s", current[image]) if current else None
                if source is None or data.get(f"{image}Source") != source:
                    return JSONResponse({"error": stale}, status_code=409)
        if fields:
            conn.execute(f"UPDATE users SET {', '.join(fields)} WHERE id = ?", (*values, row["id"]))
        fresh = conn.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()
    await hub.broadcast_all({"type": "profile", "user": public_user(fresh)})
    return {"user": me_user(fresh)}

@router.put("/api/profile/avatar")
async def profile_avatar(request: Request):
    return await save_image(request, "avatars")


@router.delete("/api/profile/avatar")
async def profile_avatar_delete(request: Request):
    return await delete_image(request, "avatars")


@router.put("/api/profile/banner")
async def profile_banner(request: Request):
    return await save_image(request, "banners")


@router.delete("/api/profile/banner")
async def profile_banner_delete(request: Request):
    return await delete_image(request, "banners")




def clean_phone(value: str) -> str | None:
    digits = re.sub(r"\D", "", value or "")
    if not digits:
        return ""
    return "+" + digits if 10 <= len(digits) <= 15 else None


@router.patch("/api/account")
async def account_update(request: Request):
    row = current_user(request)
    if not row:
        return unauthorized()
    data = await request.json()
    errors, updates = {}, {}
    if "displayName" in data:
        display = " ".join(str(data["displayName"]).split())[:MAX_DISPLAY_LEN]
        if display:
            updates["display_name"] = display
        else:
            errors["displayName"] = "Отображаемое имя не может быть пустым"
    if "username" in data:
        username = clean_name(str(data["username"]))
        if not username:
            errors["username"] = "Латиница, цифры, пробел, точка, дефис и _; начинается с буквы, 2–32 символа"
        elif username != row["username"]:
            if reserved_name(username):
                errors["username"] = RESERVED_MSG
            else:
                updates["username"] = username
    if "email" in data:
        email = str(data["email"]).strip().lower()
        if not EMAIL_RE.match(email):
            errors["email"] = "Введите корректный email"
        elif email != row["email"]:
            updates["email"] = email
    if "phone" in data:
        phone = clean_phone(str(data["phone"] or ""))
        if phone is None:
            errors["phone"] = "Номер из 10–15 цифр, например +7 999 123-45-67"
        else:
            updates["phone"] = phone or None
    if errors:
        return JSONResponse({"error": "Проверьте поля", "fields": errors}, status_code=400)

    conn = db()
    if "email" in updates and conn.execute("SELECT 1 FROM users WHERE email = ? AND id != ?", (updates["email"], row["id"])).fetchone():
        errors["email"] = "Этот email уже зарегистрирован"
    if "username" in updates and conn.execute(
        "SELECT 1 FROM users WHERE username = ? AND id != ?", (updates["username"], row["id"])
    ).fetchone():
        errors["username"] = "Это имя пользователя уже занято"
    if errors:
        conn.close()
        return JSONResponse({"error": "Проверьте поля", "fields": errors}, status_code=409)
    if updates:
        sets = ", ".join(f"{k} = ?" for k in updates)
        conn.execute(f"UPDATE users SET {sets} WHERE id = ?", (*updates.values(), row["id"]))
        if "username" in updates:
            conn.execute("UPDATE messages SET username = ? WHERE username = ?", (updates["username"], row["username"]))
            conn.execute("UPDATE OR IGNORE message_reactions SET username = ? WHERE username = ?", (updates["username"], row["username"]))
        conn.commit()
    fresh = conn.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()
    conn.close()
    if "username" in updates:
        await hub.broadcast_all({"type": "renamed", "from": row["username"], "user": public_user(fresh)})
    await hub.broadcast_all({"type": "profile", "user": public_user(fresh)})
    return {"user": me_user(fresh)}


@router.post("/api/account/password")
async def account_password(request: Request):
    row = current_user(request)
    if not row:
        return unauthorized()
    data = await request.json()
    current, new = str(data.get("current", "")), str(data.get("password", ""))
    if not check_password(current, row["password_hash"]):
        return JSONResponse({"error": "Неверный текущий пароль", "fields": {"current": "Неверный текущий пароль"}}, status_code=400)
    if len(new) < MIN_PASSWORD_LEN:
        return JSONResponse({"error": "Проверьте поля", "fields": {"password": f"Минимум {MIN_PASSWORD_LEN} символов"}}, status_code=400)
    conn = db()
    conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(new), row["id"]))
    # sign out every other session
    conn.execute("DELETE FROM sessions WHERE user_id = ? AND token != ?", (row["id"], session_token(request)))
    conn.commit()
    conn.close()
    return {"ok": True}


@router.delete("/api/account")
async def account_delete(request: Request):
    row = current_user(request)
    if not row:
        return unauthorized()
    data = await request.json()
    if not check_password(str(data.get("password", "")), row["password_hash"]):
        return JSONResponse({"error": "Неверный пароль", "fields": {"password": "Неверный пароль"}}, status_code=400)
    conn = db()
    conn.execute("DELETE FROM sessions WHERE user_id = ?", (row["id"],))
    conn.execute("DELETE FROM server_members WHERE user_id = ?", (row["id"],))
    conn.execute("DELETE FROM server_members_opt_out WHERE user_id = ?", (row["id"],))
    conn.execute("DELETE FROM server_bans WHERE user_id = ?", (row["id"],))
    conn.execute("DELETE FROM server_member_restrictions WHERE user_id = ?", (row["id"],))
    conn.execute(
        "DELETE FROM server_personal_invites WHERE user_id = ? OR server_id IN (SELECT id FROM servers WHERE owner_id = ?)",
        (row["id"], row["id"]),
    )
    conn.execute("UPDATE servers SET owner_id = NULL WHERE owner_id = ?", (row["id"],))
    orphans = drop_attachments(
        conn,
        "message_id IN (SELECT id FROM messages WHERE username = ?) OR (message_id IS NULL AND user_id = ?)",
        (row["username"], row["id"]),
    )
    conn.execute("DELETE FROM messages WHERE username = ?", (row["username"],))
    conn.execute("DELETE FROM message_reactions WHERE username = ?", (row["username"],))
    conn.execute("DELETE FROM chat_reads WHERE user_id = ?", (row["id"],))
    conn.execute("DELETE FROM message_hidden WHERE user_id = ?", (row["id"],))
    uid = row["id"]
    affected = set()
    for table, first, second in (
        ("user_friends", "user_id", "friend_id"),
        ("friend_requests", "sender_id", "recipient_id"),
        ("user_blocks", "user_id", "blocked_id"),
    ):
        for pair in conn.execute(
            f"DELETE FROM {table} WHERE ? IN ({first}, {second}) RETURNING {first}, {second}", (uid,),
        ):
            affected.add(pair[1] if pair[0] == uid else pair[0])
    direct_rooms = conn.execute(
        "DELETE FROM direct_chats WHERE ? IN (first_id, second_id) RETURNING room", (row["id"],),
    ).fetchall()
    for direct in direct_rooms:
        _, keys = delete_room_data(conn, direct["room"])
        orphans.extend(keys)
    conn.execute("DELETE FROM users WHERE id = ?", (row["id"],))
    conn.commit()
    conn.close()
    remove_upload("avatars", row["avatar"])
    remove_upload("banners", row["banner"])
    purge_s3_keys(orphans)
    await hub.send_direct_users({"type": "friends"}, *affected)
    await hub.broadcast_presence()
    return {"ok": True}


@router.get("/api/friends")
def friends_list(request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    with closing(db()) as conn:
        conn.execute("BEGIN")
        return {
            key: [public_user(row) for row in conn.execute(
                f"SELECT u.* FROM {table} JOIN users u ON u.id = {peer} "
                f"WHERE {owner} = ? ORDER BY u.display_name COLLATE NOCASE, u.username",
                (user["id"],),
            )]
            for key, table, owner, peer in (
                ("friends", "user_friends", "user_id", "friend_id"),
                ("incoming", "friend_requests", "recipient_id", "sender_id"),
                ("outgoing", "friend_requests", "sender_id", "recipient_id"),
                ("blocked", "user_blocks", "user_id", "blocked_id"),
            )
        }


@router.post("/api/friends")
async def send_friend_request(request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    username = (await json_body(request)).get("username")
    if not isinstance(username, str) or not username or len(username) > MAX_NAME_LEN:
        return JSONResponse({"error": "Пользователь не найден"}, status_code=404)
    uid = user["id"]
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        peer = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
        if not peer:
            return JSONResponse({"error": "Пользователь не найден"}, status_code=404)
        pid = peer["id"]
        if uid == pid:
            return JSONResponse({"error": "Нельзя добавить себя в друзья"}, status_code=400)
        if conn.execute(
            "SELECT 1 FROM user_blocks WHERE (user_id, blocked_id) IN ((?, ?), (?, ?))",
            (uid, pid, pid, uid),
        ).fetchone():
            return JSONResponse({"error": "Нельзя отправить запрос в друзья"}, status_code=403)
        if conn.execute("SELECT 1 FROM user_friends WHERE (user_id, friend_id) = (?, ?)", (uid, pid)).fetchone():
            return {"status": "friend"}
        if conn.execute("SELECT 1 FROM friend_requests WHERE (sender_id, recipient_id) = (?, ?)", (pid, uid)).fetchone():
            return {"status": "incoming"}
        sent = conn.execute("INSERT OR IGNORE INTO friend_requests VALUES (?, ?)", (uid, pid)).rowcount
    if sent:
        await hub.send_direct_users({"type": "friends"}, uid, pid)
    return {"status": "outgoing"}


@router.put("/api/friends/requests/{username}")
@router.delete("/api/friends/requests/{username}")
async def change_friend_request(username: str, request: Request, outgoing: bool = False):
    user = current_user(request)
    if not user:
        return unauthorized()
    uid = user["id"]
    accept = request.method == "PUT"
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        peer = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
        if not peer:
            return JSONResponse({"error": "Запрос в друзья не найден"}, status_code=404)
        pid = peer["id"]
        if accept:
            changed = conn.execute("DELETE FROM friend_requests WHERE (sender_id, recipient_id) = (?, ?)", (pid, uid)).rowcount
            if not changed:
                return JSONResponse({"error": "Запрос в друзья не найден"}, status_code=404)
            conn.executemany("INSERT OR IGNORE INTO user_friends VALUES (?, ?)", ((uid, pid), (pid, uid)))
        else:
            changed = conn.execute(
                "DELETE FROM friend_requests WHERE (sender_id, recipient_id) = (?, ?)",
                (uid, pid) if outgoing else (pid, uid),
            ).rowcount
    if changed:
        await hub.send_direct_users({"type": "friends"}, uid, pid)
    return {"ok": True}


@router.delete("/api/friends/{username}")
async def remove_friend(username: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    uid = user["id"]
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        peer = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
        if not peer:
            return {"removed": False}
        pid = peer["id"]
        removed = conn.execute(
            "DELETE FROM user_friends WHERE (user_id, friend_id) IN ((?, ?), (?, ?))", (uid, pid, pid, uid),
        ).rowcount
    if removed:
        await hub.send_direct_users({"type": "friends"}, uid, pid)
    return {"removed": bool(removed)}


@router.put("/api/status")
async def status_update(request: Request):
    row = current_user(request)
    if not row:
        return unauthorized()
    data = await request.json()
    status = str(data.get("status", ""))
    if status not in STATUSES:
        return JSONResponse({"error": "Неизвестный статус"}, status_code=400)
    conn = db()
    conn.execute(
        "UPDATE users SET last_seen = CASE WHEN status != 'offline' AND ? = 'offline' "
        "THEN CURRENT_TIMESTAMP ELSE last_seen END, status = ? WHERE id = ?",
        (status, status, row["id"]),
    )
    last_seen = conn.execute("SELECT last_seen FROM users WHERE id = ?", (row["id"],)).fetchone()["last_seen"]
    conn.commit()
    conn.close()
    await hub.broadcast_presence()
    return {"status": status, "lastSeen": to_iso(last_seen)}
