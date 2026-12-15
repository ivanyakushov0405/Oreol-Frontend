import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { AppState } from '../../app/useAppState';
import { DirectCallBadge, DirectUnreadBadge, inviteFriends } from '../chat/DirectChats';
import { Icon, LogoPeople } from '../../shared/icons';
import { serverBackground, type ServerId } from '../../shared/model';
import { useVoiceServerRosters, voiceBadgeCount } from '../voice/useVoice';
import { t } from '../../shared/i18n';
import { serverUnreadCount, UnreadBadge } from '../chat/unread';
import { serverMuteKey, setMuted, useMutedRooms } from '../notifications/mute';
import { LeaveServerDialog } from '../settings/ServerSettings';
import { savedServerOrder, saveServerOrder, sortServers } from './serverOrder';

const EDGE_FADE = 12;
const ICON_CLEARANCE = 6;
const RAIL_HOLD_MS = 280;

export function Rail({
  app,
  home,
  onHome,
  onServer,
  onCreateServer,
  noHome,
}: {
  app: AppState;
  home: boolean;
  onHome: () => void;
  onServer: (id: ServerId) => void;
  onCreateServer: () => void;
  noHome?: boolean;
}) {
  const inVoice = app.voice.state === 'connected';
  const mutedRooms = useMutedRooms();
  const rosters = useVoiceServerRosters(app.servers.map((s) => s.id));
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [menu, setMenu] = useState<{ id: ServerId; x: number; y: number; focus?: DOMRect } | null>(null);
  const [leaveServer, setLeaveServer] = useState<AppState['server'] | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuServer = menu && app.serverById(menu.id);
  const popup = menu && menuServer ? { text: menuServer.name, x: menu.x, y: menu.y } : tip;
  const orderKey = `oreol.server-order.${app.me.id}`;
  const [order, setOrder] = useState(() => savedServerOrder(orderKey));
  const [dragging, setDragging] = useState<ServerId | null>(null);
  const dragCleanup = useRef<() => void>(() => {});
  const reorderPositions = useRef(new Map<HTMLElement, number>());
  const skipClick = useRef(false);
  const servers = sortServers(app.servers, order);
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    for (const [row, before] of reorderPositions.current) {
      if (!row.isConnected) continue;
      const delta = before - row.getBoundingClientRect().top;
      if (delta) row.animate([{ transform: `translateY(${delta}px)` }, { transform: 'none' }], { duration: 160, easing: 'ease-out' });
    }
    reorderPositions.current.clear();
  }, [order]);
  useEffect(() => () => dragCleanup.current(), []);
  useEffect(() => setOrder(savedServerOrder(orderKey)), [orderKey]);
  const openMenu = (id: ServerId, avatar: HTMLButtonElement, touch = false) => {
    const rect = avatar.getBoundingClientRect();
    setTip(null);
    setMenu({
      id,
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
      if (event.key === 'Escape') setMenu(null);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', close);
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
    const touch = event.pointerType === 'touch' || event.pointerType === 'pen';
    if (!touch && servers.length < 2) return;
    if (!touch) event.preventDefault();
    const avatar = event.currentTarget;
    const { pointerId, clientX, clientY } = event;
    let held = false;
    let moving = false;
    const initial = servers.map((server) => server.id);
    let next = initial;
    const timer = window.setTimeout(() => {
      held = true;
      skipClick.current = true;
      if (touch) openMenu(id, avatar, true);
      else {
        moving = true;
        setDragging(id);
        setMenu(null);
        setTip(null);
      }
    }, RAIL_HOLD_MS);
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (!held) {
        if (Math.hypot(e.clientX - clientX, e.clientY - clientY) > 8) finish(false);
        return;
      }
      if (e.cancelable) e.preventDefault();
      if (!moving) {
        if (servers.length < 2 || Math.abs(e.clientY - clientY) < 10 || Math.abs(e.clientY - clientY) < Math.abs(e.clientX - clientX)) return;
        moving = true;
        setDragging(id);
        setMenu(null);
      }
      const list = listRef.current;
      if (!list) return;
      const rows = list.querySelectorAll<HTMLButtonElement>('[data-server-id]');
      const frame = list.getBoundingClientRect();
      if (e.clientY < frame.top + 20) list.scrollTop -= 10;
      else if (e.clientY > frame.bottom - 20) list.scrollTop += 10;
      const from = next.indexOf(id);
      const to = Array.from(rows).filter((row) => {
        if (row.dataset.serverId === id) return false;
        return e.clientY >= frame.top + row.offsetTop - list.scrollTop + row.offsetHeight / 2;
      }).length;
      if (to === from) return;
      next = next.filter((key) => key !== id);
      next.splice(to, 0, id);
      reorderPositions.current = new Map(Array.from(rows, (row) => [row, row.getBoundingClientRect().top]));
      setOrder(next);
    };
    const finish = (commit: boolean) => {
      window.clearTimeout(timer);
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', cancel);
      document.removeEventListener('touchmove', stopScroll);
      dragCleanup.current = () => {};
      if (!moving) return;
      setDragging(null);
      if (!commit) { setOrder(initial); return; }
      saveServerOrder(orderKey, next);
    };
    const up = (e: PointerEvent) => { if (e.pointerId === pointerId) finish(true); };
    const cancel = (e: PointerEvent) => { if (e.pointerId === pointerId) finish(false); };
    const stopScroll = (e: TouchEvent) => { if (held && e.cancelable) e.preventDefault(); };
    document.addEventListener('pointermove', move, { passive: false });
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', cancel);
    document.addEventListener('touchmove', stopScroll, { passive: false });
    dragCleanup.current = () => finish(false);
  };
  const updateEdges = (el: HTMLDivElement) => {
    el.style.setProperty('--fade-top', el.scrollTop > 1 ? `${EDGE_FADE}px` : '0px');
    el.style.setProperty('--fade-bottom', el.scrollHeight - el.clientHeight - el.scrollTop > 1 ? `${EDGE_FADE}px` : '0px');
  };
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    updateEdges(el);
    const observer = new ResizeObserver(() => updateEdges(el));
    observer.observe(el);
    return () => observer.disconnect();
  }, [app.servers.length, noHome]);
  useLayoutEffect(() => {
    const list = listRef.current;
    const selected = list?.querySelector('.server-icon.on');
    if (!list || !selected) return;
    const frame = list.getBoundingClientRect();
    const icon = selected.getBoundingClientRect();
    const inset = Math.min(EDGE_FADE + ICON_CLEARANCE, Math.max(0, (frame.height - icon.height) / 2));
    if (icon.top < frame.top + inset) list.scrollTop += icon.top - frame.top - inset;
    else if (icon.bottom > frame.bottom - inset) list.scrollTop += icon.bottom - frame.bottom + inset;
    updateEdges(list);
  }, [app.serverId, home]);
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
  return (
    <nav className="rail glass">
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
      <div className="rail-scroll" ref={listRef} onScroll={(e) => {
        updateEdges(e.currentTarget);
        setTip(null);
      }}>
      {servers.map((s) => {
        const n = voiceBadgeCount(s.id, rosters[s.id], app.name, app.voice);
        return (
        <button
          key={s.id}
          className={'server-icon' + (s.id === app.serverId && !home ? ' on' : '')}
          style={{ background: serverBackground(s) }}
          aria-label={s.name}
          aria-haspopup="menu"
          data-server-id={s.id}
          data-server-muted={mutedRooms.has(serverMuteKey(s.id)) || undefined}
          data-rail-dragging={dragging === s.id || undefined}
          {...hover(s.name, s.id)}
          onPointerDown={(e) => startDrag(e, s.id)}
          onContextMenu={(e) => {
            e.preventDefault();
            if (dragging || (e.nativeEvent as PointerEvent).pointerType === 'touch' || (e.nativeEvent as PointerEvent).pointerType === 'pen') return;
            if (menu?.id !== s.id || !menu.focus) openMenu(s.id, e.currentTarget);
          }}
          onClick={(e) => {
            if (e.detail && skipClick.current) { skipClick.current = false; return; }
            setMenu(null);
            onServer(s.id);
          }}
        >
          {!s.avatar && s.short}
          <UnreadBadge n={serverUnreadCount(app, s, mutedRooms)} className="server-unread" rooms={s.channels.map((c) => c.room)} />
          {n > 0 && (
            <span className={'voice-badge' + (inVoice && app.voice.server === s.id ? ' mine' : '')}>
              <Icon name="mic" size={12} />
              {n}
            </span>
          )}
        </button>
        );
      })}
      </div>
      <button
        className="rail-add"
        aria-label={t('Создать сервер')}
        {...hover(t('Создать сервер'))}
        onClick={() => {
          setTip(null);
          onCreateServer();
        }}
      >
        <Icon name="plus" />
      </button>
      {popup && createPortal(
        <div key={popup.text} className="rail-popup">
        {menu?.focus && menuServer && <>
          <div className="msg-menu-backdrop msg-focus rail-menu-backdrop" aria-hidden="true" />
          <div className={'server-icon rail-menu-avatar' + (menuServer.id === app.serverId && !home ? ' on' : '')} aria-hidden="true"
            style={{ left: menu.focus.left, top: menu.focus.top, width: menu.focus.width, height: menu.focus.height, background: serverBackground(menuServer) }}>
            {!menuServer.avatar && menuServer.short}
          </div>
        </>}
        <div ref={menuRef} className={'rail-tip' + (menuServer ? ' rail-menu' : '')} style={{ left: popup.x, top: popup.y }}>
          <div className="rail-tip-title">{popup.text}</div>
          {menuServer && <div className="rail-menu-reveal"><div className="rail-menu-items" role="menu" aria-label={menuServer.name}>
          {menuServer.private === false && <button type="button" role="menuitem" onClick={() => {
            setMenu(null);
            inviteFriends(menuServer.id);
          }}><Icon name="plus" size={16} />{t('Пригласить друзей')}</button>}
          <button type="button" role="menuitem" onClick={() => {
            setMenu(null);
            app.setNicknameServer(menuServer);
          }}><Icon name="pencil" size={16} />{t('Изменить ник на сервере')}</button>
          <button type="button" role="menuitem" onClick={() => {
            const key = serverMuteKey(menuServer.id);
            setMuted(key, !mutedRooms.has(key));
            setMenu(null);
          }}><Icon name={mutedRooms.has(serverMuteKey(menuServer.id)) ? 'bell' : 'bell-off'} size={16} />
            {mutedRooms.has(serverMuteKey(menuServer.id)) ? t('Включить уведомления сервера') : t('Заглушить сервер')}
          </button>
          {menuServer.ownerId !== app.me.id && <>
            <div className="rail-menu-separator" role="separator" />
            <button type="button" role="menuitem" className="danger" onClick={() => { setLeaveServer(menuServer); setMenu(null); }}>
              <Icon name="logout" size={16} />{t('Выйти с сервера')}
            </button>
          </>}
          </div></div>}
        </div></div>, document.body,
      )}
      {leaveServer && <LeaveServerDialog app={app} server={leaveServer} onClose={() => setLeaveServer(null)} />}
    </nav>
  );
}
