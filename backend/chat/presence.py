import asyncio

from fastapi import WebSocket

from backend.core.database import db

class ChatHub:

    # A user whose last socket closed stays online this long: switching channels reopens the socket at once.
    OFFLINE_GRACE = 8.0
    # A phone that put the app in the background: offline almost at once, a quick app switch does not flicker.
    HIDDEN_GRACE = 2.0

    def __init__(self):
        self.rooms: dict[str, list[tuple[WebSocket, str]]] = {}
        self.direct_watchers: dict[int, set[WebSocket]] = {}
        # Sockets of phones whose page is in the background: still connected, but the user is not there.
        self.hidden: set[WebSocket] = set()
        # Users who have no socket in front right now, with a token of that absence. Any return clears it, so a timer
        # from an earlier absence cannot catch the gap of a later channel switch (a socket closed, the next not joined yet).
        self.gone: dict[str, object] = {}

    def users(self, room: str) -> list[str]:
        seen: list[str] = []
        for _, name in self.rooms.get(room, []):
            if name not in seen:
                seen.append(name)
        return seen

    def present_users(self) -> list[str]:
        """Users with at least one socket whose page is in front."""
        seen: list[str] = []
        for socks in self.rooms.values():
            for ws, name in socks:
                if ws not in self.hidden and name not in seen:
                    seen.append(name)
        return seen

    async def set_hidden(self, ws: WebSocket, user: str, on: bool):
        was = user in self.present_users()
        if on:
            self.hidden.add(ws)
        else:
            self.hidden.discard(ws)
        now = user in self.present_users()
        if was and not now:
            self.mark_gone(user, self.HIDDEN_GRACE)
        elif now and not was:
            self.gone.pop(user, None)
            await self.broadcast_presence()

    async def join(self, ws: WebSocket, room: str, user: str):
        self.rooms.setdefault(room, []).append((ws, user))
        self.gone.pop(user, None)
        await self.broadcast_presence()

    async def leave(self, ws: WebSocket, room: str):
        user = next((n for w, n in self.rooms.get(room, []) if w is ws), None)
        self.rooms[room] = [(w, n) for w, n in self.rooms.get(room, []) if w is not ws]
        if not self.rooms[room]:
            del self.rooms[room]
        self.hidden.discard(ws)
        if user and user not in self.present_users():
            self.mark_gone(user, self.OFFLINE_GRACE)

    def mark_gone(self, user: str, delay: float):
        # Already away: the timer of that absence keeps running.
        if user in self.gone:
            return
        token = object()
        self.gone[user] = token
        asyncio.create_task(self.went_offline(user, delay, token))

    async def went_offline(self, user: str, delay: float, token: object):
        await asyncio.sleep(delay)
        # Offline only if away the whole time since: came back meanwhile (even briefly) cancels this timer.
        if self.gone.get(user) is not token or user in self.present_users():
            return
        del self.gone[user]
        conn = db()
        conn.execute("UPDATE users SET last_seen = CURRENT_TIMESTAMP WHERE username = ? AND status != 'offline'", (user,))
        conn.commit()
        conn.close()
        await self.broadcast_presence()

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
        names = {
            r["username"]
            for r in conn.execute(
                "SELECT u.username FROM channels c JOIN server_members m ON m.server_id = c.server_id "
                "JOIN users u ON u.id = m.user_id WHERE c.room = ?",
                (room,),
            )
        }
        conn.close()
        for other, socks in list(self.rooms.items()):
            if other == room:
                continue
            for ws, name in list(socks):
                if name in names:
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
        for socks in list(self.rooms.values()):
            for ws, name in list(socks):
                if name in names:
                    try:
                        await ws.send_json(payload)
                    except Exception:
                        pass

    async def broadcast_presence(self):
        await self.broadcast_all({"type": "presence", "statuses": self.statuses()})


hub = ChatHub()
