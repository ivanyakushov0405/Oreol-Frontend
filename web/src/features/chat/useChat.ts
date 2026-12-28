import { useCallback, useEffect, useRef, useState } from 'react';
import { api, putUser, type PublicUser } from '../../shared/api';
import { serverText } from '../../shared/i18n';
import { callMessageStage, firstPhotoUrl, isCallMessage, previewText, SERVER_DELETED, SERVER_LEFT, SERVER_MEMBER_REMOVED, SERVER_NICKNAME_CHANGED, SERVER_UPDATED, type ChatMessage, type Server, type ServerMemberRemoved, type ServerNicknameChange } from '../../shared/model';

type ServerEvent =
  | { type: 'unread'; room?: string; message?: ChatMessage | null }
  | { type: 'history'; floor?: number; messages: ChatMessage[]; more?: boolean; pinned?: ChatMessage[]; reads?: Record<string, number>; timeoutUntil?: number | null }
  | { type: 'read'; user: string; id: number }
  | { type: 'message'; message: ChatMessage; clientSendId?: string }
  | { type: 'update'; message: ChatMessage }
  | { type: 'reactions'; id: number | string; reactions: ChatMessage['reactions'] }
  | { type: 'deleted'; ids: (number | string)[] }
  | { type: 'forwarded'; to: string; count: number }
  | { type: 'typing'; user: string }
  | { type: 'profile'; user: PublicUser }
  | { type: 'voice'; user: string }
  | { type: 'server'; server: Server }
  | ({ type: 'server-nickname' } & ServerNicknameChange)
  | { type: 'server-deleted'; serverId: string }
  | { type: 'server-left'; serverId: string }
  | ({ type: 'server-member-removed' } & ServerMemberRemoved)
  | { type: 'chat-timeout'; error: string; timeoutUntil?: number }
  | { type: 'pong' };

/**
 * Voice join/leave goes to everyone through the chat socket at once, otherwise others only saw it on the next poll.
 * One open socket sends our own event; others' events become a window event that triggers a roster refresh.
 */
export const VOICE_LOCAL = 'oreol:voice-local';
export const VOICE_CHANGED = 'oreol:voice';
export const CHAT_SEND_ERROR = 'oreol:chat-send-error';
let voiceSentAt = 0;

export const TYPING_TTL = 3500;
const PAGE = 100;

const MSG_OUT_MS = 450;

const NONE: ChatMessage[] = [];
const NO_READS: Record<string, number> = {};
const chatCache = new Map<string, { messages: ChatMessage[]; pinned: ChatMessage[]; reads: Record<string, number>; more: boolean; myRead: number }>();

export function cachedChatHistory(user: string, room: string) {
  return chatCache.get(JSON.stringify([user, room]));
}

export function forgetDirectHistory(user: string, room: string) {
  chatCache.delete(JSON.stringify([user, room]));
}

/** Fired when a message lands in another chat of one of my servers: the rail refreshes its badges. */
export const UNREAD_CHANGED = 'oreol:unread';
export const DIRECT_CHAT_CHANGED = 'oreol:direct-chat-changed';
/** Every live message of any of my chats, from whichever socket got it first (alerts dedupe by id). */
export const NEW_MESSAGE = 'oreol:new-message';
export type NewMessage = { room: string; message: ChatMessage; update?: boolean };
const announce = (room: string, message: ChatMessage, update = false) =>
  window.dispatchEvent(new CustomEvent<NewMessage>(NEW_MESSAGE, { detail: { room, message, update } }));

export function useChat(room: string | null, user: string) {
  const cacheKey = JSON.stringify([user, room]);
  const cached = room ? chatCache.get(cacheKey) : undefined;
  const [messages, setMessages] = useState<ChatMessage[]>(cached?.messages ?? NONE);
  /** Room the state above belongs to: it is reset in an effect, after a render that already has the new room. */
  const [stateRoom, setStateRoom] = useState(room);
  const [pinned, setPinned] = useState<ChatMessage[]>(cached?.pinned ?? NONE);
  const [view, setView] = useState<'all' | 'pinned'>('all');
  /** Request for ChatBody to scroll to a message, set by reveal(). */
  const [jumpReq, setJumpReq] = useState<{ id: number; n: number } | null>(null);
  const [typing, setTyping] = useState<Record<string, number>>({});
  const [connected, setConnected] = useState(false);
  const [timeoutUntil, setTimeoutUntil] = useState<number | null>(null);
  const [reads, setReads] = useState<Record<string, number>>(cached?.reads ?? NO_READS);
  /** My read mark as sent, before the server echoes it: badges drop as soon as a message is seen. */
  const [sentRead, setSentRead] = useState(0);
  const readSent = useRef(0);
  /** Newcomer to the chat (never marked anything read): history before they joined does not count as unread. */
  const [floor, setFloor] = useState(0);
  const [loaded, setLoaded] = useState<string | null>(cached ? room : null);
  /** Room whose history came from the socket: until then the messages may be a stale cache. */
  const [synced, setSynced] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const lastTypingSent = useRef(0);
  const [hasMore, setHasMore] = useState(cached?.more ?? false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState(false);
  const olderBusy = useRef(false);
  const msgsRef = useRef(messages);
  msgsRef.current = messages;
  const revive = useRef<() => void>(() => {});
  const roomRef = useRef(room);
  roomRef.current = room;

  useEffect(() => {
    const send = () => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN || Date.now() - voiceSentAt < 300) return;
      voiceSentAt = Date.now();
      ws.send(JSON.stringify({ type: 'voice' }));
    };
    window.addEventListener(VOICE_LOCAL, send);
    return () => window.removeEventListener(VOICE_LOCAL, send);
  }, []);

  useEffect(() => {
    if (!room || !user) return;
    // A room opened before shows its last known list right away while the socket (re)connects.
    const cached = chatCache.get(cacheKey);
    setStateRoom(room);
    setMessages(cached?.messages ?? []);
    // Read by the history handler before the next render: the previous room's list must not count as "older" here.
    msgsRef.current = cached?.messages ?? [];
    setPinned(cached?.pinned ?? []);
    setReads(cached?.reads ?? {});
    setSentRead(0);
    setFloor(0);
    setHasMore(cached?.more ?? false);
    setOlderError(false);
    setLoaded(cached ? room : null);
    setSynced(null);
    readSent.current = cached?.reads[user] ?? 0;
    setView('all');
    setTyping({});
    setConnected(false);
    let closed = false;
    let retry: number | undefined;
    let attempt = 0;
    let probe: number | undefined;

    const showCallMessage = (event: Event) => {
      const { room: messageRoom, message, update } = (event as CustomEvent<NewMessage>).detail;
      if (messageRoom !== room || !isCallMessage(message)) return;
      setMessages((list) => {
        const id = Number(message.id);
        const next = list.findIndex((entry) => Number(entry.id) >= id);
        if (next >= 0 && Number(list[next].id) === id) {
          if (list[next].leaving || callMessageStage(list[next]) >= callMessageStage(message)) return list;
          return list.map((entry, index) => index === next ? message : entry);
        }
        // An update can reach a client that deleted the call entry locally.
        if (update) return list;
        if (next === -1) return [...list, message];
        return [...list.slice(0, next), message, ...list.slice(next)];
      });
    };
    window.addEventListener(NEW_MESSAGE, showCallMessage);

    const open = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/api/ws/${room}`);
      wsRef.current = ws;
      ws.onopen = () => {
        attempt = 0;
        setConnected(true);
      };
      ws.onmessage = (e) => {
        // A socket already replaced (another room or a reconnect) must not touch the state.
        if (wsRef.current !== ws) return;
        window.clearTimeout(probe);
        const ev = JSON.parse(e.data) as ServerEvent;
        if (ev.type === 'history') {
          setTimeoutUntil(ev.timeoutUntil ?? null);
          // On reconnect keep the older messages already loaded.
          const first = ev.messages.length ? Number(ev.messages[0].id) : Infinity;
          const more = ev.more ?? ev.messages.length >= PAGE;
          // A fresh page can start beyond the cached history after time away.
          // Only keep the older prefix if the two histories meet at the page boundary.
          const previous = msgsRef.current;
          const boundary = more ? previous.findIndex((m) => Number(m.id) === first) : -1;
          const older = boundary > 0 ? previous.slice(0, boundary).filter((m) => !m.leaving) : [];
          setMessages(older.length ? [...older, ...ev.messages] : ev.messages);
          if (!older.length) setHasMore(more);
          setLoaded(room);
          setSynced(room);
          setPinned(ev.pinned ?? ev.messages.filter((m) => m.pinned));
          setReads(ev.reads ?? {});
          readSent.current = ev.reads?.[user] ?? 0;
          // Never marked anything here: what came before joining the server is not new (the server counts the same way).
          setFloor(ev.reads?.[user] == null ? ev.floor ?? 0 : 0);
        } else if (ev.type === 'read') {
          setReads((r) => (ev.id > (r[ev.user] ?? 0) ? { ...r, [ev.user]: ev.id } : r));
        } else if (ev.type === 'reactions') {
          const set = (list: ChatMessage[]) => list.map((x) => (String(x.id) === String(ev.id) ? { ...x, reactions: ev.reactions } : x));
          setMessages(set);
          setPinned(set);
        } else if (ev.type === 'update') {
          const m = ev.message;
          if (isCallMessage(m)) {
            announce(room, m, true);
            return;
          }
          const patch = (list: ChatMessage[]) =>
            list.map((x) =>
              x.id === m.id ? m : x.reply && x.reply.id === m.id ? { ...x, reply: { id: m.id, user: m.user, content: previewText(m).slice(0, 200), photo: firstPhotoUrl(m.attachments) ?? null } } : x,
            );
          setMessages(patch);
          setPinned((p) => {
            const rest = patch(p).filter((x) => x.id !== m.id);
            return m.pinned ? [...rest, m].sort((a, b) => Number(a.id) - Number(b.id)) : rest;
          });
        } else if (ev.type === 'deleted') {
          const gone = new Set(ev.ids.map(String));
          const drop = (list: ChatMessage[]) => {
            const less = new Map<string, number>();
            list.forEach((x) => {
              if (gone.has(String(x.id)) && x.reply && !x.sys) less.set(String(x.reply.id), (less.get(String(x.reply.id)) ?? 0) + 1);
            });
            return list
              .map((x) => (less.has(String(x.id)) ? { ...x, replies: Math.max(0, (x.replies ?? 0) - (less.get(String(x.id)) ?? 0)) } : x))
              .filter((x) => !gone.has(String(x.id)))
              .map((x) => (x.reply && gone.has(String(x.reply.id)) ? { ...x, reply: { id: x.reply.id, deleted: true } } : x));
          };
          // The message animates out first (see .msg-out), then leaves the list.
          setMessages((list) => list.map((x) => (gone.has(String(x.id)) ? { ...x, leaving: true } : x)));
          setPinned(drop);
          window.setTimeout(() => setMessages(drop), MSG_OUT_MS);
        } else if (ev.type === 'forwarded') {
          onForwarded.current?.(ev.to, ev.count);
        } else if (ev.type === 'message') {
          const nm = typeof ev.clientSendId === 'string' ? { ...ev.message, clientSendId: ev.clientSendId } : ev.message;
          announce(room, nm);
          if (isCallMessage(nm)) return;
          const bump = (list: ChatMessage[]) =>
            nm.reply && !nm.sys ? list.map((x) => (String(x.id) === String(nm.reply!.id) ? { ...x, replies: (x.replies ?? 0) + 1 } : x)) : list;
          setMessages((m) => [...bump(m), nm]);
          setPinned(bump);
          setTyping((t) => {
            const { [ev.message.user]: _drop, ...rest } = t;
            void _drop;
            return rest;
          });
        } else if (ev.type === 'typing') setTyping((t) => ({ ...t, [ev.user]: Date.now() }));
        else if (ev.type === 'profile') putUser(ev.user);
        else if (ev.type === 'voice') window.dispatchEvent(new Event(VOICE_CHANGED));
        else if (ev.type === 'server') window.dispatchEvent(new CustomEvent<Server>(SERVER_UPDATED, { detail: ev.server }));
        else if (ev.type === 'server-nickname') window.dispatchEvent(new CustomEvent<ServerNicknameChange>(SERVER_NICKNAME_CHANGED, { detail: ev }));
        else if (ev.type === 'server-deleted') window.dispatchEvent(new CustomEvent<string>(SERVER_DELETED, { detail: ev.serverId }));
        else if (ev.type === 'server-left') window.dispatchEvent(new CustomEvent<string>(SERVER_LEFT, { detail: ev.serverId }));
        else if (ev.type === 'server-member-removed') window.dispatchEvent(new CustomEvent<ServerMemberRemoved>(SERVER_MEMBER_REMOVED, { detail: ev }));
        else if (ev.type === 'chat-timeout') {
          if (ev.timeoutUntil) setTimeoutUntil(ev.timeoutUntil);
          window.dispatchEvent(new CustomEvent(CHAT_SEND_ERROR, { detail: serverText(ev.error) }));
        }
        else if (ev.type === 'unread') {
          window.dispatchEvent(new Event(UNREAD_CHANGED));
          if (ev.room && ev.message) announce(ev.room, ev.message);
          else if (ev.room?.startsWith('dm-')) window.dispatchEvent(new Event(DIRECT_CHAT_CHANGED));
        }
      };
      ws.onclose = (e) => {
        // An old socket already replaced by a new one (see wake) must not touch state.
        if (wsRef.current !== ws) return;
        setConnected(false);
        // Not a member of the room or the channel was deleted: retrying cannot help.
        if (closed || e.code === 4400 || e.code === 4404) return;
        attempt += 1;
        retry = window.setTimeout(open, Math.min(1000 * attempt, 8000));
      };
    };
    open();
    // Back in the app (the phone killed the socket in the background) or online again:
    // reconnect now instead of waiting for the retry timer, which could reach 8 s.
    const wake = () => {
      if (closed || document.visibilityState !== 'visible') return;
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        // iOS can keep a socket that looks open but delivers nothing after sleep: then no new messages come
        // and nothing is marked read. Any reply proves it alive; silence reopens it, which also reloads history.
        ws.send(JSON.stringify({ type: 'ping' }));
        window.clearTimeout(probe);
        probe = window.setTimeout(() => wsRef.current === ws && revive.current(), 2500);
        return;
      }
      if (ws?.readyState === WebSocket.CONNECTING) return;
      window.clearTimeout(retry);
      attempt = 0;
      open();
    };
    // A socket that looks open but is dead: drop it without waiting for its close, which can take long, and reopen.
    revive.current = () => {
      if (closed) return;
      const ws = wsRef.current;
      wsRef.current = null;
      ws?.close();
      window.clearTimeout(retry);
      attempt = 0;
      open();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);

    return () => {
      closed = true;
      revive.current = () => {};
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener(NEW_MESSAGE, showCallMessage);
      window.clearTimeout(retry);
      window.clearTimeout(probe);
      wsRef.current?.close();
      wsRef.current = null;
      setMessages([]);
      setPinned([]);
      setReads({});
      setTyping({});
    };
  }, [room, user, cacheKey]);

  useEffect(() => {
    if (room && loaded === room) chatCache.set(cacheKey, { messages: messages.filter((m) => !m.leaving), pinned, reads, more: hasMore, myRead: Math.max(reads[user] ?? 0, floor, sentRead) });
  }, [room, cacheKey, loaded, messages, pinned, reads, hasMore, user, floor, sentRead]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setTyping((t) => {
        const now = Date.now();
        const next = Object.fromEntries(Object.entries(t).filter(([, at]) => now - at < TYPING_TTL));
        return Object.keys(next).length === Object.keys(t).length ? t : next;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const raw = useCallback((payload: object) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(payload));
    return true;
  }, []);

  const send = useCallback(
    (content: string, replyTo?: number | string | null, attachments: number[] = [], clientSendId?: string) => {
      const text = content.trim();
      if (!text && !attachments.length) return false;
      return raw({ type: 'message', content: text, reply_to: replyTo ?? null, attachments, clientSendId });
    },
    [raw],
  );
  const edit = useCallback((id: number | string, content: string) => !!content.trim() && raw({ type: 'edit', id, content: content.trim() }), [raw]);
  const remove = useCallback((ids: (number | string)[], scope: 'me' | 'all') => raw({ type: 'delete', ids, scope }), [raw]);
  const pin = useCallback((id: number | string, on: boolean) => raw({ type: 'pin', id, pinned: on }), [raw]);
  const react = useCallback((id: number | string, emoji: string) => raw({ type: 'react', id, emoji }), [raw]);
  const onForwarded = useRef<((to: string, count: number) => void) | null>(null);
  const forward = useCallback(
    (ids: (number | string)[], to: string, done?: (to: string, count: number) => void) => {
      onForwarded.current = done ?? null;
      return raw({ type: 'forward', ids, to });
    },
    [raw],
  );

  const readsRef = useRef(reads);
  readsRef.current = reads;
  const readCheck = useRef(0);
  useEffect(() => () => window.clearTimeout(readCheck.current), [room]);
  const markRead = useCallback(
    (id: number | string) => {
      const n = Number(id);
      const r = roomRef.current;
      if (!n || !r || n <= readSent.current) return;
      readSent.current = n;
      setSentRead(n);
      if (!raw({ type: 'read', id: n })) {
        // No open socket (reconnecting): the mark goes over HTTP now instead of being dropped.
        api(`/api/chat/${encodeURIComponent(r)}/read`, { method: 'POST', body: { id: n } }).catch(() => {
          if (roomRef.current === r && readSent.current === n) readSent.current = n - 1;
        });
        return;
      }
      // The server echoes a mark that moved. A phone back from the background can hold a socket that still looks open
      // but delivers nothing: without the echo, send the mark over HTTP, and if it did move there, the socket is dead.
      window.clearTimeout(readCheck.current);
      readCheck.current = window.setTimeout(async () => {
        if (roomRef.current !== r || (readsRef.current[user] ?? 0) >= n) return;
        try {
          const res = await api<{ changed?: boolean }>(`/api/chat/${encodeURIComponent(r)}/read`, { method: 'POST', body: { id: n } });
          if (res.changed && roomRef.current === r) revive.current();
        } catch {
          if (roomRef.current === r && readSent.current === n) readSent.current = n - 1;
        }
      }, 3000);
    },
    [raw, user],
  );

  const notifyTyping = useCallback(() => {
    const ws = wsRef.current;
    const now = Date.now();
    if (!ws || ws.readyState !== WebSocket.OPEN || now - lastTypingSent.current < 2000) return;
    lastTypingSent.current = now;
    ws.send(JSON.stringify({ type: 'typing' }));
  }, []);

  const loadOlder = useCallback(async () => {
    const r = roomRef.current;
    if (!r || olderBusy.current || !hasMore) return;
    const oldest = messages.find((m) => !m.leaving && Number(m.id) > 0);
    if (!oldest) return;
    olderBusy.current = true;
    setLoadingOlder(true);
    setOlderError(false);
    try {
      const d = await api<{ messages: ChatMessage[]; more: boolean }>(`/api/chat/${encodeURIComponent(r)}/history?before=${oldest.id}&limit=${PAGE}`);
      if (roomRef.current !== r) return;
      setMessages((prev) => {
        const have = new Set(prev.map((m) => String(m.id)));
        return [...d.messages.filter((m) => !have.has(String(m.id))), ...prev];
      });
      setHasMore(d.more);
    } catch {
      if (roomRef.current === r) setOlderError(true);
    } finally {
      olderBusy.current = false;
      setLoadingOlder(false);
    }
  }, [messages, hasMore]);

  /** Loads history back to the message, then asks the open chat to scroll to it. False if it is gone. */
  const reveal = useCallback(async (id: number | string) => {
    const r = roomRef.current;
    const target = Number(id);
    if (!r || !target) return false;
    const has = () => msgsRef.current.some((m) => Number(m.id) === target);
    olderBusy.current = true;
    try {
      for (let i = 0; i < 25 && !has(); i++) {
        const oldest = msgsRef.current.find((m) => !m.leaving && Number(m.id) > 0);
        if (!oldest || Number(oldest.id) < target) break;
        const d = await api<{ messages: ChatMessage[]; more: boolean }>(`/api/chat/${encodeURIComponent(r)}/history?before=${oldest.id}&limit=200`);
        if (roomRef.current !== r) return false;
        const have = new Set(msgsRef.current.map((m) => String(m.id)));
        const merged = [...d.messages.filter((m) => !have.has(String(m.id))), ...msgsRef.current];
        msgsRef.current = merged;
        setMessages(merged);
        setHasMore(d.more);
        if (!d.more) break;
      }
    } catch {
      return false;
    } finally {
      olderBusy.current = false;
    }
    if (!has()) return false;
    setView('all');
    setJumpReq({ id: target, n: Date.now() });
    return true;
  }, []);

  // Until the reset runs, show the new room's cache (or nothing), never the previous room's messages.
  const stale = stateRoom !== room;
  const early = stale ? cached : undefined;
  return {
    messages: stale ? (early?.messages ?? NONE) : messages,
    reveal,
    jumpReq,
    hasMore: stale ? !!early?.more : hasMore,
    loadingOlder: stale ? false : loadingOlder,
    olderError: !stale && olderError,
    loadOlder,
    room: loaded,
    synced: synced === room && loaded === room,
    /** The room's messages are known (live or from the cache): an empty list means an empty chat, not one still loading. */
    known: stale ? !!early : loaded === room,
    pinned: stale ? (early?.pinned ?? NONE) : pinned,
    reads: stale ? (early?.reads ?? NO_READS) : reads,
    myRead: stale ? Math.max(early?.reads[user] ?? 0, 0) : Math.max(reads[user] ?? 0, floor, sentRead),
    markRead,
    view,
    setView,
    typingUsers: Object.keys(typing),
    connected,
    timeoutUntil: stale ? null : timeoutUntil,
    send,
    edit,
    remove,
    pin,
    react,
    forward,
    notifyTyping,
  };
}
