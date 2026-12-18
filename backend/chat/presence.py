import asyncio

from fastapi import WebSocket

from backend.core.database import db

async def publish_welcome(ids):
    if not ids:
        return
    from backend.chat.messages import get_message
    for mid in ids:
        found = get_message(mid)
        if found:
            await hub.send(found[0]["room"], {"type": "message", "message": found[1]})
            await hub.nudge_unread(found[0]["room"], found[1])


class ChatHub:

    def __init__(self):
        self.rooms: dict[str, list[tuple[WebSocket, str]]] = {}
        self.direct_watchers: dict[int, set[WebSocket]] = {}
        self.visible: dict[WebSocket, str] = {}
        self.presence_lock = asyncio.Lock()

    def users(self, room: str) -> list[str]:
        seen: list[str] = []
        for _, name in self.rooms.get(room, []):
            if name not in seen:
                seen.append(name)
        return seen

    def present_users(self) -> list[str]:
        """Users with at least one visible persistent session."""
        return list(dict.fromkeys(self.visible.values()))

    async def join_presence(self, ws: WebSocket, user: str, hidden: bool):
        if not hidden:
            self.visible[ws] = user
        await self.broadcast_presence()

    async def set_hidden(self, ws: WebSocket, user: str, on: bool):
        was = user in self.present_users()
        if on:
            self.visible.pop(ws, None)
        else:
            self.visible[ws] = user
        now = user in self.present_users()
        if was and not now:
            conn = db()
            conn.execute("UPDATE users SET last_seen = CURRENT_TIMESTAMP WHERE username = ? AND status != 'offline'", (user,))
            conn.commit()
            conn.close()
        if was != now:
            await self.broadcast_presence()

    async def join(self, ws: WebSocket, room: str, user: str):
        self.rooms.setdefault(room, []).append((ws, user))
        try:
            await ws.send_json({"type": "presence", "statuses": self.statuses()})
        except Exception:
            pass

    async def leave(self, ws: WebSocket, room: str):
        socks = [(w, n) for w, n in self.rooms.get(room, []) if w is not ws]
        if socks:
            self.rooms[room] = socks
        else:
            self.rooms.pop(room, None)

    async def send(self, room: str, payload: dict, skip: WebSocket | None = None):
        for ws, _ in list(self.rooms.get(room, [])):
            if ws is skip:
                continue
            try:
                await ws.send_json(payload)
            except Exception:
                pass

    async def send_user(self, room: str, user: str, payload: dict):
        for ws, name in list(self.rooms.get(room, [])):
            if name == user:
                try:
                    await ws.send_json(payload)
                except Exception:
                    pass

    def statuses(self) -> dict[str, str]:
        """Visible status of each connected user. Invisible users are left out, everyone sees them offline, and so are
        phones with the app in the background."""
        names = self.present_users()
        if not names:
            return {}
        conn = db()
        marks = ",".join("?" * len(names))
        rows = conn.execute(f"SELECT username, status FROM users WHERE username IN ({marks})", names).fetchall()
        conn.close()
        return {r["username"]: r["status"] for r in rows if r["status"] != "offline"}

    async def broadcast_all(self, payload: dict):
        for room in list(self.rooms):
            await self.send(room, payload)

    async def send_direct(self, room: str, payload: dict, skip_user: int | None = None):
        conn = db()
        pair = conn.execute("SELECT first_id, second_id FROM direct_chats WHERE room = ?", (room,)).fetchone()
        conn.close()
        if pair:
            for uid in pair:
                if uid == skip_user:
                    continue
                for ws in tuple(self.direct_watchers.get(uid, ())):
                    try:
                        await ws.send_json({"room": room, **payload})
                    except Exception:
                        pass

    async def nudge_unread(self, room: str, message: dict | None = None):
        """Hands a new message to members of the room's server connected elsewhere: their badges, alerts and sound."""
        if room.startswith("dm-"):
            await self.send_direct(room, {"message": message})
            return
        conn = db()
        members = {
            r["username"]: r["id"]
            for r in conn.execute(
                "SELECT u.username, u.id FROM channels c JOIN server_members m ON m.server_id = c.server_id "
                "JOIN users u ON u.id = m.user_id WHERE c.room = ?",
                (room,),
            )
        }
        conn.close()
        for other, socks in list(self.rooms.items()):
            if other == room:
                continue
            for ws, name in list(socks):
                if name in members:
                    try:
                        await ws.send_json({"type": "unread", "room": room, "message": message})
                    except Exception:
                        pass
        if room.endswith('-welcome'):
            # A new member can have no server room socket yet, but their session socket is already open.
            for uid in members.values():
                for ws in tuple(self.direct_watchers.get(uid, ())):
                    try:
                        await ws.send_json({"type": "unread", "room": room, "message": message})
                    except Exception:
                        pass

    async def send_members(self, server_id: str, payload: dict):
        """Sends to every open socket of the server's members, whichever room it is in."""
        conn = db()
        names = {
            r["username"]
            for r in conn.execute(
                "SELECT u.username FROM server_members m JOIN users u ON u.id = m.user_id WHERE m.server_id = ?",
                (server_id,),
            )
        }
        conn.close()
        await self.send_users(names, payload)

    async def send_users(self, names: set[str], payload: dict):
        for socks in list(self.rooms.values()):
            for ws, name in list(socks):
                if name in names:
                    try:
                        await ws.send_json(payload)
                    except Exception:
                        pass

    async def broadcast_presence(self):
        async with self.presence_lock:
            payload = {"type": "presence", "statuses": self.statuses()}
            for watchers in list(self.direct_watchers.values()):
                for ws in tuple(watchers):
                    try:
                        await ws.send_json(payload)
                    except Exception:
                        pass
            await self.broadcast_all(payload)


hub = ChatHub()
