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
        """
    )
    # sessions expire by last use
    cols = {r[1] for r in conn.execute("PRAGMA table_info(sessions)")}
    if "last_used" not in cols:
        conn.execute("ALTER TABLE sessions ADD COLUMN last_used DATETIME")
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
        CREATE TABLE IF NOT EXISTS server_members_opt_out (
            server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY (server_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS server_invites (
            token_hash TEXT PRIMARY KEY,
            server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
            expires_at DATETIME NOT NULL
        );
        CREATE INDEX IF NOT EXISTS server_invites_by_server ON server_invites(server_id);
        CREATE TABLE IF NOT EXISTS deleted_server_invites (
            token_hash TEXT PRIMARY KEY
        );
        CREATE TABLE IF NOT EXISTS deleted_servers (
            server_id TEXT PRIMARY KEY
        );
        """
    )
    server_cols = {r["name"] for r in conn.execute("PRAGMA table_info(servers)")}
    invite_cols = {r["name"] for r in conn.execute("PRAGMA table_info(server_invites)")}
    if "token" not in invite_cols:
        conn.execute("ALTER TABLE server_invites ADD COLUMN token TEXT")
    if "created_by" not in invite_cols:
        conn.execute("ALTER TABLE server_invites ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL")
    if "revoked_at" not in invite_cols:
        conn.execute("ALTER TABLE server_invites ADD COLUMN revoked_at DATETIME")
    if "label" not in invite_cols:
        conn.execute("ALTER TABLE server_invites ADD COLUMN label TEXT NOT NULL DEFAULT ''")
    if "private" not in server_cols:
        conn.execute("ALTER TABLE servers ADD COLUMN private INTEGER NOT NULL DEFAULT 1")
    if "avatar" not in server_cols:
        conn.execute("ALTER TABLE servers ADD COLUMN avatar TEXT")
    if "banner_gradient" not in server_cols:
        conn.execute("ALTER TABLE servers ADD COLUMN banner_gradient TEXT")
    if "banner" not in server_cols:
        conn.execute("ALTER TABLE servers ADD COLUMN banner TEXT")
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
    conn.execute(
        "INSERT OR IGNORE INTO server_members (server_id, user_id, joined_at) "
        "SELECT s.id, u.id, u.created_at FROM servers s, users u WHERE s.auto_join = 1 "
        "AND NOT EXISTS (SELECT 1 FROM server_members_opt_out o WHERE o.server_id = s.id AND o.user_id = u.id)"
    )
    conn.commit()
    conn.close()

def join_auto_servers(conn, user_id: int):
    conn.execute(
        "INSERT OR IGNORE INTO server_members (server_id, user_id) SELECT id, ? FROM servers WHERE auto_join = 1",
        (user_id,),
    )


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
