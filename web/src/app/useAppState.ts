import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CHAT_SEND_ERROR, useChat } from '../features/chat/useChat';
import { IS_MOBILE_DEVICE, savedVoice, useVoice, useVoiceRoster, voiceBadgeCount, type Roster, type RosterEntry, type VoicePeer } from '../features/voice/useVoice';
import { api, putUser, putUsers, refreshUsers, type Me, type Member } from '../shared/api';
import type { Channel, Server, ServerId, ServerMemberCounts, Status } from '../shared/model';
import { OWNER_ROLE_COLOR, SERVER_MEMBERSHIPS, SERVER_MEMBER_REMOVED, SERVER_NICKNAME_CHANGED, SERVER_TIMEOUT, type ServerMemberRemoved, type ServerNicknameChange, type ServerTimeout } from '../shared/model';
import type { ToastKind } from '../shared/ui/Toast';
import { t } from '../shared/i18n';
import { useServerUnread } from '../features/servers/serverUnread';

export type Theme = 'dark' | 'light';
export type ThemePref = 'system' | Theme;

const SYSTEM_LIGHT = '(prefers-color-scheme: light)';
export const systemTheme = (): Theme => (window.matchMedia(SYSTEM_LIGHT).matches ? 'light' : 'dark');

export function useSystemTheme() {
  const [t, setT] = useState<Theme>(systemTheme);
  useEffect(() => {
    const mq = window.matchMedia(SYSTEM_LIGHT);
    // iOS flips the scheme of a page going to the background to snapshot it for the app switcher in both looks, and
    // the page may still count as visible then; following that flashed the other theme on return. A change is applied
    // only once it has held for a while on a visible page.
    let timer = 0;
    const on = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => !document.hidden && setT(mq.matches ? 'light' : 'dark'), 700);
    };
    mq.addEventListener('change', on);
    document.addEventListener('visibilitychange', on);
    return () => {
      window.clearTimeout(timer);
      mq.removeEventListener('change', on);
      document.removeEventListener('visibilitychange', on);
    };
  }, []);
  return t;
}

/** Theme or transparency change: enable surface transitions for half a second so blurred panels do not jump. */
export function animateSurfaces() {
  const html = document.documentElement;
  // The View Transition reveal animates theme changes itself; extra transitions on top caused a second flash.
  if (html.dataset.vt) return;
  html.classList.add('glass-anim');
  window.clearTimeout(Number(html.dataset.glassAnimT));
  html.dataset.glassAnimT = String(window.setTimeout(() => html.classList.remove('glass-anim'), 560));
}

export const LS_NAME = 'oreol.name';
export const LS_THEME = 'oreol.theme';
const LS_GLASS = 'oreol.glassChat';
const LS_GLASS_VOICE = 'oreol.glassVoice';
const LS_GLASS_UI = 'oreol.glassUi';
const LS_PATTERN = 'oreol.chatPattern';
const LS_LIVE_BG = 'oreol.liveBg';
const LS_GLOWS = 'oreol.bgGlows';
const LS_IN_APP_ALERTS = 'oreol.inAppAlerts';
export const LS_SERVER = 'oreol.server';
export type InitialMembers = { serverId: string; members: Member[] };
/** Last text channel opened on each server (key "server:text", value its room), so entering a server reopens it. */
const LS_PICK = 'oreol.lastChannel';
const readPick = (): Record<string, string> => {
  try {
    const v = JSON.parse(lsGet(LS_PICK) || '{}');
    return v && typeof v === 'object' ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
};
const LS_STATUS = 'oreol.status';

export function lsGet(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function lsSet(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

export function useIsMobile(maxWidth = 768) {
  // A phone in landscape is still mobile: wide enough for desktop, but short and touch-only.
  const q = `(max-width: ${maxWidth}px), (pointer: coarse) and (max-height: 520px)`;
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return m;
}

export function useAppState(
  me: Me,
  servers: Server[],
  setMe: (u: Me) => void,
  logout: () => void,
  theme: Theme,
  themePref: ThemePref,
  setTheme: (t: ThemePref) => void,
  show: (text: string, kind?: ToastKind) => void,
  initialMembers?: InitialMembers,
) {
  const name = me.username;
  useEffect(() => {
    putUser(me);
    void refreshUsers();
    const id = window.setInterval(() => void refreshUsers(), 30000);
    return () => window.clearInterval(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const updateMe = (u: Me) => {
    setMe(u);
    putUser(u);
  };
  const [inAppAlerts, setInAppAlertsState] = useState(() => lsGet(LS_IN_APP_ALERTS) !== '0');
  const setInAppAlerts = (on: boolean) => {
    setInAppAlertsState(on);
    lsSet(LS_IN_APP_ALERTS, on ? '1' : '0');
  };
  const [glassUi, setGlassUiState] = useState(() => lsGet(LS_GLASS_UI) === '1');
  const setGlassUi = (v: boolean) => {
    setGlassUiState(v);
    lsSet(LS_GLASS_UI, v ? '1' : '0');
  };
  const [glassChatPref, setGlassChatState] = useState(() => lsGet(LS_GLASS) === '1');
  const setGlassChat = (v: boolean) => {
    setGlassChatState(v);
    lsSet(LS_GLASS, v ? '1' : '0');
  };
  const [glassVoicePref, setGlassVoiceState] = useState(() => lsGet(LS_GLASS_VOICE) === '1');
  const setGlassVoice = (v: boolean) => {
    setGlassVoiceState(v);
    lsSet(LS_GLASS_VOICE, v ? '1' : '0');
  };
  const [chatPattern, setChatPatternState] = useState(() => lsGet(LS_PATTERN) !== '0');
  const setChatPattern = (v: boolean) => {
    setChatPatternState(v);
    lsSet(LS_PATTERN, v ? '1' : '0');
  };
  const [liveBg, setLiveBgState] = useState(() => lsGet(LS_LIVE_BG) !== '0');
  const setLiveBg = (v: boolean) => {
    setLiveBgState(v);
    lsSet(LS_LIVE_BG, v ? '1' : '0');
  };
  const [bgGlowsPref, setBgGlowsState] = useState(() => lsGet(LS_GLOWS) === '1');
  const setBgGlows = (v: boolean) => {
    setBgGlowsState(v);
    lsSet(LS_GLOWS, v ? '1' : '0');
  };
  const bgGlows = liveBg && bgGlowsPref;
  const glassChat = glassUi && glassChatPref;
  const glassVoice = glassUi && glassVoicePref;
  useEffect(() => {
    const d = document.documentElement.dataset;
    const next = glassUi ? 'on' : 'off';
    if (d.glass && d.glass !== next) animateSurfaces();
    d.glass = next;
    d.pattern = chatPattern ? 'on' : 'off';
    const bg = liveBg ? 'on' : 'off';
    // While the backdrop toggles, the glows do not animate on their own: each SVG frame recomputes the torus blur
    // and the backdrop flickered on phones. They fade with the whole layer instead.
    if (d.backdrop && d.backdrop !== bg) {
      d.bgSwitch = '';
      window.clearTimeout(Number(d.bgSwitchT));
      d.bgSwitchT = String(window.setTimeout(() => delete document.documentElement.dataset.bgSwitch, 700));
    }
    d.backdrop = bg;
    d.glows = bgGlows ? 'on' : 'off';
  }, [glassUi, chatPattern, liveBg, bgGlows]);
  const serverById = useCallback((id: string | null | undefined) => servers.find((s) => s.id === id), [servers]);
  const emptyServer: Server = { id: '', name: '', short: '', about: '', gradient: '', channels: [], categories: [] };
  const [serverId, setServerIdState] = useState<ServerId>(() => (serverById(initialMembers?.serverId) ?? serverById(lsGet(LS_SERVER)) ?? servers[0] ?? emptyServer).id);
  const setServerId = (id: ServerId) => {
    setServerIdState(id);
    lsSet(LS_SERVER, id);
  };
  const server = serverById(serverId) ?? servers[0] ?? emptyServer;
  useEffect(() => {
    if (serverId === server.id) return;
    setServerIdState(server.id);
    lsSet(LS_SERVER, server.id);
  }, [serverId, server.id]);
  const serverOf = useCallback((room: string) => servers.find((s) => s.channels.some((c) => c.room === room)), [servers]);
  // Both chat sockets follow the channel last opened on each server, per kind (key "server:kind", value its room).
  const [pick, setPick] = useState<Record<string, string>>(readPick);
  useEffect(() => {
    const texts = Object.fromEntries(Object.entries(pick).filter(([k]) => k.endsWith(':text')));
    lsSet(LS_PICK, Object.keys(texts).length ? JSON.stringify(texts) : null);
  }, [pick]);
  const pickChannel = useCallback(
    (c: Channel) => {
      const srv = serverOf(c.room);
      if (!srv) return;
      const key = `${srv.id}:${c.kind}`;
      setPick((p) => (p[key] === c.room ? p : { ...p, [key]: c.room }));
    },
    [serverOf],
  );
  const pickMovedChannel = useCallback((serverId: string, room: string) => {
    const channel = serverById(serverId)?.channels.find((entry) => entry.room === room);
    if (channel) pickChannel(channel);
  }, [serverById, pickChannel]);
  const voice = useVoice(name, pickMovedChannel);
  const texts = server.channels.filter((c) => c.kind === 'text');
  const voices = server.channels.filter((c) => c.kind === 'voice');
  const textChannel = texts.find((c) => c.room === pick[`${server.id}:text`]) ?? texts.find((c) => c.base) ?? texts[0] ?? null;
  const voiceChannel =
    voices.find((c) => c.room === pick[`${server.id}:voice`]) ?? voices.find((c) => c.room === voice.channel) ?? voices.find((c) => c.base) ?? voices[0] ?? null;
  const [status, setStatusState] = useState<Status>(me.status ?? 'online');
  const statusBeforeDnd = useRef<Exclude<Status, 'dnd'>>('online');
  useEffect(() => lsSet(LS_STATUS, null), []);
  const general = useChat(textChannel?.room ?? null, name);
  const lobby = useChat(voice.state === 'connected' && !voice.server?.startsWith('call-') ? voice.channel : voiceChannel?.room ?? null, name);
  const { servers: serverUnread, rooms: roomUnread } = useServerUnread(name, serverId, general.myRead, lobby.myRead);
  const [statuses, setPresence] = useState<Record<string, Status>>({});
  const [serverMemberCounts, setServerMemberCounts] = useState<ServerMemberCounts>({});
  // Who went offline while we watched: their last visit is now, until the member list reloads.
  const prevStatuses = useRef(statuses);
  const [seenNow, setSeenNow] = useState<Record<string, string>>({});
  useEffect(() => {
    const gone = Object.keys(prevStatuses.current).filter((n) => !statuses[n]);
    prevStatuses.current = statuses;
    if (!gone.length) return;
    const at = new Date().toISOString();
    setSeenNow((s) => ({ ...s, ...Object.fromEntries(gone.map((n) => [n, at])) }));
  }, [statuses]);
  // Show the last known member list when switching servers, otherwise "n online" shows 0 for a moment.
  const [memberCache, setMemberCache] = useState<Record<string, Member[]>>(() => initialMembers
    ? { [initialMembers.serverId]: initialMembers.members } : {});
  const [chatTimeouts, setChatTimeouts] = useState<Record<string, number | null>>({});
  const bootMembers = useRef(initialMembers?.serverId);
  const memberRequests = useRef(new Set<string>());
  const memberRows = memberCache[serverId];
  const serverNames = useMemo(() => {
    const nicknames = new Map<string, string>();
    const colors = new Map<string, string>();
    for (const role of server.roles ?? []) {
      for (const username of role.members) {
        if (!colors.has(username)) colors.set(username, role.color);
      }
    }
    for (const member of memberRows ?? []) {
      nicknames.set(member.username, member.serverNickname ?? '');
      if (member.serverOwner) colors.set(member.username, OWNER_ROLE_COLOR);
    }
    if (server.ownerId === me.id) colors.set(name, OWNER_ROLE_COLOR);
    return { nicknames, colors };
  }, [memberRows, me.id, name, server.ownerId, server.roles]);
  const [nicknameServer, setNicknameServer] = useState<Server | null>(null);
  useEffect(() => {
    const update = (event: Event) => {
      const { serverId, username, nickname } = (event as CustomEvent<ServerNicknameChange>).detail;
      setMemberCache((cache) => {
        const rows = cache[serverId];
        if (!rows?.some((member) => member.username === username && member.serverNickname !== nickname)) return cache;
        return { ...cache, [serverId]: rows.map((member) => member.username === username ? { ...member, serverNickname: nickname } : member) };
      });
    };
    const remove = (event: Event) => {
      const { serverId, username } = (event as CustomEvent<ServerMemberRemoved>).detail;
      setMemberCache((cache) => {
        const rows = cache[serverId];
        if (!rows?.some((member) => member.username === username)) return cache;
        return { ...cache, [serverId]: rows.filter((member) => member.username !== username) };
      });
    };
    window.addEventListener(SERVER_NICKNAME_CHANGED, update);
    window.addEventListener(SERVER_MEMBER_REMOVED, remove);
    const snapshot = (event: Event) => setChatTimeouts((event as CustomEvent<{ timeouts: typeof chatTimeouts }>).detail.timeouts);
    const timeout = (event: Event) => {
      const { serverId, username, timeoutUntil } = (event as CustomEvent<ServerTimeout>).detail;
      if (username === name) setChatTimeouts((previous) => ({ ...previous, [serverId]: timeoutUntil }));
      setMemberCache((cache) => {
        const rows = cache[serverId];
        if (!rows) return cache;
        return { ...cache, [serverId]: rows.map((row) => row.username === username ? { ...row, timeoutUntil } : row) };
      });
    };
    window.addEventListener(SERVER_MEMBERSHIPS, snapshot);
    window.addEventListener(SERVER_TIMEOUT, timeout);
    return () => {
      window.removeEventListener(SERVER_NICKNAME_CHANGED, update);
      window.removeEventListener(SERVER_MEMBER_REMOVED, remove);
      window.removeEventListener(SERVER_MEMBERSHIPS, snapshot);
      window.removeEventListener(SERVER_TIMEOUT, timeout);
    };
  }, [name]);
  const loadMembers = useCallback(async () => {
    if (memberRequests.current.has(serverId)) return;
    memberRequests.current.add(serverId);
    try {
      const r = await api<{ members: Member[] }>(`/api/servers/${encodeURIComponent(serverId)}/members`);
      putUsers(r.members);
      setMemberCache((cache) => ({ ...cache, [serverId]: r.members }));
    } catch {
      /* ignore */
    } finally {
      memberRequests.current.delete(serverId);
    }
  }, [serverId]);
  useEffect(() => {
    if (serverId && bootMembers.current !== serverId) void loadMembers();
    bootMembers.current = undefined;
    const id = window.setInterval(() => void loadMembers(), 30000);
    return () => window.clearInterval(id);
  }, [loadMembers, serverId]);
  const activeMemberTotal = serverMemberCounts[serverId]?.total;
  const cachedMemberTotal = memberRows?.length;
  useEffect(() => {
    if (activeMemberTotal !== undefined && cachedMemberTotal !== undefined && activeMemberTotal !== cachedMemberTotal) {
      void loadMembers();
    }
  }, [activeMemberTotal, cachedMemberTotal, loadMembers]);
  const statusOf = useCallback((n: string): Status => (n === name ? status : statuses[n] ?? 'offline'), [name, status, statuses]);
  const membersReady = memberRows !== undefined;
  /** In voice in the voice channel shown on this server (the one its voice screen and lobby chat show). */
  const inVoiceHere = voice.state !== 'idle' && !!voiceChannel && voice.channel === voiceChannel.room;
  // Right after leaving voice the server still lists us for a second; hide ourselves meanwhile,
  // otherwise our tile reappears and slides out again.
  const wasLive = useRef(false);
  const hideSelfUntil = useRef(0);
  if (wasLive.current && voice.state === 'idle') hideSelfUntil.current = Date.now() + 5000;
  if (voice.state === 'connecting') hideSelfUntil.current = 0;
  wasLive.current = voice.state === 'connected';
  const roster = useVoiceRoster(serverId);
  const lastLiveTimer = useRef<{ room: string; startedAt: number; hadOthers: boolean; roster: typeof roster } | null>(null);
  if (voice.state === 'connected' && voice.channel && voice.startedAt !== null) {
    lastLiveTimer.current = { room: voice.channel, startedAt: voice.startedAt, hadOthers: voice.peers.some((p) => !p.isLocal), roster };
  }
  const liveIn = (room: string) => voice.state === 'connected' && voice.channel === room;
  const hideSelf = hideSelfUntil.current > Date.now();
  const rosterIn = (room: string, rooms: Roster) => {
    const dropSelf = hideSelf || (voice.state !== 'idle' && voice.channel !== room);
    return (rooms[room] ?? NO_ENTRIES).filter((r) => !(dropSelf && r.identity === name));
  };
  /** LiveKit peers when we are in the room, otherwise peers from the server roster. */
  const usersIn = (room: string, rooms = roster): VoicePeer[] => {
    if (liveIn(room)) return voice.peers;
    // We are elsewhere (or just left): the roster may still list us here for a moment.
    const list: VoicePeer[] = rosterIn(room, rooms)
      .map((r) => ({ identity: r.identity, isLocal: r.identity === name, speaking: false, micMuted: r.isMuted, deafened: Boolean(r.deafened), serverMuted: r.serverMuted, serverDeafened: r.serverDeafened, camOn: Boolean(r.camera), screenOn: Boolean(r.screen), mobile: Boolean(r.mobile) }));
    // While connecting (e.g. after reload) show ourselves in the channel right away.
    if (voice.state === 'connecting' && voice.channel === room && !list.some((r) => r.identity === name))
      list.push({ identity: name, isLocal: true, speaking: false, micMuted: false, deafened: false, mobile: IS_MOBILE_DEVICE });
    return list;
  };
  // Voice presence is visible only to members of the server hosting that channel.
  const voiceMembers = useMemo(() => {
    const found = new Map<string, Channel>();
    for (const channel of server.channels) {
      if (channel.kind !== 'voice') continue;
      for (const peer of usersIn(channel.room)) found.set(peer.identity, channel);
    }
    return found;
  }, [server.channels, roster, voice.state, voice.channel, voice.peers, name, hideSelf]);
  const members = useMemo(() => (memberRows ?? []).map((m) => {
    const status = statusOf(m.username);
    return {
      ...m,
      status: status === 'offline' && voiceMembers.has(m.username) ? 'online' as const : status,
      lastSeen: seenNow[m.username] ?? m.lastSeen,
    };
  }), [memberRows, statusOf, seenNow, voiceMembers]);
  const lastSeenOf = useCallback((n: string) => seenNow[n] ?? (n === name ? me.lastSeen : members.find((m) => m.username === n)?.lastSeen) ?? null,
    [seenNow, name, me.lastSeen, members]);
  const membersOnline = members.filter((m) => m.status !== 'offline');
  const membersOffline = members.filter((m) => m.status === 'offline');
  const voiceStartedAt = (room: string, rooms = roster): number | null => {
    if (liveIn(room)) return voice.startedAt;
    const last = lastLiveTimer.current;
    // Keep the live timer visible while waiting for the roster after leaving a populated room.
    if (last?.room === room && last.hadOthers && last.roster === rooms) return last.startedAt;
    let start = Infinity;
    for (const peer of rosterIn(room, rooms)) {
      if (peer.startedAt) start = Math.min(start, peer.startedAt);
    }
    return Number.isFinite(start) ? start : null;
  };
  const joinVoice = (c?: Channel) => {
    const ch = c ?? voiceChannel;
    // A channel created a moment ago is not in the list yet: it belongs to the open server.
    const srv = ch && (serverOf(ch.room) ?? server);
    if (!ch || ch.kind !== 'voice' || !srv) return;
    pickChannel(ch);
    if (voice.state !== 'idle' && voice.channel === ch.room) return;
    void voice.join(srv.id, ch.room);
  };
  useEffect(() => {
    const sendFailed = (event: Event) => show((event as CustomEvent<string>).detail, 'error');
    window.addEventListener(CHAT_SEND_ERROR, sendFailed);
    return () => window.removeEventListener(CHAT_SEND_ERROR, sendFailed);
  }, [show]);
  useEffect(() => {
    const saved = savedVoice();
    const voices = serverById(saved?.server)?.channels.filter((c) => c.kind === 'voice') ?? [];
    const ch = saved?.channel ? voices.find((c) => c.room === saved.channel) : (voices.find((c) => c.base) ?? voices[0]);
    if (saved && ch) void voice.join(saved.server, ch.room, saved.startedAt);
    else if (saved) voice.leave();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const setStatus = (s: Status) => {
    const prev = status;
    if (s === 'dnd' && prev !== 'dnd') statusBeforeDnd.current = prev;
    setStatusState(s);
    setMe({ ...me, status: s });
    return api<{ status: Status; lastSeen: string | null }>('/api/status', { method: 'PUT', body: { status: s } }).then(({ lastSeen }) => {
      if (s === 'offline' && lastSeen) setSeenNow((seen) => ({ ...seen, [name]: lastSeen }));
    }).catch(() => {
      setStatusState(prev);
      show(t('Не удалось сменить статус'), 'error');
    });
  };
  const setDoNotDisturb = (on: boolean) => setStatus(on ? 'dnd' : statusBeforeDnd.current);

  useEffect(() => {
    if (voice.error) {
      show(voice.error, 'error');
      voice.clearError();
    }
  }, [voice.error, show, voice]);

  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  const everConnected = useRef(false);
  const [lost, setLost] = useState(false);
  // On phones the chat header shows the connection state itself, no banners or toasts.
  const phoneUi = useIsMobile();
  /** Phones drop the socket in the background and reconnect on return; that is not a lost connection. */
  const shownAt = useRef(Date.now());
  useEffect(() => {
    const vis = () => document.visibilityState === 'visible' && (shownAt.current = Date.now());
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  }, []);
  useEffect(() => {
    if (general.connected) {
      if (lost && !phoneUi) show(t('Соединение восстановлено'), 'success');
      everConnected.current = true;
      setLost(false);
      return;
    }
    if (!everConnected.current) return;
    // Short drops (channel switch, socket restart, returning to the app) are not shown.
    let id = 0;
    const check = () => {
      const fresh = Date.now() - shownAt.current < 5000;
      if (document.visibilityState === 'visible' && !fresh) setLost(true);
      else id = window.setTimeout(check, 1000);
    };
    id = window.setTimeout(check, 1500);
    return () => window.clearTimeout(id);
  }, [general.connected]); // eslint-disable-line react-hooks/exhaustive-deps
  const connBanner = !online
    ? t('Нет подключения к интернету')
    : lost && !phoneUi
      ? t('Нет связи с сервером, переподключаемся…')
      : voice.reconnecting
        ? t('Голосовой канал: переподключаемся…')
        : null;

  // The voice channel we are in was deleted (its call ends on the server too): leave it here as well.
  const voiceGone = !!voice.channel && !voice.server?.startsWith('call-') && !serverOf(voice.channel);
  useEffect(() => {
    if (voiceGone) voice.leave();
  }, [voiceGone]); // eslint-disable-line react-hooks/exhaustive-deps

  const voiceSourceOf = (room: string): 'live' | 'roster' => (liveIn(room) ? 'live' : 'roster');
  const voiceSource = voiceChannel ? voiceSourceOf(voiceChannel.room) : 'roster';
  const voiceUsers: VoicePeer[] = voiceChannel ? usersIn(voiceChannel.room) : NO_PEERS;
  /** The voice channel of this server someone is in, if any. */
  const voiceWhere = (who: string) => voiceMembers.get(who) ?? null;

  return {
    name,
    me,
    updateMe,
    logout: () => {
      voice.leave();
      logout();
    },
    theme,
    themePref,
    setTheme,
    inAppAlerts,
    setInAppAlerts,
    glassUi,
    setGlassUi,
    liveBg,
    setLiveBg,
    bgGlows,
    setBgGlows,
    glassChat,
    glassChatPref,
    setGlassChat,
    glassVoice,
    glassVoicePref,
    setGlassVoice,
    chatPattern,
    setChatPattern,
    status,
    setStatus,
    setDoNotDisturb,
    statusOf,
    setPresence,
    serverMemberCounts,
    setServerMemberCounts,
    voice,
    serverVoiceCount: voiceBadgeCount(server.id, roster, name, voice),
    servers,
    server,
    serverById,
    serverOfRoom: serverOf,
    serverId,
    serverUnread,
    roomUnread,
    setServerId,
    textChannel,
    pickChannel,
    voiceChannel,
    usersIn,
    voiceStartedAt,
    voiceSourceOf,
    voiceWhere,
    members,
    chatTimeouts,
    serverNicknames: serverNames.nicknames,
    serverNames,
    nicknameServer,
    setNicknameServer,
    membersOnline,
    lastSeenOf,
    membersReady,
    membersOffline,
    inVoiceHere,
    joinVoice,
    general,
    lobby,
    voiceUsers,
    voiceSource,
    notify: show,
    connBanner,
  };
}

export type AppState = ReturnType<typeof useAppState>;

const NO_ENTRIES: RosterEntry[] = [];
const NO_PEERS: VoicePeer[] = [];
