import { ActivityDots, TypingLine } from './TypingLine';
import { VoiceStage } from '../voice/VoiceStage';
import { Elapsed } from '../voice/VoiceStatus';
import { IS_MOBILE_DEVICE, type RosterEntry } from '../voice/useVoice';
import { directCallActivity, savedDirectCall, useDirectCall, type CallEvent } from '../voice/useDirectCall';
import { voiceNow } from '../voice/voiceNow';
import { ChatHeaderActions, ChatNotificationsAction } from './ChatHeaderActions';
import { ChatInfo } from './ChatInfo';
import { useCallback, createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { paths } from '../../app/router';
import { CallTorus } from '../../app/Backdrop';
import { Head } from '../../layout/mobile/MobileHead';
import { ProfileDetails } from '../profile/profile';
import { lsGet, lsSet, type AppState } from '../../app/useAppState';
import { api, putUsers, type PublicUser } from '../../shared/api';
import { Icon, StrikeIcon } from '../../shared/icons';
import { handleOf, previewText } from '../../shared/model';
import { dateFormat, serverText, t } from '../../shared/i18n';
import { Avatar, Banner } from '../../shared/ui/Avatar';
import { ChatBody, ChatModal } from './ChatBody';
import { DIRECT_CHAT_CHANGED, NEW_MESSAGE, UNREAD_CHANGED, TYPING_TTL, VOICE_LOCAL, forgetDirectHistory, useChat, type NewMessage } from './useChat';
import { presenceLine } from '../account/status';
import { DisplayName, ProfileNames } from '../members/Nick';
import { markRoomRead, RoomListMenu, useRoomMenu, type RoomMenuTarget } from './RoomListMenu';
import { useDirectRowSwipe } from './directRowSwipe';
import { UnreadBadge } from './unread';
import { setMuted, useMutedRooms } from '../notifications/mute';

type DirectBlock = { blockedByMe: boolean; messagingBlocked: boolean };
type DirectChat = Partial<DirectBlock> & { room: string; user: PublicUser; commonServers?: number; unread?: number; pinned?: boolean; timestamp?: string; preview?: string; lastMessageId?: number | string; author?: string | null; read?: boolean };
const chatTime = dateFormat({ hour: '2-digit', minute: '2-digit' });
const chatDate = dateFormat({ day: 'numeric', month: 'short' });
export const DIRECT_CHAT_OPENED = 'oreol:direct-chat-opened';
const DirectContext = createContext<{
  mobile: boolean;
  call: ReturnType<typeof useDirectCall>['call'];
  incoming: ReturnType<typeof useDirectCall>['rooms'][string] | undefined;
  callRooms: ReturnType<typeof useDirectCall>['rooms'];
  respond: ReturnType<typeof useDirectCall>['respond'];
  setVisibleRoom: React.Dispatch<React.SetStateAction<string | undefined>>;
  typingByRoom: Record<string, string>;
  startCall: (peer: string) => Promise<void>;
  endCall: () => void;
  chats: DirectChat[];
  friendsOpen: boolean;
  friends: PublicUser[] | undefined;
  friendsError: string;
  refreshFriends: () => void;
  addFriend: (username: string, notify: AppState['notify']) => Promise<void>;
  removeFriend: (username: string) => Promise<void>;
  setBlocked: (room: string, blocked: boolean) => Promise<void>;
  selected: DirectChat | undefined;
  select: (room: string | undefined) => void;
  open: (username: string) => Promise<void>;
  refresh: () => void;
  error: string;
  loading: boolean;
} | null>(null);

export function useDirectChats() {
  return useContext(DirectContext)!;
}

export const directSelectionKey = (userId: AppState['me']['id']) => `oreol.direct.selection.${userId}`;

export function DirectChatsProvider({ children, app, mobile }: { children: ReactNode; app: AppState; mobile: boolean }) {
  const me = app.me;
  const connection = useRef<WebSocket | null>(null);
  const [typingByRoom, setTypingByRoom] = useState<Record<string, string>>({});
  const [chats, setChats] = useState<DirectChat[]>([]);
  const selectionKey = directSelectionKey(me.id);
  const [room, setRoom] = useState<string | undefined>(() => lsGet(selectionKey) ?? undefined);
  const select = useCallback((next: string | undefined) => {
    setRoom(next);
    lsSet(selectionKey, next ?? null);
  }, [selectionKey]);
  const eventsConnected = useRef(false);
  const knownRooms = useRef(new Set<string>());
  const [friends, setFriends] = useState<PublicUser[]>();
  const [friendsError, setFriendsError] = useState('');
  const friendsRequest = useRef(0);
  const refreshFriends = useCallback(async () => {
    const request = ++friendsRequest.current;
    setFriendsError('');
    try {
      const { friends } = await api<{ friends: PublicUser[] }>('/api/friends');
      if (request !== friendsRequest.current) return;
      putUsers(friends);
      setFriends(friends);
    } catch (err) {
      if (request === friendsRequest.current) setFriendsError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void refreshFriends();
    const resume = () => { if (!document.hidden) void refreshFriends(); };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => {
      friendsRequest.current++;
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
    };
  }, [refreshFriends]);
  const addFriend = async (username: string, notify: AppState['notify']) => {
    const { added, friend } = await api<{ added: boolean; friend: PublicUser }>('/api/friends', { body: { username } });
    putUsers([friend]);
    setFriends((list) => list && [...list.filter((user) => user.username !== friend.username), friend]
      .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.username.localeCompare(b.username)));
    void refreshFriends();
    notify(added ? t('Пользователь добавлен в друзья') : t('Пользователь уже в друзьях'), 'success');
  };
  const removeFriend = async (username: string) => {
    await api('/api/friends/' + encodeURIComponent(username), { method: 'DELETE' });
    setFriends((list) => list?.filter((friend) => friend.username !== username));
    void refreshFriends();
  };
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((n) => n + 1), []);
  const setBlocked = async (room: string, blocked: boolean) => {
    const state = await api<DirectBlock>(`/api/direct-chats/${encodeURIComponent(room)}/block`, { method: blocked ? 'PUT' : 'DELETE' });
    setChats((list) => list.map((chat) => chat.room === room ? { ...chat, ...state } : chat));
    refresh();
  };
  useEffect(() => {
    let stop = false;
    const load = () => void api<{ chats: DirectChat[] }>('/api/direct-chats').then(({ chats }) => {
      if (stop) return;
      if (!Array.isArray(chats)) throw new Error(t('Не удалось загрузить личные чаты'));
      putUsers(chats.map(({ user }) => user));
      const currentRooms = new Set(chats.map((chat) => chat.room));
      for (const previous of knownRooms.current) {
        if (!currentRooms.has(previous)) forgetDirectHistory(me.username, previous);
      }
      knownRooms.current = currentRooms;
      setChats(chats);
      setError('');
    }).catch((err: Error) => {
      if (!stop) setError(err.message);
    }).finally(() => {
      if (!stop) setLoading(false);
    });
    load();
    const onMessage = (event: Event) => {
      const { room, message } = (event as CustomEvent<NewMessage>).detail;
      if (!room.startsWith('dm-') || message.sys) return;
      setChats((list) => list.map((chat) => {
        if (chat.room !== room || (chat.lastMessageId && Number(chat.lastMessageId) >= Number(message.id))) return chat;
        return {
          ...chat,
          lastMessageId: message.id,
          author: message.user,
          read: false,
          timestamp: message.ts ?? undefined,
          preview: previewText(message).slice(0, 200),
        };
      }));
      refresh();
    };
    window.addEventListener(NEW_MESSAGE, onMessage);
    window.addEventListener(DIRECT_CHAT_CHANGED, refresh);
    const resume = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', refresh);
    const timer = window.setInterval(() => { if (!eventsConnected.current && !document.hidden) load(); }, 15000);
    return () => {
      stop = true;
      window.clearInterval(timer);
      window.removeEventListener(NEW_MESSAGE, onMessage);
      window.removeEventListener(DIRECT_CHAT_CHANGED, refresh);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', refresh);
    };
  }, [revision, refresh, me.username]);
  const [visibleRoom, setVisibleRoom] = useState<string>();
  const setPresence = app.setPresence;
  const { call, rooms: callRooms, start: startCall, end: endCall, respond, dismiss, handlers } = useDirectCall(app, connection, openChat);
  useEffect(() => {
    let socket: WebSocket;
    let retry: number | undefined;
    let probe: number | undefined;
    let stopped = false;
    const typingTimers = new Map<string, number>();
    const clearTyping = (room: string) => {
      window.clearTimeout(typingTimers.get(room));
      typingTimers.delete(room);
      setTypingByRoom((list) => {
        if (!(room in list)) return list;
        const next = { ...list };
        delete next[room];
        return next;
      });
    };
    let delay = 1000;
    const away = () => matchMedia('(pointer: coarse)').matches && document.hidden && !voiceNow.on;
    const sendPresence = () => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'hidden', on: away() }));
    };
    const pageHide = () => {
      if (voiceNow.on && matchMedia('(pointer: coarse)').matches) return;
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'hidden', on: true }));
    };
    const connect = () => {
      const url = new URL('/api/direct-chats/events', location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const resumeCall = savedDirectCall();
      if (resumeCall) url.searchParams.set('resumeCall', resumeCall);
      if (away()) url.searchParams.set('hidden', '1');
      const ws = new WebSocket(url);
      eventsConnected.current = false;
      socket = ws;
      connection.current = ws;
      ws.onopen = () => {
        if (stopped || socket !== ws) return;
        eventsConnected.current = true;
        delay = 1000;
        sendPresence();
        refresh();
      };
      ws.onmessage = ({ data }) => {
        if (stopped || socket !== ws) return;
        window.clearTimeout(probe);
        const event = JSON.parse(data);
        if (event.type === 'pong') return;
        if (event.type === 'presence') { setPresence(event.statuses); return; }
        if (event.type === 'unread') {
          window.dispatchEvent(new Event(UNREAD_CHANGED));
          if (event.message) window.dispatchEvent(new CustomEvent(NEW_MESSAGE, { detail: event }));
          return;
        }
        if (event.type === 'call') { handlers.current.receive(event as CallEvent); return; }
        if (event.type === 'call-resume-missed') { handlers.current.resumeMissed(event.id); return; }
        if (event.type === 'typing') {
          window.clearTimeout(typingTimers.get(event.room));
          typingTimers.set(event.room, window.setTimeout(() => clearTyping(event.room), TYPING_TTL));
          setTypingByRoom((list) => ({ ...list, [event.room]: event.user }));
          return;
        }
        if (event.message) {
          if (event.message.user !== me.username) clearTyping(event.room);
          window.dispatchEvent(new CustomEvent(NEW_MESSAGE, { detail: event }));
        } else refresh();
      };
      ws.onclose = () => {
        if (socket !== ws) return;
        window.clearTimeout(probe);
        eventsConnected.current = false;
        if (stopped) return;
        handlers.current.disconnected();
        for (const room of typingTimers.keys()) clearTyping(room);
        retry = window.setTimeout(connect, delay);
        delay = Math.min(delay * 2, 15000);
      };
    };
    const wake = () => {
      sendPresence();
      if (stopped || document.hidden) return;
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'ping' }));
        window.clearTimeout(probe);
        const ws = socket;
        probe = window.setTimeout(() => {
          if (stopped || socket !== ws) return;
          ws.close();
          connect();
        }, 2500);
      } else if (socket.readyState !== WebSocket.CONNECTING) {
        window.clearTimeout(retry);
        connect();
      }
    };
    connect();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    window.addEventListener('online', wake);
    window.addEventListener('pagehide', pageHide);
    window.addEventListener(VOICE_LOCAL, sendPresence);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('pagehide', pageHide);
      window.removeEventListener(VOICE_LOCAL, sendPresence);
      window.clearTimeout(retry);
      window.clearTimeout(probe);
      socket.close();
      typingTimers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [refresh, me.username, setPresence]);
  async function openChat(username: string) {
    const existing = chats.find((item) => item.user.username === username);
    const chat = existing ?? await api<DirectChat>(`/api/direct-chats/${encodeURIComponent(username)}`, { method: 'POST' });
    putUsers([chat.user, me]);
    if (!existing) setChats((list) => [chat, ...list.filter((item) => item.room !== chat.room)]);
    select(chat.room);
    if (mobile) {
      window.dispatchEvent(new CustomEvent(DIRECT_CHAT_OPENED, { detail: chat.room }));
    } else if (location.pathname !== paths.chats()) {
      history.pushState({ prev: location.pathname }, '', paths.chats());
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
    refresh();
    return chat;
  }
  const open = async (peer: string) => { await openChat(peer); };
  const incoming = Object.values(callRooms).find((item) =>
    item.room !== visibleRoom && item.state === 'incoming' && !item.dismissed);
  return <DirectContext.Provider value={{ mobile, call, incoming, callRooms, respond, setVisibleRoom, typingByRoom, startCall, endCall, chats, friendsOpen: room === 'friends', friends, friendsError, refreshFriends, addFriend, removeFriend, setBlocked, selected: chats.find((chat) => chat.room === room), select, open, refresh, error, loading }}>
    {children}
    {!mobile && incoming && <ChatModal title={t('Входящий звонок')} movable onClose={() => dismiss(incoming)}>
      <div className="direct-call-preview">
        <div className="tile novideo">
          <div className="tile-media">
            <Avatar name={incoming.peer} size={64} />
            <CallTorus />
          </div>
          <span className="tile-label"><DisplayName name={incoming.peer} global /></span>
        </div>
      </div>
      <div className="chat-modal-actions direct-call-actions">
        <IncomingCallButtons onDecline={() => void respond(incoming, false)} onAccept={() => void respond(incoming, true)} />
      </div>
    </ChatModal>}
  </DirectContext.Provider>;
}

export function IncomingCallButtons({ onDecline, onAccept }: { onDecline: () => void; onAccept: () => void }) {
  return <>
    <button type="button" className="ctrl leave direct-call-decline" title={t('Сбросить')} aria-label={t('Сбросить')} onClick={onDecline}>
      <Icon name="phone-off" size={30} />
    </button>
    <button type="button" className="ctrl leave direct-call-accept" title={t('Принять звонок')} aria-label={t('Принять звонок')} onClick={onAccept}>
      <span className="direct-call-ring" aria-hidden="true">
        <Icon name="phone" size={30} />
        <svg className="direct-call-waves" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M14 7a4 4 0 0 1 4 4" />
          <path d="M14 3a8 8 0 0 1 8 8" />
        </svg>
      </span>
    </button>
  </>;
}

export function DirectCallBadge() {
  const { callRooms } = useDirectChats();
  const count = Object.values(callRooms).filter((call) => call.state === 'incoming').length;
  if (!count) return null;
  return <span className="voice-badge direct-call-badge" role="status" aria-label={t('Входящие звонки: {0}', { 0: count })}>
    <Icon name="phone" size={12} />{count}
  </span>;
}

export function DirectUnreadBadge({ excludeRoom }: { excludeRoom?: string }) {
  const { chats } = useDirectChats();
  const muted = useMutedRooms();
  const unread = chats.filter((chat) => chat.room !== excludeRoom && chat.unread && !muted.has(chat.room));
  return <UnreadBadge n={unread.reduce((sum, chat) => sum + (chat.unread ?? 0), 0)}
    className="direct-nav-count" rooms={unread.map((chat) => chat.room)} />;
}

export function DirectChatList({ app, mobile, onSelectRoom, picker }: {
  app: AppState;
  mobile?: boolean;
  onSelectRoom?: (room: string) => void;
  picker?: { currentRoom: string; onPick: (chat: DirectChat) => void };
}) {
  const { chats, callRooms, typingByRoom, select, selected, friendsOpen, addFriend, open, error, refresh, loading } = useDirectChats();
  const [choosing, setChoosing] = useState<'friend' | 'chat' | 'new'>();
  const [query, setQuery] = useState('');
  const { menu, setMenu, bindings } = useRoomMenu({ lift: mobile, previewOnRightClick: mobile && !IS_MOBILE_DEVICE });
  const listRef = useRef<HTMLDivElement>(null);
  useDirectRowSwipe(listRef, !!mobile && !picker);
  const muted = useMutedRooms();
  const filter = query.trim().toLocaleLowerCase().replace(/^@/, '');
  const matches = (user: PublicUser) => [user.username, user.displayName].some((name) => name.toLocaleLowerCase().includes(filter));
  const visible = chats.filter(({ user }) => matches(user));
  return <>
    {!picker && (mobile ? <div className="direct-mobile-head"><h2 className="m-tab-title">{t('Чаты')}</h2></div>
      : <div className="sidebar-head">{t('Чаты')}</div>)}
    <section className={mobile && !picker ? "direct-panel sidebar glass" : "direct-panel"}>
      {!picker && <>
        <div className="direct-friends-nav">
          <button type="button" className={'channel' + (friendsOpen ? ' on' : '')} aria-pressed={friendsOpen} onClick={() => select('friends')}>
            <Icon name="users" /><span>{t('Друзья')}</span>
          </button>
          {!mobile && <DirectAdd label={t('Добавить в друзья')} onClick={() => setChoosing('friend')} />}
        </div>
        <DirectSectionHead title={t('Личные сообщения')} addLabel={t('Новый личный чат')} onAdd={() => setChoosing('new')} />
      </>}
      <label className="direct-search">
        <Icon name="search" size={17} />
        <input type="search" aria-label={t('Поиск по чатам')} placeholder={t('Поиск по чатам')}
          value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {error && <div className="empty-state" role="alert">
        <span>{error}</span>
        <button className="btn btn-secondary" onClick={refresh}>{t('Повторить')}</button>
      </div>}
      {!error && !loading && chats.length === 0 && <div className="empty-state">{t('Личных сообщений пока нет')}</div>}
      {picker && !error && !loading && !!filter && chats.length > 0 && !visible.length && <div className="empty-state">{t('Чаты не найдены')}</div>}
      <div className="direct-list" ref={listRef}>
        {!error && loading && <DirectListSkeleton />}
        {visible.map((chat) => {
          const { room, user, unread, pinned, preview, timestamp, author, read } = chat;
          const date = timestamp ? new Date(timestamp) : null;
          const outgoing = author === app.name;
          const text = preview ? serverText(preview) : date ? t('Вложение') : `@${user.username}`;
          const summary = outgoing ? t('Вы: {0}', { 0: text }) : text;
          const call = callRooms[room];
          const caller = call?.state === 'incoming';
          const callStatus = directCallActivity(call);
          const typing = typingByRoom[room] === user.username;
          const receipt = read ? t('Прочитано') : t('Отправлено');
          const globalStatus = app.statusOf(user.username);
          const status = callStatus && globalStatus === 'offline' ? 'online' : globalStatus;
          const row = <button key={room} type="button" className={'direct-peer' + (callStatus && !typing ? ' with-call-status' : '')}
            aria-pressed={room === (picker?.currentRoom ?? selected?.room)}
            onClick={() => picker ? picker.onPick(chat) : (onSelectRoom ?? select)(room)}
            {...(!picker && bindings({ room, pinned }))}>
            <Avatar name={user.username} size={48} status={status === 'offline' ? undefined : status} />
            <span className="direct-peer-info">
              <span className="direct-peer-name"><b>{user.displayName}</b>{muted.has(room) && <Icon name="bell-off" size={18} />}</span>
              <span className="direct-peer-preview" title={typing ? undefined : callStatus ?? summary}>
                <TypingLine users={typing ? [user.username] : []} anonymous fallback={callStatus
                  ? <span className="typing-line direct-peer-calling">
                    <Icon name="phone" size={16} />
                    <span className="direct-peer-call-text">{callStatus}</span>
                    {caller && <ActivityDots />}
                  </span>
                  : summary} />
              </span>
            </span>
            <span className="direct-peer-meta">
              {date && <span className="direct-peer-time">
                {outgoing && <span className={read ? 'direct-receipt read' : 'direct-receipt'} role="img" aria-label={receipt} title={receipt}><Icon name={read ? 'check-double' : 'check'} size={15} /></span>}
                <time dateTime={timestamp}>{(date.toDateString() === new Date().toDateString() ? chatTime : chatDate).format(date)}</time>
              </span>}
              <span className="direct-row-badges">
                <UnreadBadge n={unread ?? 0} rooms={[room]} className={muted.has(room) ? 'muted-count' : ''} />
                {pinned && <Icon name="pin-fill" size={18} />}
                {room === picker?.currentRoom && <span className="fwd-here">{t('этот чат')}</span>}
              </span>
            </span>
          </button>;
          if (!mobile || picker) return row;
          const quiet = muted.has(room);
          return <div key={room} className="direct-swipe-row">
            <div className="direct-swipe-actions">
              <button type="button" className="direct-swipe-action read" title={t('Пометить как прочитанные')} aria-label={t('Пометить как прочитанные')}
                onClick={() => void markRoomRead(room).catch((err: Error) => app.notify(err.message, 'error'))}>
                <Icon name="check-double" size={21} /><span>{t('Прочитать')}</span>
              </button>
              <button type="button" className="direct-swipe-action mute" title={quiet ? t('Включить уведомления') : t('Заглушить')}
                aria-label={quiet ? t('Включить уведомления') : t('Заглушить')} onClick={() => setMuted(room, !quiet)}>
                <Icon name={quiet ? 'bell' : 'bell-off'} size={21} /><span>{quiet ? t('Включить') : t('Заглушить')}</span>
              </button>
              <button type="button" className="direct-swipe-action delete" onClick={() => setMenu({ room, x: 0, y: 0, deleteOnly: true })}>
                <Icon name="trash" size={21} /><span>{t('Удалить')}</span>
              </button>
            </div>
            {row}
          </div>;
        })}
      </div>
    </section>
    {menu && <RoomListMenu target={menu} close={() => setMenu(undefined)} removed={() => { if (selected?.room === menu.room) select(undefined); }} onError={(message) => app.notify(message, 'error')}
      preview={{
        user: app.name,
        glass: app.glassChat,
        open: () => (onSelectRoom ?? select)(menu.room),
        request: menu.previewRow ? () => setMenu({ ...menu, focusRow: menu.previewRow, previewRow: undefined }) : undefined,
      }} />}
    {choosing && <ChatModal title={choosing === 'new' ? t('Новый личный чат') : choosing === 'chat' ? t('Найти пользователя') : t('Добавить в друзья')} onClose={() => setChoosing(undefined)} closeButton={false}>
      <div className="direct-compose-steps">
      {choosing !== 'friend' && <div className="chat-modal-actions direct-compose-form direct-compose-options" data-leaving={choosing === 'chat' || undefined}
        {...(choosing === 'chat' ? { inert: '' } : {})}>
        <button type="button" className="btn btn-secondary" onClick={() => setChoosing('chat')}>
          <Icon name="user-plus" size={20} />{t('Найти пользователя')}
        </button>
        <button type="button" className="btn btn-secondary" disabled>
          <Icon name="users" size={20} />{t('Новая группа')}
        </button>
        <div className="direct-compose-actions">
          <button type="button" className="btn btn-secondary" onClick={() => setChoosing(undefined)}>{t('Отмена')}</button>
        </div>
      </div>}
      {choosing !== 'new' && <ChoosePeer close={() => setChoosing(undefined)} open={choosing === 'friend' ? (name) => addFriend(name, app.notify) : open} friend={choosing === 'friend'} />}
      </div>
    </ChatModal>}
  </>;
}

function DirectListSkeleton() {
  return <div className="direct-list-skeleton" role="status" aria-label={t('Загружаем личные чаты…')}>
    {[62, 78, 54, 72, 66].map((width) => (
      <div className="direct-peer" key={width} aria-hidden="true">
        <span className="skel direct-skel-avatar" />
        <span className="direct-peer-info">
          <span className="skel direct-skel-name" style={{ width: `${width - 18}%` }} />
          <span className="skel direct-skel-preview" style={{ width: `${width}%` }} />
        </span>
        <span className="skel direct-skel-time" />
      </div>
    ))}
  </div>;
}

function DirectSectionHead({ title, addLabel, onAdd }: { title: string; addLabel: string; onAdd: () => void }) {
  return <div className="section-title overline ch-head">
    <h3><Icon name="chats" size={20} />{title}</h3>
    <DirectAdd label={addLabel} onClick={onAdd} />
  </div>;
}

function DirectAdd({ label, onClick }: { label: string; onClick: () => void }) {
  return <button type="button" className="icon-btn ch-add" title={label} aria-label={label} onClick={onClick}>
    <Icon name="plus" size={22} />
  </button>;
}

function FriendsView({ app, mobile, onBack }: { app: AppState; mobile?: boolean; onBack: () => void }) {
  const { open, startCall, friends: loadedFriends, friendsError, refreshFriends, addFriend, removeFriend } = useDirectChats();
  const [adding, setAdding] = useState(false);
  const loading = loadedFriends === undefined;
  const friends = loadedFriends ?? [];
  const title = loading || friendsError ? t('Друзья') : t('Друзья · {0}', { 0: friends.length });
  const groups = [
    { title: t('В сети'), users: friends.filter((user) => app.statusOf(user.username) !== 'offline') },
    { title: t('Не в сети'), users: friends.filter((user) => app.statusOf(user.username) === 'offline') },
  ];
  return <>
    {mobile ? <Head title={title} icon="users" onBack={onBack} actions={
      <button type="button" className="icon-btn direct-header-add" title={t('Добавить в друзья')} aria-label={t('Добавить в друзья')} onClick={() => setAdding(true)}>
        <Icon name="plus" size={22} />
      </button>
    } /> : <div className="main-head">
      <Icon name="users" size={24} /><div className="title">{title}</div>
    </div>}
    <div className="direct-friends-list">
      {friendsError ? <div className="empty-state" role="alert">
        <span>{friendsError}</span>
        <button className="btn btn-secondary" onClick={refreshFriends}>{t('Повторить')}</button>
      </div> : !loading && !friends.length && <div className="empty-state">{t('Пока нет друзей')}</div>}
      {groups.filter((group) => group.users.length > 0).map((group) => <section key={group.title}>
        <h2 className="friend-group-title">{group.title}</h2>
        {group.users.map((user) => <div key={user.username} className="friend-row">
        <button type="button" className="direct-peer" onClick={() => void open(user.username).catch((err: Error) => app.notify(err.message, 'error'))}>
        <Avatar name={user.username} size={36} status={app.statusOf(user.username)} />
        <span className="direct-peer-info"><b>{user.displayName}</b><span className="direct-peer-preview">@{user.username}</span></span>
        </button>
        <div className="friend-actions" role="group" aria-label={user.displayName}>
          <button className="icon-btn" title={t('Написать')} aria-label={t('Написать')} onClick={() => void open(user.username).catch((err: Error) => app.notify(err.message, 'error'))}><Icon name="chats" /></button>
          <button className="icon-btn" title={t('Позвонить')} aria-label={t('Позвонить')} onClick={() => void startCall(user.username)}><Icon name="phone" /></button>
          <button className="icon-btn danger" title={t('Удалить из друзей')} aria-label={t('Удалить из друзей')} onClick={async (event) => {
            const button = event.currentTarget;
            button.disabled = true;
            try {
              await removeFriend(user.username);
              app.notify(t('Пользователь удалён из друзей'), 'success');
            } catch (err) {
              button.disabled = false;
              app.notify((err as Error).message, 'error');
            }
          }}><Icon name="user-x" /></button>
        </div>
        </div>)}
      </section>)}
    </div>
    {adding && <ChatModal title={t('Добавить в друзья')} onClose={() => setAdding(false)} closeButton={false}>
      <ChoosePeer close={() => setAdding(false)} open={(name) => addFriend(name, app.notify)} friend />
    </ChatModal>}
  </>;
}

function ChoosePeer({ close, open, friend }: { close: () => void; open: (username: string) => Promise<void>; friend: boolean }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <form className="chat-modal-actions direct-compose-form" onSubmit={async (event) => {
      event.preventDefault();
      setBusy(true);
      setError('');
      try {
        await open(name.trim().replace(/^@/, ''));
        close();
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(false);
      }
    }}>
      <input className="input" value={name} onChange={(event) => setName(event.target.value)} aria-label={t('Юзернейм')} placeholder="@username" autoCapitalize="none" spellCheck={false} autoFocus />
      {error && <span role="alert">{error}</span>}
      <div className="direct-compose-actions">
        <button type="button" className="btn btn-secondary" onClick={close}>{t('Отмена')}</button>
        <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>{friend ? t('Добавить в друзья') : t('Написать')}</button>
      </div>
    </form>;
}

type DirectScreen = { chat: string; info: string; entering?: boolean; onEntered?: () => void; closeInfo: (done: () => void) => void; openAccount: () => void };

export function DirectConversation({ app, mobile, onBack, screen, room, covered }: {
  app: AppState; mobile?: boolean; onBack?: () => void; screen?: DirectScreen; room?: string; covered?: boolean;
}) {
  const { selected, select, friendsOpen, chats } = useDirectChats();
  const back = onBack ?? (() => select(undefined));
  const direct = room ? chats.find((chat) => chat.room === room) : selected;
  if (direct) return <ProfileNames>
    <PeerConversation key={direct.room} app={app} direct={direct} mobile={mobile} onBack={back} screen={screen} covered={covered} />
  </ProfileNames>;
  if (room && screen) return <main className={screen.chat}><Head title={t('Чаты')} onBack={back} /></main>;
  const content = friendsOpen ? <FriendsView app={app} mobile={mobile} onBack={back} /> : <>
    <div className="main-head"><div className="title">{t('Чаты')}</div></div>
    <div className="empty-state">{t('Выберите личный чат')}</div>
  </>;
  if (screen) return <main className={screen.chat}>{content}</main>;
  return mobile ? content : <section className="main glass">{content}</section>;
}

export function FriendMenuItem({ app, peer, close, desktop = false }: { app: AppState; peer: string; close: () => void; desktop?: boolean }) {
  const { friends, friendsError, refreshFriends, addFriend, removeFriend } = useDirectChats();
  const friend = friends?.some((user) => user.username === peer);
  const [busy, setBusy] = useState(false);
  const className = desktop ? 'msg-menu-item' : 'm-menu-item';
  if (friend === undefined) return friendsError
    ? <button type="button" className={className} onClick={refreshFriends}><Icon name="refresh" size={desktop ? 18 : 20} /><span>{t('Повторить')}</span></button>
    : <div aria-hidden className={className} />;
  return <>
    {friend && <div role="separator" className="msg-menu-sep" />}
    <button type="button" role="menuitem" className={className + (friend ? ' danger danger-text' : '')} disabled={busy} onClick={async () => {
    setBusy(true);
    try {
      if (friend) {
        await removeFriend(peer);
        app.notify(t('Пользователь удалён из друзей'), 'success');
      } else {
        await addFriend(peer, app.notify);
      }
      close();
    } catch (err) {
      app.notify((err as Error).message, 'error');
    } finally { setBusy(false); }
  }}>
    <Icon name={friend ? 'user-x' : 'user-plus'} size={desktop ? 18 : 20} /><span>{friend ? t('Удалить из друзей') : t('Добавить в друзья')}</span>
    </button>
  </>;
}

function DirectCallDivider({ panel, mobile }: { panel: RefObject<HTMLDivElement>; mobile?: boolean }) {
  const drag = useRef<{ y: number; height: number; total: number }>();

  function bounds() {
    const element = panel.current!;
    const height = element.offsetHeight;
    const chat = element.nextElementSibling as HTMLElement;
    return { height, total: height + chat.offsetHeight };
  }

  function resize(height: number, total: number) {
    const min = mobile ? Math.min(184, total * 0.45) : Math.min(256, total / 2);
    const max = Math.min(560, total * 0.72);
    const next = Math.max(min, Math.min(height, max));
    panel.current!.style.setProperty('--direct-call-grow', String(next / Math.max(1, total - next)));
  }

  function begin(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    drag.current = { y: event.clientY, ...bounds() };
    panel.current!.setAttribute('data-resizing', '');
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  return (
    <div className="direct-call-divider" role="separator" aria-orientation="horizontal"
      aria-label={t('Высота панели звонка')} tabIndex={0}
      onPointerDown={begin}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId) || !drag.current) return;
        const { y, height, total } = drag.current;
        resize(height + event.clientY - y, total);
      }}
      onLostPointerCapture={() => {
        drag.current = undefined;
        panel.current?.removeAttribute('data-resizing');
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        const { height, total } = bounds();
        resize(height + (event.key === 'ArrowUp' ? -16 : 16), total);
      }}>
      <i aria-hidden="true" />
    </div>
  );
}

function DirectCallSplit({ children, panel }: { children: ReactNode; panel: RefObject<HTMLDivElement> }) {
  useLayoutEffect(() => {
    const element = panel.current;
    const layout = element?.parentElement;
    if (!element || !layout) return;
    const sync = () => layout.style.setProperty('--direct-call-overlap', element.offsetHeight + 'px');
    const size = new ResizeObserver(sync);
    size.observe(element);
    sync();
    return () => {
      size.disconnect();
      layout.style.removeProperty('--direct-call-overlap');
    };
  }, [panel]);
  return <div ref={panel} className="direct-call-half">{children}</div>;
}

function DirectChatIntro({ direct, showDelete, notify, onDelete, avatarRef }: {
  direct: DirectChat; showDelete: boolean; notify: AppState['notify']; onDelete: () => void;
  avatarRef?: (avatar: HTMLSpanElement | null) => void;
}) {
  const { friends, friendsError, refreshFriends, addFriend, removeFriend, setBlocked } = useDirectChats();
  const { room, user, commonServers, blockedByMe } = direct;
  const peer = user.username;
  const [busy, setBusy] = useState<'friend' | 'block'>();
  const isFriend = friends?.some((user) => user.username === peer);
  const run = async (action: 'friend' | 'block', change: () => Promise<void>) => {
    setBusy(action);
    try {
      await change();
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(undefined);
    }
  };
  const changeFriend = async () => {
    if (!friends) return refreshFriends();
    if (!isFriend) return addFriend(peer, notify);
    await removeFriend(peer);
    notify(t('Пользователь удалён из друзей'), 'success');
  };
  return <section className="direct-chat-intro">
    <div className="join-message-card">
      <span ref={avatarRef} className="direct-intro-avatar">
        <Avatar name={peer} size={72} fallbackAvatar={user.avatar ?? undefined} />
      </span>
      <h2 className="join-message-title">{t('Это начало вашего общения с {0}', { 0: user.displayName })}</h2>
      <span className="join-message-handle">{handleOf(peer)}</span>
      {commonServers !== undefined && <span className="join-message-count">{t('Общие серверы · {0}', { 0: commonServers })}</span>}
      <div className="direct-chat-intro-actions">
        <button type="button" className={'btn ' + (isFriend ? 'btn-secondary' : 'btn-primary')}
          disabled={!!busy || (!friends && !friendsError)} onClick={() => void run('friend', changeFriend)}>
          <Icon name={isFriend ? 'user-x' : !friends && friendsError ? 'refresh' : 'user-plus'} />
          <span>{isFriend ? t('Удалить из друзей') : !friends && friendsError ? t('Повторить') : t('Добавить в друзья')}</span>
        </button>
        <button type="button" className="btn btn-secondary" disabled={!!busy}
          onClick={() => void run('block', () => setBlocked(room, !blockedByMe))}>
          <Icon name={blockedByMe ? 'shield' : 'block'} />
          <span>{blockedByMe ? t('Разблокировать') : t('Заблокировать')}</span>
        </button>
        {showDelete && <button type="button" className="btn btn-danger-solid" onClick={onDelete}>
          <Icon name="trash" /><span>{t('Удалить чат')}</span>
        </button>}
      </div>
    </div>
  </section>;
}

function playDirectAvatarEntry(button: HTMLButtonElement) {
  const face = button.querySelector<HTMLElement>('.avatar');
  if (!face || button.matches('[data-avatar-docked], [data-avatar-flying]')) return;
  const screen = button.closest('.m-full');
  const stage = screen?.closest('.m-stage');
  const list = screen?.querySelector('.chat-scroll');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  button.setAttribute('data-avatar-entering', '');
  const animation = face.animate(
    [
      { opacity: 0, transform: reduced ? 'scale(.9)' : 'scale(.6)', easing: 'cubic-bezier(.2, .8, .2, 1)' },
      { opacity: 1, transform: reduced ? 'scale(1.04)' : 'scale(1.5)', offset: .6, easing: 'ease-in-out' },
      { opacity: 1, transform: reduced ? 'scale(.99)' : 'scale(.94)', offset: .82, easing: 'ease-out' },
      { opacity: 1, transform: 'scale(1)' },
    ],
    { duration: reduced ? 240 : 360, fill: 'both' },
  );
  animation.pause();
  animation.currentTime = 0;
  let frame = 0;
  const docking = new MutationObserver(() => {
    if (button.hasAttribute('data-avatar-docked')) stop();
  });
  const stop = () => {
    cancelAnimationFrame(frame);
    animation.cancel();
    docking.disconnect();
    button.removeAttribute('data-avatar-entering');
  };
  const start = () => {
    if (button.hasAttribute('data-avatar-docked') || screen?.classList.contains('out')) {
      stop();
    } else if ((list?.isConnected && list.hasAttribute('data-wait')) ||
      (screen && stage && Math.abs(screen.getBoundingClientRect().left - stage.getBoundingClientRect().left) > 4)) {
      frame = requestAnimationFrame(start);
    } else {
      animation.play();
    }
  };
  animation.onfinish = stop;
  docking.observe(button, { attributes: true, attributeFilter: ['data-avatar-docked'] });
  frame = requestAnimationFrame(start);
  return stop;
}

function linkDirectIntroAvatar(button: HTMLButtonElement, intro: HTMLSpanElement) {
  const list = intro.closest<HTMLElement>('.chat-scroll');
  const card = intro.closest<HTMLElement>('.join-message-card');
  const face = button.querySelector<HTMLElement>('.avatar');
  if (!list || !card || !face) return;
  const screen = button.closest('.m-full');
  const stage = screen?.closest('.m-stage');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let frame = 0;
  let flight = 0;
  let ready = false;
  let docked = false;
  const revealAvatar = () => {
    intro.toggleAttribute('data-avatar-linked', !docked);
    button.removeAttribute('data-avatar-flying');
    face.style.removeProperty('transform');
    face.style.removeProperty('opacity');
  };
  const sync = () => {
    if (ready && button.hasAttribute('data-avatar-entering')) {
      schedule();
      return;
    }
    const viewport = list.getBoundingClientRect();
    const top = viewport.top;
    const cardTop = card.getBoundingClientRect().top;
    const waiting = list.hasAttribute('data-wait');
    const next = !waiting && cardTop >= top - .5 && intro.getBoundingClientRect().top < viewport.bottom;
    if (docked === next) return;
    if (!ready) {
      docked = next;
      button.toggleAttribute('data-avatar-docked', docked);
      revealAvatar();
      return;
    }
    const from = (flight || !docked ? face : intro).getBoundingClientRect();
    const base = button.getBoundingClientRect();
    const fromY = docked && !flight
      ? Math.max(top - from.height, Math.min(from.top, viewport.bottom - from.height))
      : from.top;
    cancelAnimationFrame(flight);
    flight = 0;
    docked = next;
    button.toggleAttribute('data-avatar-docked', docked);
    if (waiting || !base.width || screen?.classList.contains('out')) {
      revealAvatar();
      return;
    }

    // Keep the flying avatar above the chat while the card can still scroll.
    button.setAttribute('data-avatar-flying', '');
    intro.setAttribute('data-avatar-linked', '');
    const fade = reduceMotion.matches;
    const duration = fade ? 160 : 240;
    const opacity = fade ? Number(face.style.opacity || 1) : 1;
    const dx = from.left - base.left;
    const dy = fromY - base.top;
    const started = performance.now();
    const move = (now: number) => {
      const progress = Math.max(0, Math.min(1, (now - started) / duration));
      if (progress === 1) {
        flight = 0;
        revealAvatar();
        return;
      }
      const ratio = fade ? Number(progress >= .5) : 1 - (1 - progress) ** 3;
      const base = button.getBoundingClientRect();
      const end = next ? intro.getBoundingClientRect() : base;
      const x = dx * (1 - ratio) + (end.left - base.left) * ratio;
      const y = dy * (1 - ratio) + (end.top - base.top) * ratio;
      const scale = (from.width + (end.width - from.width) * ratio) / base.width;
      face.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
      if (fade) face.style.opacity = String(progress < .5 ? opacity * (1 - 2 * progress) : 2 * progress - 1);
      flight = requestAnimationFrame(move);
    };
    move(started);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      if (!ready) {
        // Resolve the opening position before allowing scroll to animate between the two avatars.
        sync();
        if (list.hasAttribute('data-wait')) return;
        if ((!docked && button.hasAttribute('data-avatar-entering')) ||
          (screen && stage && screen.getBoundingClientRect().left - stage.getBoundingClientRect().left > 28)) {
          schedule();
          return;
        }
        ready = true;
      }
      sync();
    });
  };
  revealAvatar();
  sync();
  const firstPaint = requestAnimationFrame(schedule);
  const resize = new ResizeObserver(schedule);
  resize.observe(list);
  resize.observe(card);
  const placement = new MutationObserver(schedule);
  placement.observe(list, { attributes: true, attributeFilter: ['data-wait'] });
  screen?.addEventListener('animationend', schedule);
  list.addEventListener('scroll', sync, { passive: true });
  return () => {
    cancelAnimationFrame(firstPaint);
    cancelAnimationFrame(frame);
    cancelAnimationFrame(flight);
    resize.disconnect();
    placement.disconnect();
    screen?.removeEventListener('animationend', schedule);
    list.removeEventListener('scroll', sync);
    revealAvatar();
    delete intro.dataset.avatarLinked;
    delete button.dataset.avatarDocked;
  };
}

function PeerConversation({ app, direct, mobile, onBack, screen, covered }: {
  app: AppState; direct: DirectChat; mobile?: boolean; onBack: () => void; screen?: DirectScreen; covered?: boolean;
}) {
  const { room, user } = direct;
  const chat = useChat(room, app.name);
  const [info, setInfo] = useState(false);
  const [returningFromProfile, setReturningFromProfile] = useState(false);
  const mobileChatScreen = useRef<HTMLElement>(null);
  const headerAvatar = useRef<HTMLButtonElement>(null);
  const [introAvatar, setIntroAvatar] = useState<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!mobile || !info) return;
    const opened = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== room) return;
      if (mobileChatScreen.current) setReturningFromProfile(true);
      else setInfo(false);
    };
    window.addEventListener(DIRECT_CHAT_OPENED, opened);
    return () => window.removeEventListener(DIRECT_CHAT_OPENED, opened);
  }, [mobile, room, info]);
  const enteringOverProfile = returningFromProfile || !!screen?.entering;
  const onEntered = screen?.onEntered;
  useLayoutEffect(() => {
    const node = mobileChatScreen.current;
    if (!enteringOverProfile || !node) return;
    // The header and its shade travel with the chat during this forward transition.
    node.dataset.settled = '';
    const duration = Number.parseFloat(getComputedStyle(node).getPropertyValue('--screen-enter')) || 160;
    const timing = { duration, easing: 'ease-out', fill: 'both' } as const;
    const animation = node.animate([{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }], timing);
    // Fade the covered surfaces as the glass chat enters, so they cannot flash through it at the end.
    const sources = Array.from(node.parentElement?.querySelectorAll<HTMLElement>(':scope > :is(.m-slide, .m-under, .member-card.sheet, .member-sheet-backdrop)') ?? [])
      .filter((source) => source !== node && !source.classList.contains('m-direct-enter'));
    const fades = sources.map((source) => source.animate([{ opacity: getComputedStyle(source).opacity }, { opacity: 0 }], timing));
    animation.onfinish = () => {
      setInfo(false);
      setReturningFromProfile(false);
      onEntered?.();
    };
    return () => {
      animation.onfinish = null;
      animation.cancel();
      fades.forEach((fade) => fade.cancel());
    };
  }, [enteringOverProfile, onEntered]);
  const profileKey = `oreol.direct.profile.${app.me.id}`;
  const [showProfile, setShowProfile] = useState(() => lsGet(profileKey) !== 'hidden');
  const callPanel = useRef<HTMLDivElement>(null);
  const profilePanel = useRef<HTMLElement>(null);
  const profileHighlight = useRef<Animation>();
  const toggleProfile = (open: boolean) => {
    lsSet(profileKey, open ? null : 'hidden');
    setShowProfile(open);
  };
  const peer = user.username;
  const title = user.displayName;
  const channel = { id: room, room, name: title, kind: 'text' } as const;
  const { callRooms, respond, setVisibleRoom, typingByRoom, startCall, endCall } = useDirectChats();
  const [deleteTarget, setDeleteTarget] = useState<RoomMenuTarget>();
  // The intro is rendered only after the oldest page has loaded.
  const showDelete = useMemo(() => chat.messages.length > 100 && chat.messages.filter((message) => !message.sys && !message.leaving).length > 100, [chat.messages]);
  const historyIntro = useMemo(() => <DirectChatIntro direct={direct} showDelete={showDelete} notify={app.notify}
    avatarRef={mobile ? setIntroAvatar : undefined}
    onDelete={() => setDeleteTarget({ room, x: 0, y: 0, deleteOnly: true })} />, [room, direct, mobile, showDelete, app.notify]);
  const call = callRooms[room];
  const callActivity = directCallActivity(call);
  const globalStatus = app.statusOf(peer);
  const status = callActivity && globalStatus === 'offline' ? 'online' : globalStatus;
  const voice = app.voiceWhere(peer);
  const activity = callActivity ?? (voice ? t('В голосовом · {0}', { 0: voice.name })
    : presenceLine(status, app.lastSeenOf(peer) || user.lastSeen));
  const presence = <span className="mc-activity"><i className={`status-${status}`} aria-hidden="true" /><span className="direct-presence-text">{activity}</span></span>;
  useLayoutEffect(() => {
    if (covered) return;
    setVisibleRoom(room);
    return () => setVisibleRoom((current) => current === room ? undefined : current);
  }, [covered, room, setVisibleRoom]);
  const typing = chat.typingUsers.includes(peer) || typingByRoom[room] === peer;
  const statusLine = <TypingLine users={typing ? [peer] : []} anonymous fallback={presence} />;
  const previewCallId = call?.state === 'incoming' || call?.state === 'available' ? call.id : undefined;
  const [roster, setRoster] = useState<{ id: string; peer?: RosterEntry }>();
  useEffect(() => {
    if (!previewCallId) return;
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const { participants } = await api<{ participants: RosterEntry[] }>(`/api/voice/direct-participants/${encodeURIComponent(room)}`);
        if (active) setRoster({ id: previewCallId, peer: participants.find((entry) => entry.identity === peer) });
      } catch {
        // Keep the last known indicators during a brief network interruption.
      } finally {
        if (active) timer = window.setTimeout(poll, 2500);
      }
    };
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [previewCallId, room, peer]);
  const waitingState = roster?.id === call?.id ? roster?.peer : undefined;
  const here = Boolean(call);
  const [peerTileVisible, setPeerTileVisible] = useState(false);
  const showCallTitle = here && peerTileVisible;
  useLayoutEffect(() => {
    if (mobile && !here && headerAvatar.current && introAvatar) return linkDirectIntroAvatar(headerAvatar.current, introAvatar);
  }, [mobile, introAvatar, here]);
  useLayoutEffect(() => {
    if (mobile && !showCallTitle && !covered && headerAvatar.current) return playDirectAvatarEntry(headerAvatar.current);
  }, [mobile, showCallTitle, covered]);
  const peerInCall = call && app.voice.server === call.id && app.voice.state === 'connected'
    ? app.voice.peers.some((participant) => !participant.isLocal && participant.identity === peer)
    : Boolean(previewCallId && waitingState);
  const callTitle = t('Звонок с {0}', { 0: title });
  const connected = call && app.voice.server === call.id && app.voice.state === 'connected';
  const connecting = call && app.voice.server === call.id && app.voice.state === 'connecting';
  const toggleAttachments = () => setInfo((open) => !open);
  const chatHeader = <button type="button" className="main-head-title" aria-haspopup="dialog"
    aria-expanded={info} onClick={toggleAttachments}>
    {here && <Icon name="chats" className="head-ico" />}
    <div className="direct-chat-title">
      <div className="title">{here ? t('Чат с {0}', { 0: title }) : title}</div>
      {!here && <div className="sub">{statusLine}</div>}
    </div>
    <Icon name="chevron-down" size={16} className="chev" />
  </button>;
  const headerCallDisabled = !!direct.messagingBlocked || here || app.voice.state !== 'idle';
  const stage = here && <DirectCallSplit panel={callPanel}><div className={'direct-call-stage ' + (mobile ? 'm-voice' : 'stage')}>
    {call && <VoiceStage app={app} mobile={mobile} direct typingPeer={peerInCall && typing ? peer : undefined}
      trackedPeer={mobile ? peer : undefined} onPeerTileChange={mobile ? setPeerTileVisible : undefined}
      ringingPeer={call.state === 'outgoing' ? peer : undefined}
      ringStartedAt={call.ringStartedAt}
      onPersonClick={(person) => {
        if (mobile) {
          if (person.isLocal) screen?.openAccount();
          else setInfo(true);
        } else if (!showProfile) {
          toggleProfile(true);
        } else if (profilePanel.current) {
          profileHighlight.current?.cancel();
          const panel = profilePanel.current;
          const background = getComputedStyle(panel).backgroundColor;
          profileHighlight.current = panel.animate([
            { backgroundColor: `color-mix(in srgb, var(--accent-cyan) 22%, ${background})` },
            { backgroundColor: background },
          ], { duration: 650, easing: 'ease-out' });
        }
      }}
      waitingPeer={call.state !== 'outgoing' ? {
        identity: peer, isLocal: false, speaking: false, micMuted: waitingState?.isMuted ?? false,
        deafened: !!waitingState?.deafened, camOn: waitingState?.camera, screenOn: waitingState?.screen, mobile: waitingState?.mobile,
      } : undefined}
      previewControls={call.state === 'incoming' ? <div className="controls direct-call-incoming-controls">
        <IncomingCallButtons onDecline={() => void respond(call, false)} onAccept={() => void respond(call, true)} />
      </div> : call.state === 'available' ? <div className="direct-call-join-slot">
        <button className="btn btn-primary" onClick={() => void startCall(peer)}><Icon name="phone" />{t('Подключиться')}</button>
      </div> : app.voice.server !== call.id ? <div className="direct-call-join-slot">
        <button className="btn btn-secondary" onClick={endCall}><Icon name="phone-off" />{t('Отмена')}</button>
      </div> : undefined} />}
  </div>{mobile && <DirectCallDivider panel={callPanel} mobile />}</DirectCallSplit>;
  const body = <ChatBody app={app} chat={chat} compact={mobile} directPeer={peer} channel={channel}
    messagingBlocked={direct.messagingBlocked}
    historyIntro={historyIntro}
    splitHeader={!mobile && here ? <>{chatHeader}<DirectCallDivider panel={callPanel} /></> : undefined} />;
  const deleteDialog = deleteTarget && <RoomListMenu target={deleteTarget} close={() => setDeleteTarget(undefined)}
    removed={onBack} onError={(message) => app.notify(message, 'error')} />;
  if (mobile) {
    const conversation = <>
      <Head icon={showCallTitle ? 'voice' : undefined} title={showCallTitle ? callTitle : title}
        sub={showCallTitle ? undefined : statusLine} onTitle={showCallTitle ? undefined : () => setInfo(true)} onBack={onBack}
        backBadge={<DirectUnreadBadge excludeRoom={room} />}
        trailingAction={(
          <button ref={headerAvatar} type="button" className="direct-head-avatar" hidden={showCallTitle} title={t('Профиль')}
            aria-label={t('Профиль')} aria-haspopup="dialog" aria-expanded={info} onClick={() => setInfo(true)}>
            <Avatar name={peer} size={52} fallbackAvatar={user.avatar ?? undefined} />
          </button>
        )} />
      {stage}
      {body}
    </>;
    const dismiss = () => setInfo(false);
    return <>
      {deleteDialog}
      {screen ? <main ref={mobileChatScreen} className={screen.chat + (here ? ' with-direct-call' : '') + (returningFromProfile ? ' m-direct-enter' : '')} {...(info && !returningFromProfile ? { inert: '' } : {})}>{conversation}</main> : conversation}
      {info && <ChatInfo app={app} chat={chat} channel={channel} directPeer={peer} full hideProfileActions={here} screen={screen?.info ?? ''}
        friendAction={(close) => <FriendMenuItem app={app} peer={peer} close={close} />}
        onClose={() => screen ? screen.closeInfo(dismiss) : dismiss()} />}
    </>;
  }
  return <>
    {deleteDialog}
    <section className={'main glass' + (here ? ' with-direct-call' : '')}>
      <div className={'main-head' + (here ? ' direct-call-head' : '')}>
        {here ? <>
          <Icon name="voice" />
          <div className="direct-chat-title">
            <div className="title">{callTitle}</div>
            {connected && <div className="sub">
              <i className={`live-dot q-${app.voice.quality}`} aria-hidden="true" />
              {t('Подключено')}<Elapsed from={call?.startedAt ?? null} prefix=" · " />
            </div>}
            {connecting && <div className="sub">{t('Подключение…')}</div>}
          </div>
        </> : chatHeader}
        <ChatHeaderActions app={app} chat={chat} channel={channel} onSearch={() => setInfo(false)}
          leading={!showProfile && <button type="button" className="icon-btn direct-header-call" title={t('Позвонить')} aria-label={t('Позвонить')}
            disabled={headerCallDisabled} onClick={headerCallDisabled ? undefined : () => void startCall(peer)}>
            <Icon name="phone" />
          </button>}>
          <button type="button" className={'icon-btn' + (showProfile ? '' : ' active')} aria-expanded={showProfile}
            title={showProfile ? t('Скрыть профиль') : t('Показать профиль')} onClick={() => toggleProfile(!showProfile)}>
            <StrikeIcon name="user" off={!showProfile} />
          </button>
        </ChatHeaderActions>
      </div>
      {stage}
      {body}
      {info && <ChatInfo app={app} chat={chat} channel={channel} onClose={() => setInfo(false)} />}
    </section>
    <aside ref={profilePanel} className="members glass direct-profile sliding-panel" aria-hidden={!showProfile} {...(!showProfile ? { inert: '' } : {})} aria-label={t('Профиль')}>
      <div className="members-head"><b>{t('Профиль')}</b></div>
      <div className="direct-profile-scroll">
        <Banner name={peer} />
        <ProfileDetails app={app} name={peer} direct callDisabled={!!direct.messagingBlocked || call?.state === 'incoming' || call?.state === 'available'}
          notificationAction={<ChatNotificationsAction app={app} room={room} tile />} />
      </div>
    </aside>
  </>;
}

const INVITE_FRIENDS = 'oreol:invite-friends';
export function inviteFriends(serverId: string) {
  window.dispatchEvent(new CustomEvent(INVITE_FRIENDS, { detail: serverId }));
}

export function InviteFriendsHost({ app }: { app: AppState }) {
  const [serverId, setServerId] = useState<string>();
  const { refresh } = useDirectChats();
  useEffect(() => {
    const show = (event: Event) => {
      refresh();
      setServerId((event as CustomEvent<string>).detail);
    };
    window.addEventListener(INVITE_FRIENDS, show);
    return () => window.removeEventListener(INVITE_FRIENDS, show);
  }, [refresh]);
  if (!app.servers.some((s) => s.id === serverId && s.private === false) || !serverId) return null;
  return <InviteFriends key={serverId} serverId={serverId} close={() => setServerId(undefined)} />;
}

function InviteFriends({ serverId, close }: { serverId: string; close: () => void }) {
  const { chats, error, refresh } = useDirectChats();
  const [statuses, setStatuses] = useState<Record<string, 'sending' | 'sent'>>({});
  const [failure, setFailure] = useState('');
  const inFlight = useRef(new Set<string>());
  const send = async (room: string) => {
    if (inFlight.current.has(room) || statuses[room] === 'sent') return;
    inFlight.current.add(room);
    setFailure('');
    setStatuses((current) => ({ ...current, [room]: 'sending' }));
    try {
      await api(`/api/servers/${encodeURIComponent(serverId)}/invite-friend/${encodeURIComponent(room)}`, { method: 'POST' });
      setStatuses((current) => ({ ...current, [room]: 'sent' }));
    } catch (err) {
      setFailure((err as Error).message);
      setStatuses(({ [room]: _, ...remaining }) => remaining);
    } finally {
      inFlight.current.delete(room);
    }
  };
  return <ChatModal title={t('Пригласить друзей')} onClose={close}>
    {(error || failure) && <p className="chat-modal-text" role="alert">{failure || error}</p>}
    {error && <div className="chat-modal-actions"><button className="btn btn-secondary" onClick={refresh}>{t('Повторить')}</button></div>}
    {!error && chats.length === 0 && <p className="chat-modal-text">{t('Личных сообщений пока нет')}</p>}
    <div className="fwd-list">
      {chats.map(({ room, user }) => {
        const sent = statuses[room] === 'sent';
        const label = sent ? t('Приглашение отправлено') : t('Отправить приглашение');
        return <div key={room} className="fwd-item">
          <Avatar name={user.username} size={34} />
          <span className="fwd-text"><b>{user.displayName}</b><span>@{user.username}</span></span>
          <button className="icon-btn" type="button" aria-label={label} title={label} disabled={!!statuses[room]}
            aria-busy={statuses[room] === 'sending'} onClick={() => void send(room)}>
            <Icon name={sent ? 'check' : 'mail'} className={sent ? 'invite-action-check' : undefined} />
          </button>
        </div>;
      })}
    </div>
  </ChatModal>;
}

