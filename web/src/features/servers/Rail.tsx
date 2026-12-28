import { ServerAvatarPhoto } from './ServerImages';
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { AppState } from '../../app/useAppState';
import { DirectCallBadge, DirectUnreadBadge } from '../chat/DirectChats';
import { Icon, LogoPeople, type IconName } from '../../shared/icons';
import { serverBackground, type Channel, type ServerId } from '../../shared/model';
import { useVoiceServerRosters, voiceBadgeCount, type Roster } from '../voice/useVoice';
import { t } from '../../shared/i18n';
import { serverUnreadCount, UnreadBadge } from '../chat/unread';
import { serverMuteKey, setMuted, useMutedRooms } from '../notifications/mute';
import { LeaveServerDialog } from '../settings/ServerSettings';
import { savedServerOrder, saveServerOrder, sortServers } from './serverOrder';
import { useDirectRowSwipe } from '../chat/directRowSwipe';
import { SwipeRowAction } from '../chat/SwipeRowAction';
import { ProfileNames } from '../members/Nick';
import { VoiceChannelRow } from './ChannelList';
import { ServerPresenceCounts, ServerPrivacyLock } from './ServerCard';
import { SCROLL_EDGE_FADE, useScrollEdgeFade } from '../../shared/ui/useScrollEdgeFade';
import { ListContextMenu } from '../../shared/ui/ListContextMenu';
import { SearchField } from '../../shared/ui/SearchField';
import { ServerPreview } from './ServerPreview';
import { ServerSearchResults } from './ServerSearch';
import { haptic } from '../../shared/haptic';
import { LONG_PRESS_MS } from '../chat/mentions';

const ICON_CLEARANCE = 6;
const RAIL_HOLD_MS = 280;
const EMPTY_ROSTER: Roster = {};

export function Rail({
  app,
  home,
  onHome,
  onServer,
  onInvites,
  onVoiceChannel,
  onCreateServer,
  noHome,
  expanded,
  scrollRef,
  listState,
  rosters: sharedRosters,
}: {
  app: AppState;
  home: boolean;
  onHome: () => void;
  onServer: (id: ServerId) => void;
  onInvites: (id: ServerId) => void;
  onVoiceChannel?: (id: ServerId, channel: Channel) => void;
  onCreateServer: () => void;
  noHome?: boolean;
  expanded?: boolean;
  scrollRef?: RefObject<HTMLDivElement>;
  listState?: { query: string; top: number };
  rosters?: Record<string, Roster>;
}) {
  const inVoice = app.voice.state === 'connected';
  const mutedRooms = useMutedRooms();
  const localRosters = useVoiceServerRosters(sharedRosters ? [] : app.servers.map((s) => s.id));
  const rosters = sharedRosters ?? localRosters;
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [menu, setMenu] = useState<{ id: ServerId; x: number; y: number; expanded: boolean; focus?: DOMRect } | null>(null);
  const [leaveServer, setLeaveServer] = useState<AppState['server'] | null>(null);
  const [previewId, setPreviewId] = useState<ServerId | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuServer = menu?.expanded === !!expanded ? app.serverById(menu.id) : undefined;
  const previewServer = previewId ? app.serverById(previewId) : undefined;
  const popup = expanded ? null : menu && menuServer ? { text: menuServer.name, x: menu.x, y: menu.y } : tip;
  const orderKey = `oreol.server-order.${app.me.id}`;
  const [order, setOrder] = useState(() => savedServerOrder(orderKey));
  const [query, setQuery] = useState(listState?.query ?? '');
  const [dragging, setDragging] = useState<ServerId | null>(null);
  const [lifted, setLifted] = useState<{ id: ServerId; row: HTMLButtonElement; rect: DOMRect } | null>(null);
  const [foldingVoice, setFoldingVoice] = useState<ServerId | null>(null);
  const pendingVoice = useRef<{ fold: HTMLElement; start: () => void } | null>(null);
  const liftHost = useRef<HTMLDivElement>(null);
  const liftOffset = useRef('');
  const dragCleanup = useRef<() => void>(() => {});
  const reorderPositions = useRef(new Map<HTMLElement, number>());
  const skipClick = useRef(false);
  const servers = sortServers(app.servers, order);
  const filter = expanded ? query.trim().toLocaleLowerCase() : '';
  const visibleServers = filter ? servers.filter((server) => server.name.toLocaleLowerCase().includes(filter)) : servers;
  const canReorder = !filter && servers.length > 1;
  const ownListRef = useRef<HTMLDivElement>(null);
  const listRef = scrollRef ?? ownListRef;
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!listState || !list) return;
    list.scrollTop = listState.top;
    return () => { listState.top = list.scrollTop; };
  }, [listRef, listState]);
  useDirectRowSwipe(listRef, !!expanded);
  useLayoutEffect(() => {
    const positions = reorderPositions.current;
    reorderPositions.current = new Map();
    if (!positions.size || (expanded && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
    const shifts = Array.from(positions, ([row, before]) => ({ row, delta: before - row.getBoundingClientRect().top }));
    for (const { row, delta } of shifts) {
      if (!row.isConnected) continue;
      if (delta) row.animate([{ transform: `translateY(${delta}px)` }, { transform: 'none' }],
        { duration: 160, easing: expanded ? 'cubic-bezier(.2, .8, .2, 1)' : 'ease-out' });
    }
  }, [order, expanded, dragging]);
  useLayoutEffect(() => {
    if (!lifted || !liftHost.current) return;
    const { row } = lifted;
    const clone = row.cloneNode(true) as HTMLButtonElement;
    delete clone.dataset.roomPressing;
    clone.inert = true;
    liftHost.current.replaceChildren(clone);
    liftHost.current.style.transform = liftOffset.current;
    row.dataset.serverLifted = '';
    return () => { delete row.dataset.serverLifted; };
  }, [lifted]);
  useLayoutEffect(() => {
    const pending = pendingVoice.current;
    if (!foldingVoice || !pending) return;
    const voice = pending.fold.querySelector('.server-list-voice');
    const transitions = [...pending.fold.getAnimations(), ...(voice?.getAnimations() ?? [])].filter((animation) =>
      'transitionProperty' in animation && (animation.transitionProperty === 'grid-template-rows' || animation.transitionProperty === 'opacity'));
    const start = () => {
      if (pendingVoice.current !== pending) return;
      pendingVoice.current = null;
      pending.start();
    };
    if (transitions.length) void Promise.allSettled(transitions.map((animation) => animation.finished)).then(start);
    else start();
  }, [foldingVoice]);
  useEffect(() => () => dragCleanup.current(), []);
  useEffect(() => setOrder(savedServerOrder(orderKey)), [orderKey]);
  const closeMenu = () => {
    pendingVoice.current = null;
    setFoldingVoice(null);
    setMenu(null);
    setLifted(null);
  };
  const openMenu = (id: ServerId, avatar: HTMLButtonElement, x: number, y: number, touch = false) => {
    setTip(null);
    if (expanded) {
      setMenu({ id, x, y, expanded: true });
      return;
    }
    const rect = avatar.getBoundingClientRect();
    setMenu({
      id,
      expanded: false,
      x: Math.max(8, Math.min(rect.right + 14, window.innerWidth - 218)),
      y: Math.max(25, Math.min(window.innerHeight - 145, rect.top + rect.height / 2)),
      focus: touch ? rect : undefined,
    });
  };
  useEffect(() => {
    if (!menu) return;
    const outside = (event: PointerEvent) => {
      if (event.button === 0 && !menuRef.current?.contains(event.target as Node)) setMenu(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu();
    };
    if (!menu.expanded) {
      document.addEventListener('pointerdown', outside);
      window.addEventListener('resize', close);
    }
    document.addEventListener('keydown', escape);
    function close() { setMenu(null); }
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', close);
    };
  }, [menu]);
  const startDrag = (event: RPointerEvent<HTMLButtonElement>, id: ServerId) => {
    if (event.button !== 0 || !event.isPrimary) return;
    dragCleanup.current();
    skipClick.current = false;
    if (expanded && event.currentTarget.closest('[data-row-open]')) return;
    const touch = event.pointerType === 'touch' || event.pointerType === 'pen';
    if (!expanded && !touch && !canReorder) return;
    if (!touch) event.preventDefault();
    const avatar = event.currentTarget;
    const { pointerId, clientX, clientY } = event;
    let held = false;
    let ready = false;
    let released = false;
    let moving = false;
    let queuedMove: PointerEvent | undefined;
    const initial = servers.map((server) => server.id);
    let next = initial;
    const squeeze = expanded && touch ? window.setTimeout(() => { avatar.dataset.roomPressing = ''; }, 140) : 0;
    let scrollTopInset = 0;
    let frame: DOMRect | undefined;
    let liftRect: DOMRect | undefined;
    let sections: HTMLElement[] = [];
    let targets: Array<{ section: HTMLElement; top: number; height: number }> = [];
    let lastY: number | undefined;
    let lastPlacement: { from: number; to: number; span: number } | undefined;
    let gapFollower: HTMLElement | undefined;
    const carried = avatar.closest<HTMLElement>('.server-list-section');
    let observer: ResizeObserver | undefined;
    const paintMove = (y: number) => {
      const list = listRef.current;
      if (!list || !frame || !liftRect || !carried || !targets.length) return;
      const scrollTop = list.scrollTop;
      const first = targets[0];
      const last = targets[targets.length - 1];
      const minTop = frame.top + Math.max(scrollTopInset, first.top - scrollTop);
      const maxTop = Math.min(frame.bottom, frame.top + last.top + last.height - scrollTop) - liftRect.height;
      const top = Math.max(minTop, Math.min(liftRect.top + y - clientY, maxTop));
      liftOffset.current = `translateY(${top - liftRect.top}px)`;
      if (liftHost.current) liftHost.current.style.transform = liftOffset.current;
      const middle = top + liftRect.height / 2 - frame.top + scrollTop;
      const placeholder = targets.findIndex(({ section }) => section === carried);
      if (placeholder < 0) return;
      const remaining = targets.filter(({ section }) => section !== carried);
      const to = remaining.filter(({ top, height }) => middle >= top + height / 2).length;
      const span = targets[placeholder].height;
      if (lastPlacement?.from === placeholder && lastPlacement.to === to && lastPlacement.span === span) return;
      lastPlacement = { from: placeholder, to, span };
      delete gapFollower?.dataset.serverGapEdge;
      gapFollower = remaining[to]?.section;
      if (gapFollower) gapFollower.dataset.serverGapEdge = '';
      remaining.forEach(({ section }, index) => {
        const shift = index < placeholder && index >= to ? span : index >= placeholder && index < to ? -span : 0;
        if (shift) section.style.setProperty('--server-reorder-shift', `translateY(${shift}px)`);
        else section.style.removeProperty('--server-reorder-shift');
      });
      if (to !== next.indexOf(id)) {
        next = initial.filter((key) => key !== id);
        next.splice(to, 0, id);
      }
    };
    const measureTargets = () => {
      const list = listRef.current;
      if (!list) return;
      frame = list.getBoundingClientRect();
      targets = sections.filter((section) => section.isConnected).map((section) => ({
        section, top: section.offsetTop, height: section.offsetHeight,
      }));
    };
    const beginMove = () => {
      moving = true;
      setDragging(id);
      setMenu(null);
      setTip(null);
      const list = listRef.current;
      if (list) scrollTopInset = Number.parseFloat(getComputedStyle(list).scrollPaddingTop) || 0;
      if (expanded && list) {
        sections = Array.from(list.querySelectorAll<HTMLElement>('.server-list-section'));
        gapFollower = sections[sections.findIndex((section) => section === carried) + 1];
        if (gapFollower) gapFollower.dataset.serverGapEdge = '';
        measureTargets();
        observer = new ResizeObserver(() => {
          measureTargets();
          if (lastY !== undefined) paintMove(lastY);
        });
        observer.observe(list);
        for (const section of sections) observer.observe(section);
      }
    };
    const activateHold = () => {
      ready = true;
      if (released) dragCleanup.current = () => {};
      if (expanded) {
        liftRect = (avatar.parentElement ?? avatar).getBoundingClientRect();
        liftOffset.current = '';
        delete avatar.dataset.roomPressing;
        setLifted({ id, row: avatar, rect: liftRect });
        setFoldingVoice(null);
        if (touch) haptic();
      }
      if (!touch && !expanded) beginMove();
      if (queuedMove) move(queuedMove);
      else if (touch || expanded) openMenu(id, avatar, clientX, clientY, touch);
    };
    const timer = window.setTimeout(() => {
      held = true;
      skipClick.current = true;
      const fold = carried?.querySelector<HTMLElement>(':scope > .server-list-voice-fold');
      if (fold?.offsetHeight) {
        pendingVoice.current = { fold, start: activateHold };
        setFoldingVoice(id);
      } else activateHold();
    }, expanded ? LONG_PRESS_MS : RAIL_HOLD_MS);
    const wantsMove = (e: PointerEvent) => {
      const vertical = Math.abs(e.clientY - clientY);
      return canReorder && vertical >= 10 && vertical >= Math.abs(e.clientX - clientX);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (!held) {
        if (Math.hypot(e.clientX - clientX, e.clientY - clientY) > 8) finish(false);
        return;
      }
      if (e.cancelable) e.preventDefault();
      if (!ready) {
        queuedMove = wantsMove(e) ? e : undefined;
        return;
      }
      const list = listRef.current;
      if (!list) return;
      if (!moving) {
        if (!wantsMove(e)) return;
        beginMove();
      }
      if (expanded && frame) {
        if (lastY === undefined) measureTargets();
        lastY = e.clientY;
        if (e.clientY < frame.top + scrollTopInset + 20) list.scrollTop -= 10;
        else if (e.clientY > frame.bottom - 20) list.scrollTop += 10;
        paintMove(lastY);
        return;
      }
      const rows = list.querySelectorAll<HTMLButtonElement>('[data-server-id]');
      const compactFrame = list.getBoundingClientRect();
      if (e.clientY < compactFrame.top + scrollTopInset + 20) list.scrollTop -= 10;
      else if (e.clientY > compactFrame.bottom - 20) list.scrollTop += 10;
      const from = next.indexOf(id);
      const to = Array.from(rows).filter((row) => {
        if (row.dataset.serverId === id) return false;
        const bounds = (row.closest('.server-list-section') ?? row).getBoundingClientRect();
        return e.clientY >= bounds.top + bounds.height / 2;
      }).length;
      if (to === from) return;
      next = next.filter((key) => key !== id);
      next.splice(to, 0, id);
      reorderPositions.current = new Map(Array.from(rows, (row) => [row, row.getBoundingClientRect().top]));
      setOrder(next);
    };
    const finish = (commit: boolean) => {
      window.clearTimeout(timer);
      window.clearTimeout(squeeze);
      delete avatar.dataset.roomPressing;
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', cancel);
      document.removeEventListener('touchmove', stopScroll);
      document.removeEventListener('touchend', touchEnd);
      document.removeEventListener('touchcancel', touchEnd);
      dragCleanup.current = () => {};
      observer?.disconnect();
      delete gapFollower?.dataset.serverGapEdge;
      if (held && !ready && commit && !queuedMove) {
        released = true;
        dragCleanup.current = closeMenu;
        return;
      }
      if (expanded && held && (!ready || !commit)) closeMenu();
      if (!moving) return;
      if (expanded) {
        reorderPositions.current = new Map(sections.map((section) => [section, section.getBoundingClientRect().top]));
        if (carried && liftHost.current) reorderPositions.current.set(carried, liftHost.current.getBoundingClientRect().top);
        for (const section of sections) section.style.removeProperty('--server-reorder-shift');
        if (commit && next !== initial) setOrder(next);
      }
      setLifted(null);
      setDragging(null);
      if (!commit) { setOrder(initial); return; }
      saveServerOrder(orderKey, next);
    };
    const up = (e: PointerEvent) => { if (e.pointerId === pointerId) finish(true); };
    const cancel = (e: PointerEvent) => { if (e.pointerId === pointerId) finish(false); };
    const stopScroll = (e: TouchEvent) => { if (held && e.cancelable) e.preventDefault(); };
    const touchEnd = (e: TouchEvent) => { if (!e.touches.length) finish(e.type === 'touchend'); };
    document.addEventListener('pointermove', move, { passive: false });
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', cancel);
    document.addEventListener('touchmove', stopScroll, { passive: false });
    if (expanded && touch) {
      document.addEventListener('touchend', touchEnd, { passive: true });
      document.addEventListener('touchcancel', touchEnd, { passive: true });
    }
    dragCleanup.current = () => finish(false);
  };
  useScrollEdgeFade(listRef, visibleServers.length);
  useLayoutEffect(() => {
    const list = listRef.current;
    const selected = list?.querySelector('.server-icon.on');
    if (!list || !selected) return;
    const frame = list.getBoundingClientRect();
    const icon = selected.getBoundingClientRect();
    const inset = Math.min(SCROLL_EDGE_FADE + ICON_CLEARANCE, Math.max(0, (frame.height - icon.height) / 2));
    if (icon.top < frame.top + inset) list.scrollTop += icon.top - frame.top - inset;
    else if (icon.bottom > frame.bottom - inset) list.scrollTop += icon.bottom - frame.bottom + inset;
  }, [app.serverId, home, expanded]);
  const hover = (text: string, serverId?: ServerId) => ({
    // Tooltip only for mouse: on phones every tap "hovers" and it just got in the way.
    onPointerEnter: (e: RPointerEvent<HTMLElement>) => {
      if (e.pointerType !== 'mouse' || dragging) return;
      if (menu && (!serverId || menu.id === serverId)) return;
      if (menu) setMenu(null);
      const r = e.currentTarget.getBoundingClientRect();
      setTip({ text, x: r.right + 14, y: r.top + r.height / 2 });
    },
    onPointerLeave: () => setTip(null),
  });
  const createLabel = t('Создать сервер');
  const createButton = (
    <button type="button" className="rail-add" aria-label={createLabel}
      title={expanded ? createLabel : undefined}
      {...(!expanded && hover(createLabel))}
      onClick={() => {
        setTip(null);
        onCreateServer();
      }}>
      <Icon name="plus" />
    </button>
  );
  const menuItem = (icon: IconName, label: string, action: () => void, danger = false) => (
    <button type="button" role="menuitem" className={[expanded && 'msg-menu-item', danger && 'danger'].filter(Boolean).join(' ')}
      onClick={() => { closeMenu(); action(); }}>
      <Icon name={icon} size={expanded ? 18 : 16} /><span>{label}</span>
    </button>
  );
  const menuMuted = !!menuServer && mutedRooms.has(serverMuteKey(menuServer.id));
  const menuItems = menuServer && <>
    {expanded && menuItem('eye', t('Превью'), () => setPreviewId(menuServer.id))}
    {(menuServer.private === false || menuServer.ownerId === app.me.id) &&
      menuItem('plus', t('Приглашения'), () => onInvites(menuServer.id))}
    {!expanded && menuItem('pencil', t('Изменить ник на сервере'), () => app.setNicknameServer(menuServer))}
    {menuItem(menuMuted ? 'bell' : 'bell-off', menuMuted ? t('Включить уведомления сервера') : t('Заглушить сервер'),
      () => setMuted(serverMuteKey(menuServer.id), !menuMuted))}
    {menuServer.ownerId !== app.me.id && <>
      <div className={expanded ? 'msg-menu-sep' : 'rail-menu-separator'} role="separator" />
      {menuItem('logout', t('Выйти с сервера'), () => setLeaveServer(menuServer), true)}
    </>}
  </>;
  return (
    <nav className={'rail glass' + (expanded ? ' rail-expanded' : '')}>
      {!noHome && (
        <>
          <button className={'rail-home' + (home ? ' on' : '')} aria-label={t('Чаты')} onClick={onHome} {...hover(t('Чаты'))}>
            <LogoPeople size={30} />
            <DirectCallBadge />
            <DirectUnreadBadge />
          </button>
          <div className="rail-sep" />
        </>
      )}
      {expanded && <>
        <div className="section-title overline ch-head">
          <h3><Icon name="servers" size={20} />{t('Мои сервера')}</h3>
          {createButton}
        </div>
        <SearchField label={t('Поиск серверов по названию')} maxLength={48} value={query} onChange={(value) => {
          if (listState) listState.query = value;
          setQuery(value);
        }} />
      </>}
    <div className="rail-scroll" ref={listRef} data-server-reordering={expanded && !!dragging || undefined} onScroll={() => setTip(null)}>
      {visibleServers.map((s) => {
        const background = serverBackground(s);
        const muted = mutedRooms.has(serverMuteKey(s.id)) || undefined;
        const roster = rosters[s.id] ?? EMPTY_ROSTER;
        const occupied = expanded && onVoiceChannel ? s.channels.filter((channel) =>
          channel.kind === 'voice' && app.usersIn(channel.room, roster).length > 0) : [];
        const n = voiceBadgeCount(s.id, roster, app.name, app.voice);
        const total = app.serverMemberCounts[s.id]?.total ?? s.memberCount;
        const online = app.serverMemberCounts[s.id]?.online ?? (s.id === app.serverId && app.membersReady ? app.membersOnline.length : undefined);
        const unread = serverUnreadCount(app, s, mutedRooms);
        const rooms = s.channels.map((c) => c.room);
        const icon = expanded ? null : <>
          {!s.avatar && s.short}
          <ServerAvatarPhoto server={s} />
          <UnreadBadge n={unread} className="server-unread" rooms={rooms} />
          {n > 0 && (
            <span className={'voice-badge' + (inVoice && app.voice.server === s.id ? ' mine' : '')}>
              <Icon name="mic" size={12} />
              {n}
            </span>
          )}
        </>;
        const row = (
        <button
          key={s.id}
          type="button"
          className={expanded ? 'server-list-row' : 'server-icon' + (s.id === app.serverId && !home ? ' on' : '')}
          style={expanded ? undefined : { background }}
          aria-label={expanded ? undefined : s.name}
          aria-haspopup="menu"
          data-server-id={s.id}
          data-server-muted={muted}
          data-rail-dragging={dragging === s.id || undefined}
          {...(!expanded && hover(s.name, s.id))}
          onPointerDown={(e) => startDrag(e, s.id)}
          onContextMenu={(e) => {
            e.preventDefault();
            if (dragging || (e.nativeEvent as PointerEvent).pointerType === 'touch' || (e.nativeEvent as PointerEvent).pointerType === 'pen') return;
            if (menu?.id !== s.id || !menu.focus) openMenu(s.id, e.currentTarget, e.clientX, e.clientY);
          }}
          onClick={(e) => {
            if (e.detail && skipClick.current) { skipClick.current = false; return; }
            setMenu(null);
            onServer(s.id);
          }}
        >
          {expanded ? <>
            <span className="server-icon" style={{ background }} aria-hidden="true">{!s.avatar && s.short}<ServerAvatarPhoto server={s} /></span>
            <span className="server-list-info">
              <span className="server-list-name">
                {s.private && <ServerPrivacyLock size={18} />}
                <span>{s.name}</span>
                {muted && <span className="srv-muted" title={t('Уведомления выключены')}><Icon name="bell-off" size={17} /></span>}
              </span>
              <ServerPresenceCounts voice={n} online={online} total={total} />
            </span>
            <UnreadBadge n={unread} rooms={rooms} />
            <Icon name="chevron-right" size={18} />
          </> : icon}
        </button>
        );
        if (!expanded) return row;
        const canInvite = s.private === false || s.ownerId === app.me.id;
        const canLeave = s.ownerId !== app.me.id;
        const voiceFolding = foldingVoice === s.id;
        const voiceFolded = voiceFolding || lifted?.id === s.id;
        const voiceRooms = onVoiceChannel && occupied.length > 0 && <div className="server-list-voice ch-group-inner">
          {occupied.map((channel) => (
            <VoiceChannelRow key={channel.id} app={app} c={channel} roster={roster} onOpen={(c) => onVoiceChannel(s.id, c)} />
          ))}
        </div>;
        return <div key={s.id} className="server-list-section" data-server-folding={voiceFolding || undefined}>
          <div className="direct-swipe-row">
            <div className="direct-swipe-actions">
              {canInvite && <SwipeRowAction icon="plus" label={t('Пригласить')} tone="read" onClick={() => onInvites(s.id)} />}
              <SwipeRowAction icon={muted ? 'bell' : 'bell-off'} label={t(muted ? 'Включить' : 'Заглушить')}
                title={t(muted ? 'Включить уведомления сервера' : 'Заглушить сервер')} onClick={() => setMuted(serverMuteKey(s.id), !muted)} />
              {canLeave && <SwipeRowAction icon="logout" label={t('Выйти', undefined, 'server')} title={t('Выйти с сервера')}
                tone="delete" onClick={() => setLeaveServer(s)} />}
            </div>
            {row}
          </div>
          {voiceRooms && <div className="server-list-voice-fold" data-folded={voiceFolded || undefined} {...(voiceFolded ? { inert: '' } : {})}>
            <div className="server-list-voice-clip">
              {s.id === app.serverId ? voiceRooms : <ProfileNames>{voiceRooms}</ProfileNames>}
            </div>
          </div>}
        </div>;
      })}
      {expanded && <ServerSearchResults query={query} joinedServers={app.servers} hasJoinedMatches={visibleServers.length > 0} />}
      </div>
      {!expanded && createButton}
      {expanded && lifted && createPortal(<div ref={liftHost} className="server-row-lift" aria-hidden="true" data-dragging={!!dragging || undefined}
        style={{ left: lifted.rect.left, top: lifted.rect.top, width: lifted.rect.width, height: lifted.rect.height }} />, document.body)}
      {expanded && menu && menuServer && <ListContextMenu x={menu.x} y={menu.y} anchor={lifted?.rect} label={menuServer.name} close={closeMenu}>
        {menuItems}
      </ListContextMenu>}
      {popup && createPortal(
        <div key={popup.text} className="rail-popup">
        {menu?.focus && menuServer && <>
          <div className="msg-menu-backdrop msg-focus rail-menu-backdrop" aria-hidden="true" />
          <div className={'server-icon rail-menu-avatar' + (menuServer.id === app.serverId && !home ? ' on' : '')} aria-hidden="true"
            style={{ left: menu.focus.left, top: menu.focus.top, width: menu.focus.width, height: menu.focus.height, background: serverBackground(menuServer) }}>
            {!menuServer.avatar && menuServer.short}
            <ServerAvatarPhoto server={menuServer} />
          </div>
        </>}
        <div ref={menuRef} className={'rail-tip' + (menuServer ? ' rail-menu' : '')} style={{ left: popup.x, top: popup.y }}>
          <div className="rail-tip-title">{popup.text}</div>
          {menuServer && <div className="rail-menu-reveal"><div className="rail-menu-items" role="menu" aria-label={menuServer.name}>
            {menuItems}
          </div></div>}
        </div></div>, document.body,
      )}
      {expanded && previewServer && <ServerPreview app={{ ...app, server: previewServer }} roster={rosters[previewServer.id] ?? EMPTY_ROSTER}
        onOpen={() => { setPreviewId(null); onServer(previewServer.id); }} onClose={() => setPreviewId(null)} />}
      {leaveServer && <LeaveServerDialog app={app} server={leaveServer} onClose={() => setLeaveServer(null)} />}
    </nav>
  );
}
