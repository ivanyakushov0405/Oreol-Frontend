import json
import re
import sqlite3

from backend.core.config import DB_NAME

def init_db():
    conn = sqlite3.connect(DB_NAME)
    c = conn.cursor()
    c.execute('''
        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            room TEXT NOT NULL,
            username TEXT NOT NULL,
            content TEXT NOT NULL,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    ''')
    c.execute("CREATE INDEX IF NOT EXISTS messages_room_id ON messages (room, id)")
    conn.commit()
    conn.close()

def init_chat_features():
    conn = sqlite3.connect(DB_NAME)
    cols = {r[1] for r in conn.execute("PRAGMA table_info(messages)").fetchall()}
    for name, decl in (
        ("reply_to", "INTEGER"),
        ("edited_at", "DATETIME"),
        ("pinned", "INTEGER NOT NULL DEFAULT 0"),
        ("fwd_user", "TEXT"),
        ("fwd_ts", "DATETIME"),
        ("sys", "TEXT"),  # service row in the list: 'pin' / 'unpin', reply_to points at the message
        ("welcome_data", "TEXT"),
    ):
        if name not in cols:
            conn.execute(f"ALTER TABLE messages ADD COLUMN {name} {decl}")
    # How far each user has read a room, for read receipts.
    conn.execute(
        """CREATE TABLE IF NOT EXISTS chat_reads (
            user_id INTEGER NOT NULL,
            room TEXT NOT NULL,
            last_id INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (user_id, room)
        )"""
    )
    # When the mark moved, which tells who read a given message and when.
    conn.execute(
        """CREATE TABLE IF NOT EXISTS chat_read_log (
            user_id INTEGER NOT NULL,
            room TEXT NOT NULL,
            last_id INTEGER NOT NULL,
            at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
        )"""
    )
    conn.execute("CREATE INDEX IF NOT EXISTS chat_read_log_room ON chat_read_log (room, last_id)")
    conn.execute(
        """CREATE TABLE IF NOT EXISTS message_hidden (
            user_id INTEGER NOT NULL,
            message_id INTEGER NOT NULL,
            PRIMARY KEY (user_id, message_id)
        )"""
    )
    conn.execute(
        """CREATE TABLE IF NOT EXISTS message_reactions (
            message_id INTEGER NOT NULL,
            username TEXT NOT NULL,
            emoji TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (message_id, username, emoji)
        )"""
    )
    conn.commit()
    conn.close()

def init_attachments_db():
    conn = sqlite3.connect(DB_NAME)
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            message_id INTEGER,
            user_id INTEGER NOT NULL,
            key TEXT NOT NULL,
            mime TEXT NOT NULL,
            width INTEGER NOT NULL,
            height INTEGER NOT NULL,
            size INTEGER NOT NULL,
            position INTEGER NOT NULL DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS attachments_message ON attachments(message_id);
        CREATE INDEX IF NOT EXISTS attachments_key ON attachments(key);
        CREATE TABLE IF NOT EXISTS media_deletions (
            key TEXT PRIMARY KEY
        );
        """
    )
    # original file name, only for documents (photos and videos have none)
    columns = {r[1] for r in conn.execute("PRAGMA table_info(attachments)")}
    if "name" not in columns:
        conn.execute("ALTER TABLE attachments ADD COLUMN name TEXT")
    if "color" not in columns:
        conn.execute("ALTER TABLE attachments ADD COLUMN color TEXT")
    conn.commit()
    conn.close()

def db():
    conn = sqlite3.connect(DB_NAME)
    conn.row_factory = sqlite3.Row
    return conn


def init_auth_db():
    conn = db()
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT NOT NULL UNIQUE COLLATE NOCASE,
            username TEXT NOT NULL UNIQUE COLLATE NOCASE,
            display_name TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            bio TEXT NOT NULL DEFAULT '',
            avatar TEXT,
            banner TEXT,
            avatar_framing TEXT,
            banner_framing TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS direct_chats (
            room TEXT PRIMARY KEY,
            first_id INTEGER NOT NULL REFERENCES users(id),
            second_id INTEGER NOT NULL REFERENCES users(id),
            UNIQUE (first_id, second_id),
            CHECK (first_id < second_id)
        );
        CREATE INDEX IF NOT EXISTS direct_chats_second ON direct_chats(second_id);
        CREATE TABLE IF NOT EXISTS direct_list_settings (
            room TEXT NOT NULL REFERENCES direct_chats(room) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            pinned INTEGER NOT NULL DEFAULT 0,
            hidden_through INTEGER,
            PRIMARY KEY (room, user_id)
        );
        CREATE TABLE IF NOT EXISTS user_friends (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            friend_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY (user_id, friend_id),
            CHECK (user_id != friend_id)
        );
        CREATE TABLE IF NOT EXISTS user_blocks (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY (user_id, blocked_id),
            CHECK (user_id != blocked_id)
        );
        """
    )
    # sessions expire by last use
    cols = {r[1] for r in conn.execute("PRAGMA table_info(sessions)")}
    if "last_used" not in cols:
        conn.execute("ALTER TABLE sessions ADD COLUMN last_used DATETIME")
    conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    user_cols = {r["name"] for r in conn.execute("PRAGMA table_info(users)")}
    for column in ("avatar_framing", "banner_framing"):
        if column not in user_cols:
            conn.execute(f"ALTER TABLE users ADD COLUMN {column} TEXT")
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'friend_requests'").fetchone():
        conn.execute(
            "CREATE TABLE friend_requests ("
            "sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, "
            "recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, "
            "PRIMARY KEY (sender_id, recipient_id), CHECK (sender_id != recipient_id))"
        )
        conn.execute("CREATE INDEX friend_requests_recipient ON friend_requests(recipient_id)")
        conn.execute(
            "INSERT INTO friend_requests SELECT f.user_id, f.friend_id FROM user_friends f "
            "WHERE NOT EXISTS (SELECT 1 FROM user_friends r WHERE (r.user_id, r.friend_id) = (f.friend_id, f.user_id)) "
            "AND NOT EXISTS (SELECT 1 FROM user_blocks b "
            "WHERE (b.user_id, b.blocked_id) IN ((f.user_id, f.friend_id), (f.friend_id, f.user_id)))"
        )
        conn.execute(
            "DELETE FROM user_friends AS f WHERE (f.user_id, f.friend_id) IN (SELECT sender_id, recipient_id FROM friend_requests) "
            "OR EXISTS (SELECT 1 FROM user_blocks b "
            "WHERE (b.user_id, b.blocked_id) IN ((f.user_id, f.friend_id), (f.friend_id, f.user_id)))"
        )
    conn.commit()
    conn.close()

SERVER_GRADIENTS = [
    "linear-gradient(135deg,#ff6fd8,#7a5cff)",
    "linear-gradient(135deg,#ffb36b,#ff5c7a)",
    "linear-gradient(135deg,#3ddc97,#00a8cc)",
    "linear-gradient(135deg,#62b8ff,#6554ae)",
    "linear-gradient(135deg,#ffd269,#de6950)",
    "linear-gradient(135deg,#9ac968,#218c7d)",
]
LEGACY_SERVER_GRADIENT = "linear-gradient(145deg, #337eb6, #6554ae)"


def init_servers_db():
    conn = db()
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS servers (
            id TEXT PRIMARY KEY,
            short TEXT NOT NULL,
            name TEXT NOT NULL,
            about TEXT NOT NULL DEFAULT '',
            gradient TEXT NOT NULL,
            voice_room TEXT NOT NULL UNIQUE,
            auto_join INTEGER NOT NULL DEFAULT 0,
            position INTEGER NOT NULL DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS channels (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            slug TEXT NOT NULL,
            name TEXT NOT NULL,
            kind TEXT NOT NULL CHECK (kind IN ('text', 'voice')),
            room TEXT NOT NULL UNIQUE,
            position INTEGER NOT NULL DEFAULT 0,
            UNIQUE (server_id, slug)
        );
        CREATE TABLE IF NOT EXISTS categories (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            name TEXT NOT NULL DEFAULT '',
            base TEXT,
            position INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS server_members (
            server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (server_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS server_roles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            color TEXT NOT NULL,
            position INTEGER NOT NULL DEFAULT 0,
            UNIQUE (server_id, id)
        );
        CREATE TABLE IF NOT EXISTS server_role_members (
            server_id TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            role_id INTEGER NOT NULL,
            PRIMARY KEY (server_id, user_id, role_id),
            FOREIGN KEY (server_id, user_id) REFERENCES server_members(server_id, user_id) ON DELETE CASCADE,
            FOREIGN KEY (server_id, role_id) REFERENCES server_roles(server_id, id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS server_role_members_by_role ON server_role_members(server_id, role_id);
        CREATE TRIGGER IF NOT EXISTS delete_server_member_roles AFTER DELETE ON server_members BEGIN
            DELETE FROM server_role_members WHERE server_id = OLD.server_id AND user_id = OLD.user_id;
        END;
        CREATE TRIGGER IF NOT EXISTS delete_server_role_members AFTER DELETE ON server_roles BEGIN
            DELETE FROM server_role_members WHERE server_id = OLD.server_id AND role_id = OLD.id;
        END;
        CREATE TRIGGER IF NOT EXISTS delete_server_roles AFTER DELETE ON servers BEGIN
            DELETE FROM server_role_members WHERE server_id = OLD.id;
            DELETE FROM server_roles WHERE server_id = OLD.id;
        END;
        CREATE TABLE IF NOT EXISTS server_members_opt_out (
            server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY (server_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS server_bans (
            server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY (server_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS server_member_restrictions (
            server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            timeout_until INTEGER,
            voice_muted INTEGER NOT NULL DEFAULT 0,
            voice_deafened INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (server_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS server_personal_invites (
            server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at DATETIME NOT NULL,
            PRIMARY KEY (server_id, user_id)
        );
        DROP TABLE IF EXISTS server_invites;
        DROP TABLE IF EXISTS deleted_server_invites;
        CREATE TABLE IF NOT EXISTS deleted_servers (
            server_id TEXT PRIMARY KEY
        );
        """
    )
    if "position" not in {r["name"] for r in conn.execute("PRAGMA table_info(server_roles)")}:
        conn.execute("ALTER TABLE server_roles ADD COLUMN position INTEGER NOT NULL DEFAULT 0")
    server_cols = {r["name"] for r in conn.execute("PRAGMA table_info(servers)")}
    if "welcome_template" not in server_cols:
        conn.execute("ALTER TABLE servers ADD COLUMN welcome_template TEXT NOT NULL DEFAULT ''")
    if "private" not in server_cols:
        conn.execute("ALTER TABLE servers ADD COLUMN private INTEGER NOT NULL DEFAULT 1")
    if "avatar" not in server_cols:
        conn.execute("ALTER TABLE servers ADD COLUMN avatar TEXT")
    if "banner_gradient" not in server_cols:
        conn.execute("ALTER TABLE servers ADD COLUMN banner_gradient TEXT")
    if "banner" not in server_cols:
        conn.execute("ALTER TABLE servers ADD COLUMN banner TEXT")
    for column in ("avatar_framing", "banner_framing"):
        if column not in server_cols:
            conn.execute(f"ALTER TABLE servers ADD COLUMN {column} TEXT")
    if "owner_id" not in server_cols:
        conn.execute("ALTER TABLE servers ADD COLUMN owner_id INTEGER REFERENCES users(id)")
        # A legacy creator joined in the same transaction. Ambiguous timestamps cannot establish ownership.
        conn.execute(
            "UPDATE servers SET owner_id = (SELECT MIN(user_id) FROM server_members "
            "WHERE server_id = servers.id AND joined_at = servers.created_at HAVING COUNT(*) = 1) "
            "WHERE auto_join = 0 AND gradient = ?", (LEGACY_SERVER_GRADIENT,),
        )
    for sid, position in conn.execute(
        "SELECT id, position FROM servers WHERE auto_join = 0 AND gradient = ?", (LEGACY_SERVER_GRADIENT,)
    ).fetchall():
        conn.execute("UPDATE servers SET gradient = ? WHERE id = ?", (SERVER_GRADIENTS[position % len(SERVER_GRADIENTS)], sid))
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(users)")}
    if "status" not in cols:
        conn.execute("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'online'")
    if "phone" not in cols:
        conn.execute("ALTER TABLE users ADD COLUMN phone TEXT")
    if "last_seen" not in cols:
        conn.execute("ALTER TABLE users ADD COLUMN last_seen DATETIME")
    ch_cols = {r["name"] for r in conn.execute("PRAGMA table_info(channels)")}
    if "created_by" not in ch_cols:
        conn.execute("ALTER TABLE channels ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL")
    if "category_id" not in ch_cols:
        conn.execute("ALTER TABLE channels ADD COLUMN category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL")
    if "root_position" not in ch_cols:
        conn.execute("ALTER TABLE channels ADD COLUMN root_position INTEGER")
    if "base" not in ch_cols:
        # The server's main text or voice channel: always there, can be renamed and moved but not deleted.
        conn.execute("ALTER TABLE channels ADD COLUMN base INTEGER NOT NULL DEFAULT 0")
    if "lk_room" not in ch_cols:
        # Preserve the existing LiveKit room when migrating a server's original voice channel.
        conn.execute("ALTER TABLE channels ADD COLUMN lk_room TEXT")
    conn.execute(
        "UPDATE channels SET lk_room = (SELECT s.voice_room FROM servers s WHERE s.id = channels.server_id) "
        "WHERE kind = 'voice' AND lk_room IS NULL AND id = (SELECT MIN(c.id) FROM channels c "
        "WHERE c.server_id = channels.server_id AND c.kind = 'voice')"
    )
    conn.execute("UPDATE channels SET lk_room = room WHERE kind = 'voice' AND lk_room IS NULL")
    # Existing users join every auto_join server (dated by their registration).
    if "nickname" not in {r["name"] for r in conn.execute("PRAGMA table_info(server_members)")}:
        conn.execute("ALTER TABLE server_members ADD COLUMN nickname TEXT NOT NULL DEFAULT ''")
    if conn.execute("PRAGMA user_version").fetchone()[0] == 0:
        repair_legacy_welcome_channels(conn)
        conn.execute("PRAGMA user_version = 1")
    if conn.execute("PRAGMA user_version").fetchone()[0] < 2:
        conn.execute("UPDATE servers SET welcome_template = '' WHERE welcome_template = ?", ("Добро пожаловать на {server}, {username}! Теперь нас {count}.",))
        restore_legacy_welcome_data(conn)
        conn.execute("PRAGMA user_version = 2")
    pending = conn.execute(
        "SELECT s.id, u.id FROM servers s, users u WHERE s.auto_join = 1 "
        "AND NOT EXISTS (SELECT 1 FROM server_members_opt_out o WHERE o.server_id = s.id AND o.user_id = u.id) "
        "AND NOT EXISTS (SELECT 1 FROM server_members m WHERE m.server_id = s.id AND m.user_id = u.id) "
        "ORDER BY u.id"
    ).fetchall()
    for server_id, user_id in pending:
        add_server_member(conn, server_id, user_id)
    conn.commit()
    conn.close()

def join_auto_servers(conn, user_id: int):
    return [add_server_member(conn, sid, user_id) for (sid,) in
            conn.execute("SELECT id FROM servers WHERE auto_join = 1").fetchall()]


def welcome_room(server_id: str) -> str:
    return f"{server_id}-welcome"


def repair_legacy_welcome_channels(conn):
    # Older clients could create the welcome channel as text while join events were stored separately.
    for (server_id,) in conn.execute("SELECT id FROM servers").fetchall():
        target = welcome_room(server_id)
        if conn.execute("SELECT 1 FROM channels WHERE room = ?", (target,)).fetchone():
            continue
        if not conn.execute("SELECT 1 FROM messages WHERE room = ? AND sys = 'member-joined'", (target,)).fetchone():
            continue
        candidates = conn.execute(
            "SELECT id, room FROM channels WHERE server_id = ? AND kind = 'text' AND base = 0 "
            "AND slug = name AND name IN ('приветствия', 'добро-пожаловать', 'welcome')",
            (server_id,),
        ).fetchall()
        if len(candidates) != 1:
            continue
        channel = candidates[0]
        old_room = channel["room"]
        conn.execute("UPDATE messages SET room = ? WHERE room = ?", (target, old_room))
        conn.execute("UPDATE chat_read_log SET room = ? WHERE room = ?", (target, old_room))
        conn.execute(
            "INSERT INTO chat_reads (user_id, room, last_id) SELECT user_id, ?, last_id FROM chat_reads WHERE room = ? "
            "ON CONFLICT(user_id, room) DO UPDATE SET last_id = MAX(chat_reads.last_id, excluded.last_id)",
            (target, old_room),
        )
        conn.execute("DELETE FROM chat_reads WHERE room = ?", (old_room,))
        conn.execute("UPDATE channels SET room = ?, name = '' WHERE id = ?", (target, channel["id"]))


def restore_legacy_welcome_data(conn):
    rows = conn.execute(
        "SELECT j.id AS join_id, j.username, w.id AS welcome_id, w.content FROM messages j "
        "JOIN messages w ON w.id = j.id + 1 AND w.room = j.room AND w.sys = 'server-welcome' "
        "WHERE j.sys = 'member-joined' AND j.welcome_data IS NULL AND w.welcome_data IS NULL"
    ).fetchall()
    for row in rows:
        handle = "@" + ".".join(row["username"].split())
        match = re.fullmatch(r"Добро пожаловать на (.+), " + re.escape(handle) + r"! Теперь нас (\d+)\.", row["content"])
        if not match:
            continue
        server, count = match.groups()
        parts = [
            {"type": "text", "text": "Добро пожаловать на "}, {"type": "bold", "text": server},
            {"type": "text", "text": ", "}, {"type": "mention", "text": handle, "user": row["username"]},
            {"type": "text", "text": "! Теперь нас "}, {"type": "bold", "text": count}, {"type": "text", "text": "."},
        ]
        conn.execute("UPDATE messages SET welcome_data = ? WHERE id = ?", (json.dumps({"count": int(count)}), row["join_id"]))
        conn.execute("UPDATE messages SET welcome_data = ? WHERE id = ?", (json.dumps({"parts": parts}, ensure_ascii=False), row["welcome_id"]))


def add_server_member(conn, server_id: str, user_id: int):
    if server_banned(conn, server_id, user_id):
        return None
    added = conn.execute(
        "INSERT OR IGNORE INTO server_members (server_id, user_id) VALUES (?, ?)", (server_id, user_id)
    ).rowcount
    conn.execute("DELETE FROM server_members_opt_out WHERE server_id = ? AND user_id = ?", (server_id, user_id))
    if not added:
        return None
    room = welcome_room(server_id)
    user = conn.execute("SELECT username, display_name FROM users WHERE id = ?", (user_id,)).fetchone()
    server = conn.execute("SELECT name, welcome_template FROM servers WHERE id = ?", (server_id,)).fetchone()
    count = conn.execute("SELECT COUNT(*) FROM server_members WHERE server_id = ?", (server_id,)).fetchone()[0]
    values = {"username": "@" + ".".join(user["username"].split()), "server": server["name"], "count": str(count)}
    insert = "INSERT INTO messages (room, username, content, sys, welcome_data) VALUES (?, ?, ?, ?, ?)"
    joined = conn.execute(insert, (room, user["username"], user["display_name"], "member-joined", json.dumps({"count": count}))).lastrowid
    template = server["welcome_template"].strip()
    if not template:
        return (joined,)
    parts = []
    for i, part in enumerate(re.split(r"{(username|server|count)}", template)):
        if not part:
            continue
        if i % 2:
            item = {"type": "mention" if part == "username" else "bold", "text": values[part]}
            if part == "username":
                item["user"] = user["username"]
            parts.append(item)
        else:
            parts.append({"type": "text", "text": part})
    greeting = "".join(part["text"] for part in parts)
    welcomed = conn.execute(insert, (room, "", greeting, "server-welcome", json.dumps({"parts": parts}, ensure_ascii=False))).lastrowid
    return joined, welcomed


def remove_server_member(conn, server, user_id: int) -> bool:
    server_id = server["id"]
    if server["auto_join"]:
        conn.execute(
            "INSERT OR IGNORE INTO server_members_opt_out (server_id, user_id) VALUES (?, ?)", (server_id, user_id)
        )
    return bool(conn.execute(
        "DELETE FROM server_members WHERE server_id = ? AND user_id = ?", (server_id, user_id)
    ).rowcount)


def server_banned(conn, server_id: str, user_id: int) -> bool:
    return conn.execute(
        "SELECT 1 FROM server_bans WHERE server_id = ? AND user_id = ?", (server_id, user_id)
    ).fetchone() is not None


CHAT_TIMEOUT_ERROR = "Вам временно запрещено отправлять сообщения на этом сервере"


def chat_timeout(conn, channel, user_id: int) -> int | None:
    if "server_id" not in channel.keys():
        return None
    member = conn.execute(
        "SELECT timeout_until FROM server_member_restrictions WHERE server_id = ? AND user_id = ? "
        "AND timeout_until > unixepoch()", (channel["server_id"], user_id),
    ).fetchone()
    return member["timeout_until"] if member else None


def set_member_restriction(conn, server_id: str, user_id: int, column: str, value):
    conn.execute(
        f"INSERT INTO server_member_restrictions (server_id, user_id, {column}) VALUES (?, ?, ?) "
        f"ON CONFLICT(server_id, user_id) DO UPDATE SET {column} = excluded.{column}",
        (server_id, user_id, value),
    )


def voice_restrictions(conn, server_id: str, user_id: int):
    return conn.execute(
        "SELECT voice_muted, voice_deafened FROM server_member_restrictions WHERE server_id = ? AND user_id = ?",
        (server_id, user_id),
    ).fetchone() or (False, False)


def member_server(conn, user_id: int, server_id: str):
    return conn.execute(
        "SELECT s.* FROM servers s JOIN server_members m ON m.server_id = s.id WHERE s.id = ? AND m.user_id = ?",
        (server_id, user_id),
    ).fetchone()


def member_channel(conn, user_id: int, room: str):
    return conn.execute(
        "SELECT c.* FROM channels c JOIN server_members m ON m.server_id = c.server_id WHERE c.room = ? AND m.user_id = ?",
        (room, user_id),
    ).fetchone()


def member_direct_chat(conn, user_id: int, room: str):
    return conn.execute(
        "SELECT d.* FROM direct_chats d JOIN users a ON a.id = d.first_id "
        "JOIN users b ON b.id = d.second_id WHERE d.room = ? AND ? IN (d.first_id, d.second_id)",
        (room, user_id),
    ).fetchone()


def member_chat(conn, user_id: int, room: str):
    return member_direct_chat(conn, user_id, room) if room.startswith("dm-") else member_channel(conn, user_id, room)


DIRECT_BLOCKED_ERROR = "Связь с собеседником недоступна"


def direct_chat_blocked(conn, chat) -> bool:
    first, second = chat["first_id"], chat["second_id"]
    return conn.execute(
        "SELECT 1 FROM user_blocks WHERE (user_id, blocked_id) IN ((?, ?), (?, ?)) LIMIT 1",
        (first, second, second, first),
    ).fetchone() is not None


def member_voice(conn, user_id: int, server_id: str, room: str | None):
    """The voice channel to join: the one asked for, or (older clients send only the server) the server's first one."""
    if room:
        ch = member_channel(conn, user_id, room)
        return ch if ch and ch["kind"] == "voice" and ch["server_id"] == server_id else None
    if not member_server(conn, user_id, server_id):
        return None
    return conn.execute(
        "SELECT * FROM channels WHERE server_id = ? AND kind = 'voice' ORDER BY position, id LIMIT 1", (server_id,)
    ).fetchone()
