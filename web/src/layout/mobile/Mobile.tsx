import { DIRECT_CHAT_OPENED, DirectCallBadge, DirectChatList, DirectConversation, DirectUnreadBadge, useDirectChats } from '../../features/chat/DirectChats';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { markForward, markReturn, parseRoute, paths, useUrlSync } from '../../app/router';
import { lsGet, lsSet, type AppState } from '../../app/useAppState';
import { STATUS_ITEMS } from '../../features/account/AccountMenu';
import { presenceLine } from '../../features/account/status';
import { ChatBody, PinnedButton } from '../../features/chat/ChatBody';
import { useMessageTimeoutNotice } from '../../features/chat/messageTimeout';
import { ChatInfo, openChatSearch, useChatSearchActive } from '../../features/chat/ChatInfo';
import { serverMuteKey, setMuted, useMuted, useMutedRooms } from '../../features/notifications/mute';
import { TypingLine } from '../../features/chat/TypingLine';
import { MENTION_EVENT } from '../../features/chat/mentions';
import { chatUnread, serverUnreadCount, UnreadBadge } from '../../features/chat/unread';
import { MemberCard } from '../../features/members/MemberCard';
import { MemberRow } from '../../features/members/MemberRow';
import { EDIT_PROFILE_EVENT, openProfile, ProfileDetails, setProfileOpener } from '../../features/profile/profile';
import { ChannelList } from '../../features/servers/ChannelList';
import { Rail } from '../../features/servers/Rail';
import { ServerSettingsBody } from '../../features/settings/ServerSettings';
import { ServerHeader } from '../../features/servers/ServerHeader';
import { springNavigate, springPointerDown } from '../../shared/ui/press';
import { scrollEase, stopEase, stopNativeMomentum } from '../../shared/scroll';
import { UserSettingsBody } from '../../features/settings/UserSettings';
import { canOpenServerSection, isServerSection, isUserSection, serverSettingsNav, USER_NAV, serverSectionTitle, userSectionTitle, type ServerSection, type UserSection } from '../../features/settings/nav';
import { VoiceStage } from '../../features/voice/VoiceStage';
import { useVoiceServerRosters, voiceBadgeCount } from '../../features/voice/useVoice';
import { Elapsed } from '../../features/voice/VoiceStatus';
import { ChatsIcon, Icon, SlidersIcon, StrikeIcon, type IconName } from '../../shared/icons';
import { handleOf, type Channel, type ServerId } from '../../shared/model';
import { Avatar, Banner, BannerTop } from '../../shared/ui/Avatar';
import { useEdgeSpring } from '../../shared/ui/edgeSpring';
import { MobileCall, MobileCallPill, MobileIncomingCall, PILL_SPACE } from './MobileCall';
import { Head } from './MobileHead';
import { useServerSwipe } from './serverSwipe';
import { sortServers, useServerOrder } from '../../features/servers/serverOrder';
import { useStageSwipes } from './swipes';
import { useServerTransition } from './useServerTransition';
import { useJellyTabs, useSettled, useTabShadeClip } from './tabs';
import { t } from '../../shared/i18n';

type Tab = 'servers' | 'chats' | 'you';

function springItem(run: () => void) {
  return {
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => springPointerDown(e, e.currentTarget, .68),
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => springNavigate(e, run, .68),
  };
}

/** Screen slide duration (chat, voice, members, settings); matches the CSS animation. */
const SLIDE_MS = 220;
export const slideInMs = () => Math.min(160, Math.max(75, Math.round(window.innerWidth / 2.4)));
/** Pause after leaving the voice screen before the call widget comes in. */
const CALL_AFTER_VOICE_MS = 300;
const CALL_BEFORE_VOICE_MS = 220;

const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: 'servers', get label() { return t('Серверы'); }, icon: 'servers' },
  { id: 'chats', get label() { return t('Чаты'); }, icon: 'oreol' },
  { id: 'you', get label() { return t('Настройки'); }, icon: 'users' },
];

const SERVER_VIEW_KEY = 'oreol.mobileServerView';

export function initialMobileServerChannelsOpen() {
  const route = parseRoute(location.pathname);
  return route.name === 'server' || (route.name !== 'servers' && lsGet(SERVER_VIEW_KEY) === 'channels');
}

function ServerTabSwap({ open, icon = false }: { open: boolean; icon?: boolean }) {
  return <span className={'server-tab-swap' + (icon ? ' server-tab-icon' : '')} data-channels={open || undefined} aria-hidden="true">
    <span>{icon ? <Icon name="home" size={28} /> : t('Главная')}</span>
    <span>{icon ? <Icon name="servers" size={28} /> : t('Серверы')}</span>
  </span>;
}

const CHAT_MENU: { icon: IconName; label: string }[] = [
  { icon: 'pin', get label() { return t('Закреплённые'); } },
  { icon: 'bell', get label() { return t('Уведомления'); } },
  { icon: 'copy', get label() { return t('Копировать название'); } },
  { icon: 'check-double', get label() { return t('Пометить как прочитанное'); } },
];

/**
 * While hold is set the content does not re-render (React reuses the last result). Screens under another
 * server's voice opened from the widget keep showing their own server although the app is already on the voice one.
 */
const Hold = memo(
  function Hold({ children }: { hold: boolean; children: ReactNode }) {
    return <>{children}</>;
  },
  (_prev, next) => next.hold,
);

const LAND_QUERY = '(pointer: coarse) and (orientation: landscape) and (max-height: 520px)';
function useLandscape() {
  const [on, setOn] = useState(() => matchMedia(LAND_QUERY).matches);
  useEffect(() => {
    const mq = matchMedia(LAND_QUERY);
    const upd = () => setOn(mq.matches);
    mq.addEventListener('change', upd);
    return () => mq.removeEventListener('change', upd);
  }, []);
  return on;
}

/** true only if on holds longer than ms, so short reconnects do not flicker. */
function useLagged(on: boolean, ms: number) {
  const [v, setV] = useState(false);
  useEffect(() => {
    if (!on) return void setV(false);
    const id = window.setTimeout(() => setV(true), ms);
    return () => window.clearTimeout(id);
  }, [on, ms]);
  return v;
}

/** A settings page that springs under the finger even when it is too short to scroll. */
function SpringScroll(props: React.HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  useEdgeSpring(ref);
  return <div ref={ref} {...props} />;
}

export function Mobile({ app, onCreateServer }: { app: AppState; onCreateServer: () => void }) {
  const { selected: directChat, friendsOpen, call, callRooms, incoming, startCall, select: selectDirectChat } = useDirectChats();
  const stageRef = useRef<HTMLDivElement>(null);
  // The stage and its screens never scroll sideways; a focus or scroll into view could still shift them and the
  // screen then sat off by that much, with swipes measured from the wrong place.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const fix = (e: Event) => {
      const n = e.target as HTMLElement;
      if ((n === stage || n.parentElement === stage) && n.scrollLeft) n.scrollLeft = 0;
    };
    stage.addEventListener('scroll', fix, true);
    return () => stage.removeEventListener('scroll', fix, true);
  }, []);
  useTabShadeClip(stageRef);
  const [tab, setTab] = useState<Tab>('servers');
  const [serverChannelsOpen, setServerChannelsOpen] = useState(() => app.servers.length > 0 && initialMobileServerChannelsOpen());
  const serverTabLabel = serverChannelsOpen ? t('Серверы') : t('Главная');
  useEffect(() => {
    lsSet(SERVER_VIEW_KEY, serverChannelsOpen ? 'channels' : 'list');
  }, [serverChannelsOpen]);
  const showServerList = () => setServerChannelsOpen(false);
  const serverTransition = useServerTransition(serverChannelsOpen, tab === 'servers');
  const [directEntering, setDirectEntering] = useState(false);
  const [widgetRoom, setWidgetRoom] = useState<string>();
  const widgetBackPath = useRef<string>();
  // During the back swipe the lower screen renders again and appears under the sliding upper one.
  const [peek, setPeek] = useState(false);
  // The icon bounce plays only on tab taps, not when the tab bar reappears (leaving voice or chat).
  const [hop, setHop] = useState<Tab | null>(null);
  const hopTimer = useRef(0);
  const tabInTimer = useRef(0);
  const chatListRef = useRef<HTMLDivElement>(null);
  const serverListRef = useRef<HTMLDivElement>(null);
  const serverListState = useRef({ query: '', top: 0 });
  const lastTabTap = useRef<{ view: 'chats' | 'home' | 'servers'; time: number }>();
  const pickTab = (t: Tab) => {
    if (t !== tab) {
      lastTabTap.current = undefined;
      if (t === 'chats') selectDirectChat(undefined);
      const st = stageRef.current;
      if (st) {
        window.clearTimeout(tabInTimer.current);
        if (t === 'servers') delete st.dataset.tabIn;
        else {
          st.dataset.tabIn = '';
          tabInTimer.current = window.setTimeout(() => delete st.dataset.tabIn, 360);
        }
      }
      setHop(t);
      window.clearTimeout(hopTimer.current);
      hopTimer.current = window.setTimeout(() => setHop(null), 450);
    }
    setTab(t);
  };
  const tapTab = (e: React.MouseEvent<HTMLButtonElement>, target: Tab) => {
    const previous = lastTabTap.current;
    lastTabTap.current = undefined;
    if (target === tab && target !== 'you' && e.detail > 0) {
      const view = target === 'servers' && !serverChannelsOpen ? 'home' : target;
      if (previous?.view === view && e.timeStamp - previous.time <= 350) {
        if (view === 'servers') showServerList();
        else {
          const listRef = view === 'chats' ? chatListRef : serverListRef;
          const list = listRef.current;
          if (list && list.scrollTop > 0) {
            stopEase(list);
            const momentum = matchMedia('(pointer: coarse)').matches ? stopNativeMomentum(list) : undefined;
            const scrollToTop = () => {
              if (listRef.current === list) scrollEase(list, 0);
            };
            if (momentum) void momentum.then(scrollToTop);
            else scrollToTop();
          }
        }
        return;
      }
      lastTabTap.current = { view, time: e.timeStamp };
    }
    springNavigate(e, () => pickTab(target), .68);
  };
  const navRef = useRef<HTMLElement>(null);
  const gliderRef = useRef<HTMLSpanElement>(null);
  useJellyTabs(navRef, gliderRef, TABS.findIndex((t) => t.id === tab), TABS.length, (i) => pickTab(TABS[i].id));
  const tabIdx = TABS.findIndex((t) => t.id === tab);
  useStageSwipes(stageRef, {
    onPeek: setPeek,
    onServerList: tab === 'servers' && serverChannelsOpen ? showServerList : undefined,
    onServerDrag: serverTransition.drag,
    canTab: (dir) => !!TABS[tabIdx + dir],
    onTab: (dir) => {
      const next = TABS[tabIdx + dir];
      if (next) pickTab(next.id);
    },
  });
  const [open, setOpen] = useState<Channel | null>(null);
  const [voiceChat, setVoiceChat] = useState(false);
  const [settings, setSettings] = useState<UserSection | null>(null);
  useEffect(() => {
    const edit = () => setSettings('account-edit');
    window.addEventListener(EDIT_PROFILE_EVENT, edit);
    return () => window.removeEventListener(EDIT_PROFILE_EVENT, edit);
  }, []);
  const [members, setMembers] = useState(false);
  const [chatMenu, setChatMenu] = useState(false);
  const [chatInfo, setChatInfo] = useState(false);
  const [settingsHome, setSettingsHome] = useState(false);
  const [serverHome, setServerHome] = useState(false);
  const [serverSettings, setServerSection] = useState<ServerSection | null>(null);
  const [card, setCard] = useState<string | null>(null);
  const lastSrv = useRef(app.server.id);
  /**
   * When the server changed. The animation class is short-lived, otherwise it stuck and the channels re-animated
   * every time the list appeared again (Back from chat, voice, settings).
   */
  const srvSwitchAt = useRef(0);
  /** The server changed because of the widget (opened another server's voice or came back): no switch animation. */
  const srvQuiet = useRef(false);
  const wantSlide = useRef(false);
  if (lastSrv.current !== app.server.id) {
    lastSrv.current = app.server.id;
    wantSlide.current = !srvQuiet.current && tab === 'servers';
    if (!srvQuiet.current && tab === 'servers') srvSwitchAt.current = Date.now();
    srvQuiet.current = false;
  }
  const srvSwitch = tab === 'servers' && Date.now() - srvSwitchAt.current < 700;
  const selectServer = (id: ServerId) => {
    if (!serverChannelsOpen) {
      srvQuiet.current = id !== app.server.id;
      srvSwitchAt.current = 0;
      setServerChannelsOpen(true);
    }
    app.setServerId(id);
  };
  const serverOrder = useServerOrder(`oreol.server-order.${app.me.id}`);
  const swipeServers = sortServers(app.servers, serverOrder);
  const srvDir = useRef<1 | -1>(1);
  const prevSrv = useRef(app.server.id);
  /** Snapshot of the previous server's channel panel that slides away on top while the new one slides in. */
  const stackRef = useRef<HTMLDivElement>(null);
  const outgoing = useRef<{ node: HTMLElement; dir: 1 | -1 } | null>(null);
  if (prevSrv.current !== app.server.id) {
    const ids = swipeServers.map((x) => x.id);
    srvDir.current = ids.indexOf(app.server.id) >= ids.indexOf(prevSrv.current) ? 1 : -1;
    prevSrv.current = app.server.id;
    // During render the DOM still holds the old panel: copy it (with the offset where the finger released it).
    const old = wantSlide.current ? stackRef.current?.querySelector<HTMLElement>(':scope > .sidebar') : null;
    if (old) outgoing.current = { node: old.cloneNode(true) as HTMLElement, dir: srvDir.current };
    wantSlide.current = false;
  }
  useLayoutEffect(() => {
    const out = outgoing.current;
    outgoing.current = null;
    const stack = stackRef.current;
    const cur = stack?.querySelector<HTMLElement>(':scope > .sidebar');
    if (!out || !stack || !cur) return;
    // The swipe offset sits on the panel's children (see useServerSwipe): the copy leaves from there as a whole.
    const lead = out.node.firstElementChild as HTMLElement | null;
    const from = lead?.style.transform || 'translateY(0)';
    const fromOp = lead?.style.opacity || '1';
    for (const n of [out.node, ...(out.node.children as HTMLCollectionOf<HTMLElement>)]) n.style.transition = n.style.transform = n.style.opacity = '';
    out.node.classList.add('srv-out');
    out.node.setAttribute('aria-hidden', 'true');
    out.node.querySelectorAll('[key], [id]').forEach((n) => n.removeAttribute('id'));
    stack.appendChild(out.node);
    for (const n of [cur, ...(cur.children as HTMLCollectionOf<HTMLElement>)]) n.style.transition = n.style.transform = n.style.opacity = '';
    // The glass panel stays put and only its content moves: the old content briefly moves away and fades, the new one
    // floats in from the side the finger moved to. Fading the glass itself left it untinted in Safari until the end.
    const ease = 'cubic-bezier(.25, .8, .3, 1)';
    const ms = 420;
    const away = out.dir === 1 ? 'translateY(-90px)' : 'translateY(90px)';
    const come = out.dir === 1 ? 'translateY(120px)' : 'translateY(-120px)';
    out.node.animate([{ transform: from, opacity: fromOp }, { transform: away, opacity: 0 }], { duration: 170, easing: 'cubic-bezier(.2, 0, .4, 1)', fill: 'forwards' });
    const parts = [...cur.children] as HTMLElement[];
    const anims = parts.map((p) => p.animate([{ transform: come, opacity: 0 }, { opacity: 1, offset: 0.55 }, { transform: 'translateY(0)', opacity: 1 }], { duration: ms, easing: ease }));
    const done = () => out.node.remove();
    const a = anims[0];
    if (!a) done();
    else {
      a.onfinish = done;
      a.oncancel = done;
    }
    const id = window.setTimeout(done, ms + 120);
    return () => window.clearTimeout(id);
  }, [app.server.id]);
  const srvIdx = swipeServers.findIndex((x) => x.id === app.server.id);
  useServerSwipe(stageRef, {
    can: (dir) => srvIdx >= 0 && !!swipeServers[srvIdx + dir],
    go: (dir) => {
      const next = swipeServers[srvIdx + dir];
      if (next) app.setServerId(next.id as ServerId);
    },
  });
  useEffect(() => {
    setProfileOpener((name) => setCard(name));
    const close = () => setCard(null);
    window.addEventListener(MENTION_EVENT, close);
    return () => {
      setProfileOpener(null);
      window.removeEventListener(MENTION_EVENT, close);
    };
  }, []);
  const online = app.membersOnline;
  const mutedRooms = useMutedRooms();
  const unmutedServers = app.servers.filter((server) => !mutedRooms.has(serverMuteKey(server.id)));
  const serverUnread = unmutedServers.reduce((count, server) => count + serverUnreadCount(app, server, mutedRooms), 0);
  const serverRosters = useVoiceServerRosters(app.servers.map((server) => server.id));
  const serverVoiceCount = app.servers.reduce((count, server) => count + voiceBadgeCount(server.id, serverRosters[server.id], app.name, app.voice), 0);
  const [leaving, setLeaving] = useState<string | null>(null);
  const activeChannelId = leaving === 'chat' || leaving === 'voice'
    ? null
    : app.server.channels.find((channel) => channel.room === open?.room)?.id ?? null;
  const leaveTimer = useRef<number | undefined>(undefined);
  const close = (key: string, done: () => void) => {
    if (leaving) return;
    quiet.current.delete(key);
    setLeaving(key);
    leaveTimer.current = window.setTimeout(() => {
      done();
      setLeaving(null);
    }, Number(stageRef.current?.dataset.swiped) || SLIDE_MS);
  };
  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);
  // Hide the lower screen only once the upper one has fully slid in, otherwise it is empty underneath during the animation.
  // Settings screens count as upper screens too: their background is transparent (the torus shows), so the screen below fades.
  const settingsOpen = [settingsHome, serverHome, !!settings, !!serverSettings].filter(Boolean).length;
  const directOpen = (tab === 'chats' || directEntering) && (!!directChat || friendsOpen);
  const splitCallOpen = directOpen && !!directChat && !!callRooms[directChat.room];
  const accountOverCall = directOpen && !!call && call.room === directChat?.room
    && (settings === 'account' || settings === 'account-edit');
  const screenBelowSettings = directOpen || !!open || members;
  const underlyingTop = screenBelowSettings || settingsOpen > 0;
  const top = !!widgetRoom || underlyingTop;
  const settled = useSettled(underlyingTop);
  const settledRef = useRef(settled);
  settledRef.current = settled;
  const initialCover = useRef(false);
  useEffect(() => {
    if (settled) initialCover.current = false;
  }, [settled]);
  /** Voice opened from the widget over the current screens (chat, members, settings): they stay under it as they are. */
  const overVoice = useRef(false);
  // Only the top screen itself slides away (not a nested one such as the lobby chat inside voice or a settings section).
  const leavingTop =
    leaving === 'widget-call' ||
    leaving === 'direct' ||
    leaving === 'chat' ||
    (leaving === 'voice' && !overVoice.current) ||
    leaving === 'members' ||
    (!screenBelowSettings && settingsOpen === 1 && (leaving === 'home' || leaving === 'shome' || leaving === 'ssec' || leaving === 'settings'));
  const covered = underlyingTop && (settled || initialCover.current) && (!leavingTop || leaving === 'widget-call') && !peek;
  const quiet = useRef(new Set<string>());
  const firstApply = useRef(true);
  const slide = (key: string) => (leaving === key ? ' m-slide out' : ' m-slide' + (quiet.current.has(key) ? ' m-quiet' : ''));
  /**
   * Lower screen: fades out while the upper one slides in and fades in while it slides out
   * (otherwise it visibly vanishes through the transparent background).
   */
  const under = (hidden: boolean, back: boolean) => ' m-under' + (hidden ? ' dim' : '') + (back ? ' back' : '');
  const underMain = under(top && !leavingTop, top && leavingTop);
  // Lobby chat over the voice stage: remove the stage only after the chat has fully slid in.
  const canViewVoiceChat = app.voice.state === 'connected' && app.voice.server === app.server.id && app.voice.channel === open?.room;
  const voiceChatVisible = voiceChat && canViewVoiceChat;
  useEffect(() => {
    if (!canViewVoiceChat && voiceChat) setVoiceChat(false);
  }, [canViewVoiceChat, voiceChat]);
  const vchatSettled = useSettled(voiceChatVisible);
  const showStage = !voiceChatVisible || !vchatSettled || leaving === 'vchat';
  /** The header switches on tap (both opening and Back) without waiting for the slide to end. */
  const vchatShown = voiceChatVisible && leaving !== 'vchat';

  // The voice channel we are in (the call widget opens it), else the one shown on this server.
  const voiceCh = app.serverById(app.voice.server)?.channels.find((c) => c.room === app.voice.channel) ?? app.voiceChannel;
  const cardMember = card ? app.members.find((m) => m.username === card) : undefined;

  const [callMinPref, setCallMin] = useState(false);
  // In landscape the screen is short: the call widget is always a pill (expanded it took half the screen).
  const land = useLandscape();
  const callMin = callMinPref || land;
  const [callMenu, setCallMenu] = useState<{ top: number; right: number } | null>(null);
  const inCall = app.voice.state !== 'idle';
  useEffect(() => {
    if (!inCall) {
      setCallMin(false);
      setCallMenu(null);
    }
  }, [inCall]);
  /**
   * The voice screen we are in is open, so the widget slides up. While that screen slides away the widget stays hidden:
   * first the screen closes, then the widget slides down separately (together they fought and stuttered).
   */
  // Leaving our voice screen (Back or swipe), the screen below comes in first and the widget follows a second later.
  const [callHold, setCallHold] = useState(false);
  const activeDirectRoom = call && app.voice.server === call.id ? call.room : undefined;
  const ownDirectScreen = !!activeDirectRoom && (activeDirectRoom === widgetRoom || directOpen && activeDirectRoom === directChat?.room);
  useEffect(() => {
    if (leaving === 'voice' && app.inVoiceHere || (leaving === 'direct' || leaving === 'widget-call') && ownDirectScreen) setCallHold(true);
  }, [leaving]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!callHold) return;
    const id = window.setTimeout(() => setCallHold(false), CALL_AFTER_VOICE_MS);
    return () => window.clearTimeout(id);
  }, [callHold]);
  const ownVoiceScreen = ownDirectScreen || inCall && open?.kind === 'voice' && open.room === app.voice.channel;
  const onOwnVoice = ownVoiceScreen || (callHold && inCall);
  const [callClosing, setCallClosing] = useState(false);
  const callCloseTimer = useRef<number | undefined>();
  useEffect(() => () => window.clearTimeout(callCloseTimer.current), []);
  const afterCallCloses = (showVoice: () => void) => {
    if (!inCall || onOwnVoice) return showVoice();
    if (callCloseTimer.current !== undefined) return;
    setCallClosing(true);
    callCloseTimer.current = window.setTimeout(() => {
      callCloseTimer.current = undefined;
      showVoice();
      setCallClosing(false);
    }, CALL_BEFORE_VOICE_MS);
  };
  const openServerVoice = (channel: Channel, serverId?: ServerId) => afterCallCloses(() => {
    if (serverId !== undefined) selectServer(serverId);
    setOpen(channel);
    app.joinVoice(channel);
  });
  const [callSize, setCallSize] = useState<{ h: number | null; drag: number | null }>({ h: null, drag: null });
  /**
   * Space taken by the widget at the top: its height when expanded, the strip under the pill when collapsed
   * (on the You tab the pill sits on the banner), nothing on our own voice screen.
   */
  const pillSpace = tab === 'you' ? 0 : PILL_SPACE;
  /**
   * On the You tab the stage does not move under the pill (the profile must not jump when settings close);
   * only screens opened on top get the pill offset.
   */
  const pillOver = !incoming && inCall && callMin && !onOwnVoice && !callClosing && tab === 'you' && top;
  const callH = callSize.h ?? 0;
  const [incomingHeight, setIncomingHeight] = useState(0);
  /** Animate the height only when the widget itself collapses, expands or leaves; on tab changes screens settle instantly. */
  const [callAnim, setCallAnim] = useState(false);
  const animKey = `${inCall}:${callMin}:${onOwnVoice || callClosing}:${!!incoming}`;
  const lastAnimKey = useRef(animKey);
  useLayoutEffect(() => {
    if (lastAnimKey.current === animKey) return;
    lastAnimKey.current = animKey;
    setCallAnim(true);
    const id = window.setTimeout(() => setCallAnim(false), 560);
    return () => window.clearTimeout(id);
  }, [animKey]);
  const activeCallSpace = !inCall || onOwnVoice || callClosing ? 0 : callMin ? pillSpace : callH;
  const callSpaceTo = incoming ? incomingHeight : activeCallSpace;
  const callSpace = !incoming && activeCallSpace && callSize.drag != null
    ? Math.max(pillSpace, callH + callSize.drag)
    : callSpaceTo;
  const ret = useRef<null | (() => void)>(null);
  const [below, setBelow] = useState<Channel | null>(null);
  /**
   * Chat under another server's voice: while voice is open the app is on the voice server and that chat empties
   * and reloads. Under voice and after Back, until history arrives, a snapshot is shown.
   */
  const frozen = useRef<{ chat: AppState['general']; room: string; sub: string } | null>(null);
  /** After returning, the server's presence count arrives again and jumps; keep the old label a little longer. */
  const [heldSub, setHeldSub] = useState<string | null>(null);
  const heldTimer = useRef<number | undefined>(undefined);
  const holdSub = (v: string) => {
    if (heldTimer.current) return;
    heldTimer.current = window.setTimeout(() => {
      heldTimer.current = undefined;
      setHeldSub(null);
    }, 1500);
    setHeldSub(v);
  };
  useEffect(() => () => window.clearTimeout(heldTimer.current), []);
  useEffect(() => {
    if (!open || open.kind !== 'voice') {
      ret.current = null;
      overVoice.current = false;
      holdUnder.current = false;
      holdVoice.current = false;
      setBelow(null);
    }
  }, [open]);
  const retSid = useRef<string | null>(null);
  const holdUnder = useRef(false);
  /** The leaving voice screen is frozen: the server is already switched back, but it must slide away as it was. */
  const holdVoice = useRef(false);
  /** Back from voice opened from the widget: switch the server back at once so screens below load while it slides away. */
  const backFromVoice = () => {
    const back = ret.current;
    if (!back || leaving) return;
    if (retSid.current && retSid.current !== lastSrv.current) {
      holdVoice.current = true;
      srvQuiet.current = true;
      app.setServerId(retSid.current as ServerId);
    }
    close('voice', back);
  };
  const openVoice = (here = false) => afterCallCloses(() => {
    if (call) {
      markForward();
      setWidgetRoom(call.room);
      return;
    }
    const onVoice = !!open && open.kind === 'voice';
    if (!onVoice && !here) {
      ret.current = null;
      setBelow(null);
      setTab('servers');
      setServerChannelsOpen(true);
    } else if (!onVoice) {
      // Voice goes on top of whatever is open: nothing below closes or reopens.
      const was = { open, sid: app.serverId };
      const keep = { chat: !!open, members, home: settingsHome, settings: !!settings, shome: serverHome, ssec: !!serverSettings };
      setBelow(open && open.kind === 'text' ? open : null);
      frozen.current =
        open && open.kind === 'text' && app.voice.server && app.voice.server !== app.serverId
          ? { chat: app.general, room: open.room, sub: app.membersReady ? t('{0} в сети', { 0: online.length }) : ' ' }
          : null;
      overVoice.current = !!open || members || settingsHome || !!settings || serverHome || !!serverSettings;
      retSid.current = was.sid;
      markForward();
      ret.current = () => {
        if (was.sid !== lastSrv.current) {
          srvQuiet.current = true;
          app.setServerId(was.sid as ServerId);
        }
        markReturn();
        for (const [k, on] of Object.entries(keep)) if (on) quiet.current.add(k);
        setOpen(was.open);
        setVoiceChat(false);
      };
      if (app.voice.server && app.voice.server !== app.serverId) {
        srvQuiet.current = true;
        holdUnder.current = true;
        app.setServerId(app.voice.server as ServerId);
      }
      setChatMenu(false);
      setVoiceChat(false);
      if (voiceCh) setOpen(voiceCh);
      return;
    }
    if (app.voice.server) app.setServerId(app.voice.server as ServerId);
    setSettings(null);
    setSettingsHome(false);
    setServerHome(false);
    setServerSection(null);
    setMembers(false);
    setChatMenu(false);
    setVoiceChat(false);
    if (voiceCh) setOpen(voiceCh);
  });

  const chatCh = open?.kind === 'text' ? open : open?.kind === 'voice' && below ? below : null;
  const searchActive = useChatSearchActive(chatCh?.room);
  if (frozen.current && (!chatCh || (open?.kind === 'text' && app.general.room === frozen.current.room))) {
    if (chatCh) holdSub(frozen.current.sub);
    frozen.current = null;
  }
  const chat = frozen.current?.chat ?? app.general;
  const chatMuted = useMuted(chatCh?.room);
  const serverNav = serverSettingsNav(app.server, app.me.id);
  // Before paint, so the chat never shows the previous channel's messages under the new title.
  useLayoutEffect(() => {
    if (chatCh) app.pickChannel(chatCh);
  }, [chatCh?.room]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (open?.kind === 'voice') app.pickChannel(open);
  }, [open?.room]); // eslint-disable-line react-hooks/exhaustive-deps
  // Open screens hold a channel object: a renamed channel takes its new name, a deleted one closes.
  useEffect(() => {
    const fresh = (c: Channel) => app.servers.flatMap((s) => s.channels).find((x) => x.room === c.room);
    if (open) {
      const f = fresh(open);
      if (!f) setOpen(null);
      else if (f.name !== open.name) setOpen(f);
    }
    if (below) {
      const f = fresh(below);
      if (!f) setBelow(null);
      else if (f.name !== below.name) setBelow(f);
    }
  }, [app.servers]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setChatInfo(false), [chatCh?.room, open]);
  const chatOffline = useLagged(!!chatCh && !chat.connected && !frozen.current, 700);
  const belowVoice = open?.kind === 'voice' && overVoice.current ? ' m-below' : '';

  // URL and screens. Order matters: higher screens set the URL later.
  const sid = app.server.id;
  let path = tab === 'chats' ? paths.chats() : tab === 'you' ? paths.you() : serverChannelsOpen ? paths.server(sid) : paths.servers();
  if (members) path = paths.members(sid);
  if (open) path = paths.channel(sid, open.id, open.kind === 'voice' && voiceChat);
  if (serverHome) path = paths.serverSettings(sid);
  if (serverSettings) path = paths.serverSettings(sid, serverSettings === 'overview-edit' ? 'overview' : serverSettings);
  if (settingsHome) path = paths.settings();
  if (settings) path = paths.settings(settings);
  if (open && open.kind === 'voice' && overVoice.current) path = paths.channel(sid, open.id, voiceChat);
  const underlyingPath = path;
  const widgetPath = `${paths.chats()}/call`;
  const closeWidget = (fromHistory = false) => close('widget-call', () => {
    if (!fromHistory && location.pathname === widgetPath && history.state?.prev === underlyingPath) {
      widgetBackPath.current = underlyingPath;
      markReturn();
    }
    setWidgetRoom(undefined);
  });
  if (widgetRoom) path = widgetPath;
  useMessageTimeoutNotice(app, path.startsWith('/servers/') ? sid : undefined);
  const finishDirectEntry = useCallback((animated = false) => {
    if (location.pathname !== paths.chats()) markForward();
    if (animated && !settledRef.current) initialCover.current = true;
    setTab('chats');
    setOpen(null);
    setVoiceChat(false);
    setMembers(false);
    setServerHome(false);
    setServerSection(null);
    setSettingsHome(false);
    setSettings(null);
    setChatMenu(false);
    setChatInfo(false);
    setCard(null);
    setWidgetRoom(undefined);
    setDirectEntering(false);
  }, []);
  const completeDirectEntry = useCallback(() => finishDirectEntry(true), [finishDirectEntry]);
  useEffect(() => {
    const opened = () => {
      window.clearTimeout(leaveTimer.current);
      setLeaving(null);
      if (tab === 'chats' && !open && !members && !settingsOpen && !widgetRoom && !card) {
        finishDirectEntry();
      } else {
        // Keep the source screen in place while the conversation enters over it.
        setDirectEntering(true);
      }
    };
    window.addEventListener(DIRECT_CHAT_OPENED, opened);
    return () => window.removeEventListener(DIRECT_CHAT_OPENED, opened);
  }, [tab, open, members, settingsOpen, widgetRoom, card, finishDirectEntry]);
  useEffect(() => {
    if (directEntering && !directChat) finishDirectEntry();
  }, [directEntering, directChat, finishDirectEntry]);
  const applyRoute = (p: string) => {
    if (directEntering) setDirectEntering(false);
    const restored = widgetBackPath.current === p;
    widgetBackPath.current = undefined;
    if (restored) return;
    if (p === widgetPath && call) {
      firstApply.current = false;
      afterCallCloses(() => setWidgetRoom(call.room));
      return;
    }
    if (widgetRoom) {
      if (p === underlyingPath) {
        if (!leaving) closeWidget(true);
        return;
      }
      setWidgetRoom(undefined);
    }
    const r = parseRoute(p);
    const srv = r.name === 'server' ? app.serverById(r.sid) : undefined;
    if (srv && srv.id !== app.server.id) {
      if (firstApply.current || !serverChannelsOpen) srvQuiet.current = true;
      app.setServerId(srv.id as ServerId);
    }
    const ch = srv && r.name === 'server' ? srv.channels.find((c) => c.id === r.cid) ?? null : null;
    const sub = r.name === 'server' ? r.sub : undefined;
    const sec = r.name === 'server' || r.name === 'settings' ? r.section : undefined;
    const want = {
      // Settings open from the You tab, so a reload on settings must keep it under them.
      tab: (r.name === 'chats' ? 'chats' : r.name === 'you' ? 'you' : r.name === 'settings' ? (firstApply.current ? 'you' : tab) : 'servers') as Tab,
      open: ch,
      voiceChat: !!ch && ch.kind === 'voice' && sub === 'chat',
      members: !!srv && sub === 'members',
      serverHome: !!srv && serverSettingsNav(srv, app.me.id).length > 0 && sub === 'settings' && (!isServerSection(sec) || serverHome),
      serverSection: !!srv && sub === 'settings' && isServerSection(sec) && canOpenServerSection(sec, srv, app.me.id) ? sec : null,
      settingsHome: r.name === 'settings' && (!isUserSection(sec) || settingsHome),
      settings: r.name === 'settings' && isUserSection(sec) ? sec : null,
    };
    if (firstApply.current) {
      firstApply.current = false;
      if (want.tab === 'chats') selectDirectChat(undefined);
      initialCover.current = !!(want.open || want.members || want.serverHome || want.serverSection || want.settingsHome || want.settings);
      if (want.open) quiet.current.add(want.open.kind === 'voice' ? 'voice' : 'chat');
      if (want.voiceChat) quiet.current.add('vchat');
      if (want.members) quiet.current.add('members');
      if (want.serverHome) quiet.current.add('shome');
      if (want.serverSection) quiet.current.add('ssec');
      if (want.settingsHome) quiet.current.add('home');
      if (want.settings) quiet.current.add('settings');
    }
    const apply = () => {
      setTab(want.tab);
      if (r.name === 'server' || r.name === 'servers') setServerChannelsOpen(!!srv);
      setOpen(want.open);
      setVoiceChat(want.voiceChat);
      setMembers(want.members);
      setServerHome(want.serverHome);
      setServerSection(want.serverSection);
      setSettingsHome(want.settingsHome);
      setSettings(want.settings);
      setChatMenu(false);
    };
    // Voice opened from the widget was closed with the browser or phone Back:
    // return the same way as the button does, screens below stay in place instead of reopening.
    if (open && open.kind === 'voice' && ret.current && want.open?.id !== open.id) {
      backFromVoice();
      return;
    }
    let key: string | null = null;
    if (settings && !want.settings) key = 'settings';
    else if (serverSettings && !want.serverSection) key = 'ssec';
    else if (settingsHome && !want.settingsHome) key = 'home';
    else if (serverHome && !want.serverHome) key = 'shome';
    else if (members && !want.members) key = 'members';
    else if (open && want.open?.id === open.id && voiceChat && !want.voiceChat) key = 'vchat';
    else if (open && want.open?.id !== open.id) key = open.kind === 'voice' ? 'voice' : 'chat';
    if (key && !leaving) close(key, apply);
    else apply();
  };
  useUrlSync(path, applyRoute, leaving != null || directEntering, true);
  const quietReady = useRef(false);
  useEffect(() => {
    // The first pass runs in the same commit as URL parsing while state is still empty; skip it.
    if (!quietReady.current) {
      quietReady.current = true;
      return;
    }
    const q = quiet.current;
    if (!open) (q.delete('chat'), q.delete('voice'));
    if (!voiceChat) q.delete('vchat');
    if (!members) q.delete('members');
    if (!serverHome) q.delete('shome');
    if (!serverSettings) q.delete('ssec');
    if (!settingsHome) q.delete('home');
    if (!settings) q.delete('settings');
  }, [open, voiceChat, members, serverHome, serverSettings, settingsHome, settings]);

  return (
    <div
      className={'m-app' + (app.glassChat ? ' glass-chat' : '') + (app.glassVoice ? ' glass-voice' : '') + (pillOver ? ' pill-over' : '') + (callSize.drag != null ? ' call-drag' : (callAnim || lastAnimKey.current !== animKey) && !onOwnVoice ? ' call-anim' : '')}
      data-call-widget={inCall && !onOwnVoice && !callClosing || !!incoming ? '' : undefined}
      style={{ '--call-h': `${callSpace}px`, '--call-h-to': `${callSpaceTo}px` } as React.CSSProperties}
    >
      <MobileCall
        app={app}
        gone={!!incoming || onOwnVoice || callClosing}
        min={callMin}
        onMin={() => setCallMin(true)}
        onOpen={() => openVoice()}
        onOpenHere={() => openVoice(true)}
        onMeasure={(h, drag) => {
          const layoutDrag = splitCallOpen ? null : drag;
          setCallSize((s) => (s.h === h && s.drag === layoutDrag ? s : { h, drag: layoutDrag }));
        }}
        // Microphone highlight in the widget everywhere except the channel list of our voice server (the list itself glows there).
        liveMic={covered || tab !== 'servers' || app.serverId !== app.voice.server}
        onMore={(btn) => {
          const r = btn.getBoundingClientRect();
          setCallMenu((m) => (m ? null : { top: r.bottom + 8, right: Math.max(12, window.innerWidth - r.right) }));
        }}
      />
      <MobileCallPill app={app} shown={!incoming && inCall && callMin && !onOwnVoice && !callClosing} onExpand={() => (land ? openVoice() : setCallMin(false))} />
      <MobileIncomingCall onMeasure={setIncomingHeight} />
      {callMenu && (
        <>
          <div className="popover-backdrop m-menu-backdrop" onClick={() => setCallMenu(null)} />
          <div className="m-menu glass m-call-menu" role="menu" style={{ top: callMenu.top, right: callMenu.right }}>
            <button role="menuitem" className={'m-menu-item' + (app.voice.screenOn ? ' share-on' : '')} onClick={() => { setCallMenu(null); void app.voice.toggleScreen(); }}>
              <Icon name={app.voice.screenOn ? 'screen-share-stop' : 'screen-share'} />
              <span>{app.voice.screenOn ? t('Остановить демонстрацию') : t('Демонстрация экрана')}</span>
            </button>
            <button role="menuitem" className="m-menu-item" onClick={() => { setCallMenu(null); setSettings('voice'); }}>
              <Icon name="settings" />
              <span>{t('Голос и звук')}</span>
            </button>
          </div>
        </>
      )}
      <div className="m-stage" ref={stageRef} style={{ '--screen-enter': `${slideInMs()}ms ease-out` } as React.CSSProperties}>
      {!covered && tab === 'servers' && (
        <div className={'m-servers' + underMain}>
          <Hold hold={holdUnder.current}>
          <h2 className="m-tab-title" aria-label={serverTabLabel}><ServerTabSwap open={serverChannelsOpen} /></h2>
          <div className="m-servers-row" ref={serverTransition.row} data-morph={serverTransition.moving || undefined}>
          {[true, false].map((expanded) => (serverTransition.moving || expanded !== serverChannelsOpen) && (
            <Rail key={expanded ? 'home' : 'servers'} app={app} home={false} noHome expanded={expanded} rosters={serverRosters}
              scrollRef={expanded ? serverListRef : undefined} listState={expanded ? serverListState.current : undefined}
              onHome={() => pickTab('chats')} onCreateServer={onCreateServer} onServer={selectServer} onInvites={(id) => {
                selectServer(id);
                setServerSection('invites');
              }} onVoiceChannel={(id, c) => openServerVoice(c, id)} />
          ))}
          {(serverChannelsOpen || serverTransition.moving) && (
          <div className="srv-stack" ref={stackRef}>
          <aside className={'sidebar glass' + (srvSwitch ? ' srv-switch' : '')} data-srv-dir={srvDir.current === 1 ? 'next' : 'prev'}>
            <div key={app.server.id} className="srv-body">
            <ChannelList
              mobile
              app={app}
              active={activeChannelId}
              header={<ServerHeader app={app} onBack={showServerList}
                onSettings={serverNav.length ? () => setServerHome(true) : undefined}
                onInvites={() => setServerSection('invites')} onMembers={() => setMembers(true)} />}
              onOpen={(c) => {
                if (c.kind === 'voice') openServerVoice(c);
                else setOpen(c);
              }}
            />
            </div>
          </aside>
          </div>
          )}
          </div>
          </Hold>
        </div>
      )}

      {!covered && tab === 'chats' && (
        <div className={'direct-mobile-list' + underMain}>
          <DirectChatList app={app} mobile scrollRef={chatListRef} onSelectRoom={(room) => {
            if (room === activeDirectRoom) afterCallCloses(() => selectDirectChat(room));
            else selectDirectChat(room);
          }} />
        </div>
      )}

      {!covered && tab === 'you' && (
        <div className={'m-you' + underMain}>
          <BannerTop name={app.name} />
          <Banner name={app.name} />
          <Avatar name={app.name} size={96} status={app.status} />
          <div className="name">{app.me.displayName}</div>
          <div className="handle">{handleOf(app.name)}</div>
          <div className="m-list glass">
            <div className="overline">{t('Статус')}</div>
            {STATUS_ITEMS.map((st) => (
              <div className="m-settings-row" key={st.id}>
                <button
                  role="radio"
                  aria-checked={app.status === st.id}
                  className={'m-item' + (app.status === st.id ? ' on' : '')}
                  onPointerDown={(e) => springPointerDown(e, e.currentTarget, .75)}
                  onClick={(e) => springNavigate(e, () => app.setStatus(st.id), .75)}
                >
                  <i className={`m-dot status-${st.id}`} />
                  <span className="grow">{st.label}</span>
                  {app.status === st.id && <Icon name="check" size={18} />}
                </button>
              </div>
            ))}
          </div>
          <div className="m-list glass">
            <div className="m-settings-row">
              <button className="m-item" onPointerDown={(e) => springPointerDown(e, e.currentTarget, .75)} onClick={(e) => springNavigate(e, () => setSettings('account-edit'), .75)}>
                <Icon name="pencil" />
                <span className="grow">{t('Редактировать профиль')}</span>
                <Icon name="chevron-right" size={18} />
              </button>
            </div>
            <div className="m-settings-row">
              <button className="m-item" onPointerDown={(e) => springPointerDown(e, e.currentTarget, .75)} onClick={(e) => springNavigate(e, () => setSettings('appearance'), .75)}>
                <Icon name="appearance" />
                <span className="grow">{t('Внешний вид')}</span>
                <Icon name="chevron-right" size={18} />
              </button>
            </div>
            <div className="m-settings-row">
              <button className="m-item" onPointerDown={(e) => springPointerDown(e, e.currentTarget, .75)} onClick={(e) => springNavigate(e, () => setSettingsHome(true), .75)}>
                <Icon name="settings" />
                <span className="grow">{t('Настройки')}</span>
                <Icon name="chevron-right" size={18} />
              </button>
            </div>
          </div>
          <div className="m-list glass">
            <button className="m-item danger" onPointerDown={(e) => springPointerDown(e, e.currentTarget, .75)} onClick={(e) => springNavigate(e, app.logout, .75)}>
              <Icon name="logout" />
              <span className="grow">{t('Выйти')}</span>
            </button>
          </div>
        </div>
      )}

      {!covered && (
      <nav ref={navRef} className={'tabbar glass' + underMain}>
        <span ref={gliderRef} className="tab-glider" aria-hidden="true" />
        {TABS.map((item) => (
          <button key={item.id} className={'tab' + (tab === item.id ? ' on' : '') + (hop === item.id ? ' hop' : '')}
            aria-label={item.id === 'servers' ? serverTabLabel : undefined}
            onPointerDown={(e) => springPointerDown(e, e.currentTarget, .68)} onClick={(e) => tapTab(e, item.id)}>
            <span className="tab-ico">
              {item.id === 'you' ? (
                <Avatar name={app.name} size={27} />
              ) : item.id === 'servers' ? (
                <ServerTabSwap open={serverChannelsOpen} icon />
              ) : (
                <Icon name={item.icon} size={28} className={item.icon === 'oreol' ? 'ico-oreol' : undefined} />
              )}
              {item.id === 'chats' && <span className="mobile-tab-badges"><DirectCallBadge /><DirectUnreadBadge /></span>}
              {item.id === 'servers' && (serverVoiceCount > 0 || serverUnread > 0) && <span className="mobile-tab-badges">
                {serverVoiceCount > 0 && <span className="voice-badge" aria-label={t('В голосовых каналах: {0}', { 0: serverVoiceCount })}>
                  <Icon name="mic" size={12} />{serverVoiceCount}
                </span>}
                <UnreadBadge n={serverUnread} rooms={unmutedServers.flatMap((server) => server.channels.map((channel) => channel.room))} />
              </span>}
            </span>
            {item.id === 'servers' ? <ServerTabSwap open={serverChannelsOpen} /> : item.label}
          </button>
        ))}
        <span className="tab-highlight" aria-hidden="true">
          {TABS.map((t) => (
            <span key={t.id} className={'tab' + (tab === t.id ? ' on' : '') + (hop === t.id ? ' hop' : '')}>
              <span className="tab-ico">
                {t.id === 'servers' ? <ServerTabSwap open={serverChannelsOpen} icon /> : t.id !== 'you' && <Icon name={t.icon} size={28} />}
              </span>
              {t.id === 'servers' ? <ServerTabSwap open={serverChannelsOpen} /> : t.label}
            </span>
          ))}
        </span>
      </nav>
      )}

      {directOpen && (
        <DirectConversation app={app} mobile covered={!!widgetRoom && !directEntering} onBack={() => close('direct', () => selectDirectChat(undefined))}
          screen={{ chat: 'm-full m-full-chat' + slide('direct') + (directEntering ? ' m-direct-enter' : ''), entering: directEntering, onEntered: directEntering ? completeDirectEntry : undefined, info: slide('info'), closeInfo: (done) => close('info', done), openAccount: () => setSettings('account') }} />
      )}

      {chatCh && (
        <div className={'m-full m-full-chat' + (chatCh !== open ? ' m-below' : slide('chat'))} aria-hidden={chatCh !== open || undefined}>
          <Hold hold={holdUnder.current}>
          <Head
            title={chatCh.name}
            icon={chatCh.welcome ? "chat-join" : "chats"}
            onTitle={chatCh.welcome ? undefined : () => setChatInfo(true)}
            onBack={() => close('chat', () => setOpen(null))}
            actions={
              <>
                {!chatCh.welcome && <button className="icon-btn chat-search-toggle" data-spring-nav title={t('Поиск')} aria-label={t('Поиск')} aria-pressed={searchActive} onClick={(e) => springNavigate(e, () => openChatSearch(chatCh.room))}>
                  <Icon name="search" />
                </button>}
                <button className={'icon-btn' + (chatMenu ? ' active' : '')} title={t('Ещё')} aria-label={t('Ещё')} aria-expanded={chatMenu} onClick={() => setChatMenu((v) => !v)}>
                  <Icon name="more" />
                </button>
              </>
            }
            sub={
              chatOffline ? (
                <span className="m-connecting">
                  <i className="conn-spin" />
                  {t('Подключение…')}
                </span>
              ) : (
                <TypingLine users={chat.typingUsers.filter((u) => u !== app.name)} fallback={frozen.current?.sub ?? heldSub ?? (app.membersReady ? t('{0} в сети', { 0: online.length }) : ' ')} />
              )
            }
          />
          <ChatBody app={app} chat={chat} channel={chatCh} compact />
          {chatMenu && (
            <>
              <div className="popover-backdrop m-menu-backdrop" onClick={() => setChatMenu(false)} />
              <div className="m-menu glass" role="menu">
                {CHAT_MENU.filter((it) => !chatCh.welcome || it.icon !== 'pin').map((it) => (
                  <button
                    key={it.label}
                    role="menuitem"
                    className="m-menu-item"
                    onClick={() => {
                      setChatMenu(false);
                      if (it.label === t('Закреплённые')) chat.setView('pinned');
                      else if (it.icon === 'bell') {
                        setMuted(chatCh.room, !chatMuted);
                        app.notify(chatMuted ? t('Уведомления включены') : t('Уведомления выключены, кроме упоминаний'), 'success');
                      } else if (it.icon === 'check-double') {
                        const last = chat.messages[chat.messages.length - 1];
                        if (last) chat.markRead(last.id);
                        app.notify(t('Чат прочитан'), 'success');
                      } else if (it.label === t('Копировать название')) {
                        void navigator.clipboard?.writeText(`#${chatCh.name}`).then(
                          () => app.notify(t('Название канала скопировано'), 'success'),
                          () => app.notify(t('Не удалось скопировать'), 'error'),
                        );
                      }
                    }}
                  >
                    {it.icon === 'bell' ? <StrikeIcon name="bell" off={chatMuted} /> : <Icon name={it.icon} />}
                    <span>{it.icon === 'bell' && chatMuted ? t('Включить уведомления') : it.icon === 'bell' ? t('Выключить уведомления') : it.label}</span>
                    {it.label === t('Закреплённые') && chat.pinned.length > 0 && <span className="m-menu-count">{chat.pinned.length}</span>}
                  </button>
                ))}
              </div>
            </>
          )}
          </Hold>
        </div>
      )}

      {chatCh && !chatCh.welcome && chatInfo && chatCh === open && (
        <ChatInfo
          key={chatCh.room}
          app={app}
          chat={chat}
          channel={chatCh}
          full
          screen={slide('info')}
          onClose={() => close('info', () => setChatInfo(false))}
        />
      )}

      {open && open.kind === 'voice' && (
        <div className={'m-full m-full-voice' + (ownVoiceScreen ? ' own-voice' : '') + (vchatShown ? ' with-chat' : '') + (overVoice.current ? ' m-over' : '') + slide('voice')}>
          <Hold hold={holdVoice.current}>
          <Head
            swapKey={vchatShown ? 'chat' : 'voice'}
            title={vchatShown ? t('Чат · {0}', { 0: open.name }) : open.name}
            icon={vchatShown ? 'chats' : 'voice'}
            onBack={() => {
              const back = ret.current;
              if (voiceChat) close('vchat', () => setVoiceChat(false));
              else if (back) backFromVoice();
              else close('voice', () => setOpen(null));
            }}
            sub={
              app.inVoiceHere && app.voice.state === 'connected' ? (
                <>
                  {/* Narrow screen: the dot already says "Connected", so the word is dropped once ping is known, otherwise the end of the line (the timer) was clipped by the header. */}
                  <i className={`live-dot q-${app.voice.quality}`} />
                  {app.voice.rtt != null ? t('{0} мс', { 0: app.voice.rtt }) : t('Подключено')}
                  {t(' · {0} в канале', { 0: app.voice.peers.length })}
                  <Elapsed from={app.voice.startedAt} prefix=" · " />
                </>
              ) : app.inVoiceHere && app.voice.state === 'connecting' ? (
                <>
                  <i className="live-dot q-medium" />
                  {t('Подключение…')}
                </>
              ) : (
                t('Голосовой канал')
              )
            }
            actions={
              vchatShown ? (
                <PinnedButton chat={app.lobby} />
              ) : canViewVoiceChat && (
                <button className="icon-btn has-badge voice-chat-open" data-spring-nav title={t('Чат канала')} aria-label={t('Чат канала')} onClick={(e) => {
                  e.currentTarget.blur();
                  springNavigate(e, () => setVoiceChat(true));
                }}>
                  <Icon name="chats" />
                  <UnreadBadge n={chatUnread(app, app.lobby)} className="corner" rooms={[app.lobby.room]} />
                </button>
              )
            }
          />
          {/* The stage is not recreated under the chat, otherwise avatars flicker or vanish behind the glass. */}
          <div className={'m-voice' + (showStage ? '' : ' covered')} aria-hidden={showStage ? undefined : true}>
            <VoiceStage app={app} mobile />
          </div>
          {voiceChatVisible && (
            <div className={'m-voice-chat' + slide('vchat')}>
              <ChatBody app={app} chat={app.lobby} channel={open} compact />
            </div>
          )}
          </Hold>
        </div>
      )}

      {members && (
        <div className={'m-full m-members' + belowVoice + slide('members')}>
          <Hold hold={holdUnder.current}>
          <Head title={t('Участники')} sub={app.membersReady ? t('{0} · {1} в сети', { 0: app.server.name, 1: online.length }) : app.server.name} onBack={() => close('members', () => setMembers(false))} />
          <div className="m-members-list glass">
            <div className="m-members-scroll">
            <div className="section-title overline">{t('В сети: ')}{online.length}</div>
            {online.map((m) => (
              <MemberRow
                key={m.username}
                name={m.username}
                me={m.username === app.name}
                status={m.status}
                sub={app.voiceWhere(m.username) ? t('В голосовом · {0}', { 0: app.voiceWhere(m.username)!.name }) : presenceLine(m.status, m.lastSeen)}
                onClick={() => openProfile(m.username)}
              />
            ))}
            {app.membersOffline.length > 0 && <div className="section-title overline">{t('Не в сети: ')}{app.membersOffline.length}</div>}
            {app.membersOffline.map((m) => (
              <MemberRow
                key={m.username}
                name={m.username}
                me={m.username === app.name}
                status="offline"
                sub={presenceLine('offline', m.lastSeen)}
                onClick={() => openProfile(m.username)}
              />
            ))}
            </div>
          </div>
          </Hold>
        </div>
      )}

      {card && (
        <MemberCard
          app={app}
          key={card}
          sheet
          serverIcon={app.server}
          serverOwner={cardMember?.serverOwner}
          onCall={() => void startCall(card)}
          name={card}
          me={card === app.name}
          at={{ x: 0, y: 0 }}
          status={cardMember?.status ?? app.statusOf(card)}
          serverName={app.server.name}
          since={cardMember?.joinedAt ? new Date(cardMember.joinedAt) : new Date()}
          onClose={() => setCard(null)}
          full={(sheetNickname) => (
            <ProfileDetails app={app} name={card} sheetSince={cardMember?.joinedAt ?? ''} serverOwner={cardMember?.serverOwner}
              sheetNickname={sheetNickname} onClose={() => setCard(null)} hideActions={card === app.name} />
          )}
          onProfile={() => {
            const mine = card === app.name;
            setCard(null);
            if (mine) setSettings('account-edit');
            else openProfile(card);
          }}
        />
      )}

      {settingsHome && (
        <div className={'m-settings' + belowVoice + slide('home')}>
          <Head title={t('Настройки')} onBack={() => close('home', () => setSettingsHome(false))} />
          <SpringScroll className="m-settings-home">
            <div className="m-list glass m-account-row">
              <Avatar name={app.name} size={56} status={app.status} />
              <span className="info">
                <b>{app.name}</b>
                <span>{handleOf(app.name)}</span>
              </span>
            </div>
            <div className="overline m-group-title">{t('Настройки пользователя')}</div>
            <div className="m-list glass">
              {USER_NAV.slice(0, USER_NAV.findIndex((x) => x.group)).map((n) => (
                <div className="m-settings-row" key={n.id}>
  <button className="m-item" {...springItem(() => setSettings(n.id))}>
                    <Icon name={n.icon} />
                    <span className="grow">{n.label}</span>
                    <Icon name="chevron-right" size={18} />
                  </button>
                </div>
              ))}
            </div>
            <div className="overline m-group-title">{t('Приложение')}</div>
            <div className="m-list glass">
              {USER_NAV.slice(USER_NAV.findIndex((x) => x.group)).map((n) => (
                <div className="m-settings-row" key={n.id}>
  <button className="m-item" {...springItem(() => setSettings(n.id))}>
                    <Icon name={n.icon} />
                    <span className="grow">{n.label}</span>
                    <Icon name="chevron-right" size={18} />
                  </button>
                </div>
              ))}
            </div>
            <div className="m-list glass">
              <button className="m-item danger" {...springItem(app.logout)}>
                <Icon name="logout" />
                <span className="grow">{t('Выйти')}</span>
              </button>
            </div>
          </SpringScroll>
        </div>
      )}

      {serverHome && (
        <div className={'m-settings' + belowVoice + slide('shome')}>
          <Hold hold={holdUnder.current}>
          <Head title={t('Настройки сервера')} onBack={() => close('shome', () => setServerHome(false))} />
          <SpringScroll className="m-settings-home">
            <div className="m-list glass">
              {serverNav.filter((n) => !n.group && n.id !== 'moderation').map((n) => (
                <div className="m-settings-row" key={n.id}>
  <button

                    className="m-item"
                    data-ico={n.icon}
                    onPointerDown={(e) => springPointerDown(e, e.currentTarget, .68)}
                    onClick={(e) => {
                      springNavigate(e, () => setServerSection(n.id), .68);
                    }}
                  >
                    <span className="si">{n.icon === 'settings' ? <SlidersIcon /> : n.icon === 'chats' ? <ChatsIcon /> : <Icon name={n.icon} />}</span>
                    <span className="grow">{n.label}</span>
                    <Icon name="chevron-right" size={18} />
                  </button>
                </div>
              ))}
            </div>
            {serverNav.some((n) => n.group) && <>
            <div className="overline m-group-title">{t('Модерация')}</div>
            <div className="m-list glass">
              {serverNav.filter((n) => n.group || n.id === 'moderation').map((n) => (
                <div className="m-settings-row" key={n.id}>
  <button

                    className="m-item"
                    data-ico={n.icon}
                    onPointerDown={(e) => springPointerDown(e, e.currentTarget, .68)}
                    onClick={(e) => {
                      springNavigate(e, () => setServerSection(n.id), .68);
                    }}
                  >
                    <span className="si">{n.icon === 'settings' ? <SlidersIcon /> : n.icon === 'chats' ? <ChatsIcon /> : <Icon name={n.icon} />}</span>
                    <span className="grow">{n.label}</span>
                    <Icon name="chevron-right" size={18} />
                  </button>
                </div>
              ))}
            </div>
            </>}
          </SpringScroll>
          </Hold>
        </div>
      )}

      {serverSettings && (
        <div className={'m-settings' + belowVoice + slide('ssec')}>
          <Hold hold={holdUnder.current}>
          <Head title={serverSectionTitle(serverSettings)} swapKey={serverSettings}
            fromTitle={serverSettings === 'overview-edit' ? t('Обзор') : serverHome ? t('Настройки сервера') : undefined}
            onBack={() => {
              if (serverSettings === 'overview-edit' && !stageRef.current?.hasAttribute('data-swiped')) setServerSection('overview');
              else close('ssec', () => setServerSection(null));
            }} />
          <SpringScroll className="settings-body" style={{ overflowY: 'auto' }}>
            <ServerSettingsBody app={app} section={serverSettings} onSection={setServerSection} />
          </SpringScroll>
          </Hold>
        </div>
      )}

      {settings && (
        <div className={'m-settings' + (settings === 'appearance' ? ' m-appearance' : settings === 'notifications' ? ' m-notifications' : '') + (accountOverCall ? ' account-over-call' : '') + belowVoice + slide('settings')}
          data-account-edit={settings === 'account-edit' || undefined}>
          <Head title={userSectionTitle(settings)} fromTitle={settingsHome ? t('Настройки') : undefined} onBack={() => close('settings', () => setSettings(null))} />
          <SpringScroll className="settings-body" style={{ overflowY: 'auto' }}>
            <UserSettingsBody app={app} section={settings} onSection={setSettings} />
          </SpringScroll>
        </div>
      )}
      {widgetRoom && (
        <DirectConversation app={app} mobile room={widgetRoom} covered={directEntering} onBack={() => closeWidget()}
          screen={{ chat: 'm-full m-full-chat m-widget-call' + slide('widget-call'), info: slide('info'), closeInfo: (done) => close('info', done), openAccount: () => openProfile(app.name) }} />
      )}
      </div>
    </div>
  );
}
