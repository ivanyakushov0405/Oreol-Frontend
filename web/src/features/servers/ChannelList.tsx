import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppState } from '../../app/useAppState';
import { Icon } from '../../shared/icons';
import type { Category, Channel, Server } from '../../shared/model';
import { justArrived, roomUnread, UnreadBadge } from '../chat/unread';
import { VoiceUserRow } from '../voice/VoiceUserRow';
import { Elapsed } from '../voice/VoiceStatus';
import { usePeerAnim } from '../voice/peerAnim';
import type { Roster } from '../voice/useVoice';
import { t } from '../../shared/i18n';
import { useMuted } from '../notifications/mute';
import { CreateChannelDialog } from './CreateChannel';
import { RoomListMenu, useRoomMenu } from '../chat/RoomListMenu';

export function MutedMark({ room }: { room: string }) {
  if (!useMuted(room)) return null;
  return (
    <span className="ch-muted" title={t('Уведомления выключены')} aria-label={t('Уведомления выключены')}>
      <Icon name="bell-off" size={18} />
    </span>
  );
}

type OnUser = (name: string, row: HTMLElement) => void;

const channelPointer = {
  onPointerMove: (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'mouse') event.currentTarget.dataset.channelHover = '';
  },
  onPointerLeave: (event: React.PointerEvent<HTMLButtonElement>) => {
    delete event.currentTarget.dataset.channelHover;
  },
  onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
    delete event.currentTarget.dataset.channelHover;
  },
};

export function VoiceChannelRow({ app, c, active, roster, onOpen, onUser, menuProps }: {
  app: AppState;
  c: Channel;
  active?: boolean;
  roster?: Roster;
  onOpen?: (c: Channel) => void;
  onUser?: OnUser;
  menuProps?: React.ButtonHTMLAttributes<HTMLButtonElement>;
}) {
  const users = app.usersIn(c.room, roster);
  const startedAt = app.voiceStartedAt(c.room, roster);
  const mine = app.voice.state !== 'idle' && app.voice.channel === c.room;
  // Animate only when someone else joins or leaves; on our own join/leave the list switches source and must not jump.
  const rows = usePeerAnim(users, (p) => p.identity, `${c.room}:${app.voiceSourceOf(c.room)}`, 1500);
  const className = 'channel' + (active ? ' on' : '') + (mine ? ' mine' : '');
  const label = <>
    <Icon name="voice" size={18} />
    <span className="name">{c.name}</span>
    <ChannelBadges app={app} room={c.room} />
    {startedAt !== null && <span className="ch-voice-time"><Elapsed from={startedAt} /></span>}
  </>;
  return (
    <div>
      {onOpen ? <button type="button" {...channelPointer} {...menuProps} className={className}
        data-voice-unjoined={!(mine && app.voice.state === 'connected') || undefined} onClick={() => onOpen(c)}>{label}</button>
        : <div className={className}>{label}</div>}
      {rows.length > 0 && (
        <div className="voice-users" {...(!onOpen ? { inert: '' } : {})}>
          {rows.map((r) => (
            <VoiceUserRow key={r.key} p={r.item} anim={r.anim} onOpen={onUser} />
          ))}
        </div>
      )}
    </div>
  );
}

const LS_COLLAPSED = 'oreol.collapsed';
type Collapsed = Record<string, number[]>;
const readCollapsed = (): Collapsed => {
  try {
    return JSON.parse(localStorage.getItem(LS_COLLAPSED) || '{}') as Collapsed;
  } catch {
    return {};
  }
};

/** Categories folded in the panel, per server, kept across reloads. */
function useCollapsed(serverId: string, remember: boolean) {
  const [all, setAll] = useState(readCollapsed);
  const list = all[serverId] ?? [];
  const toggle = (id: number) =>
    setAll((prev) => {
      const cur = prev[serverId] ?? [];
      const next = { ...prev, [serverId]: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] };
      if (!next[serverId].length) delete next[serverId];
      if (!remember) return next;
      try {
        localStorage.setItem(LS_COLLAPSED, JSON.stringify(next));
      } catch {
        // Storage off: folding still works until reload.
      }
      return next;
    });
  return { isCollapsed: (id: number) => list.includes(id), toggle };
}

export function SectionHead({ title, collapsed, onToggle, onAdd }: { title: string; collapsed: boolean; onToggle: () => void; onAdd?: () => void }) {
  return (
    <div className="section-title overline ch-head">
      <button type="button" className={'ch-fold' + (collapsed ? ' folded' : '')} aria-expanded={!collapsed} onClick={onToggle}>
        <Icon name="chevron-down" size={14} />
        <span>{title}</span>
      </button>
      {onAdd && <button type="button" className="icon-btn ch-add" title={t('Создать канал')} aria-label={t('Создать канал')} onClick={onAdd}>
        <Icon name="plus" size={22} />
      </button>}
    </div>
  );
}

export function ChannelBadges({ app, room }: { app: AppState; room: string }) {
  const chat = room === app.general.room ? app.general : room === app.lobby.room ? app.lobby : null;
  const { n, at } = roomUnread(app, chat, room);
  if (!n) return null;
  return (
    <span className="ch-badges">
      {at > 0 && (
        <span key={'@' + at} className={'badge unread-badge mention-badge' + (justArrived([room]) ? '' : ' still')} title={t('Упоминаний: {0}', { 0: at })}>
          <Icon name="at" size={12} />
        </span>
      )}
      <UnreadBadge n={n} rooms={[room]} />
    </span>
  );
}

type ChannelGroup = { key: string; cat: Category | null; channels: Channel[] };

export function channelGroups(server: Server): ChannelGroup[] {
  const cats = server.categories ?? [];
  const catIds = new Set(cats.map((cat) => cat.id));
  const groups: ChannelGroup[] = [
    ...server.channels.filter((c) => c.category == null || !catIds.has(c.category))
      .map((c) => ({ key: `ch:${c.id}`, cat: null, channels: [c] })),
    ...cats.map((cat) => ({ key: `cat:${cat.id}`, cat, channels: server.channels.filter((c) => c.category === cat.id) })),
  ];
  const order = new Map(server.rootOrder?.map((key, index) => [key, index]));
  return groups.sort((a, b) => (order.get(a.key) ?? -1) - (order.get(b.key) ?? -1));
}

export function ChannelList({
  app,
  active,
  onOpen,
  onUser,
  header,
  roster,
  mobile = false,
}: {
  app: AppState;
  active: string | null;
  onOpen?: (c: Channel) => void;
  /** A person in a voice channel was clicked; without it their profile opens. */
  onUser?: OnUser;
  header: ReactNode;
  roster?: Roster;
  mobile?: boolean;
}) {
  const [creating, setCreating] = useState<{ kind: Channel['kind']; category: number | null } | null>(null);
  const canManageChannels = !!onOpen && app.server.ownerId === app.me.id;
  const { menu, setMenu, bindings } = useRoomMenu();
  const row = (c: Channel) => {
    if (c.kind === 'voice') return <VoiceChannelRow key={c.id} app={app} c={c} active={active === c.id} roster={roster} onOpen={onOpen} onUser={onUser}
      menuProps={onOpen ? bindings({ room: c.room, joinVoice: () => onOpen(c) }) : undefined} />;
    const className = 'channel' + (active === c.id ? ' on' : '');
    const label = <>
      <Icon name={c.welcome ? 'chat-join' : 'chats'} size={18} />
      <span className="name">{c.name}</span>
      <MutedMark room={c.room} />
      <ChannelBadges app={app} room={c.room} />
    </>;
    return onOpen ? <button key={c.id} {...channelPointer} className={className} onClick={() => onOpen(c)} {...bindings({ room: c.room })}>{label}</button>
      : <div key={c.id} className={className}>{label}</div>;
  };
  const server = app.server;
  const withBanner = Boolean(server.banner);
  const groups = useMemo(() => channelGroups(server), [server]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const list = contentRef.current ?? scroll;
    const banner = scroll.querySelector<HTMLElement>(':scope > .server-channel-banner');
    const serverHead = scroll.querySelector<HTMLElement>(':scope > .sidebar-head');
    // Paired transforms keep the clipping edge on the scroll timeline.
    const scrollClip = CSS.supports('view-timeline-inset', '1px 0px') && CSS.supports('animation-range', 'exit-crossing');
    const sections = Array.from(list.children).flatMap((group) => {
      const [head, body] = group.children;
      return group.classList.contains('ch-group') && head instanceof HTMLElement && body instanceof HTMLElement ? [{ head, body }] : [];
    });
    if (!sections.length && !banner) return;

    let clipped: HTMLElement | undefined;
    let collapseDistance = 1;
    let collapse = -1;
    let headerOverlap = 0;
    const update = () => {
      if (banner && serverHead) {
        const scrollTop = scroll.scrollTop;
        const progress = Math.min(1, Math.max(0, scrollTop / collapseDistance));
        if (progress !== collapse) {
          collapse = progress;
          scroll.style.setProperty('--server-header-collapse', `${progress * 100}%`);
        }
        if (!scrollClip) {
          const overlap = Math.max(0, scrollTop - collapseDistance);
          if (overlap !== headerOverlap) {
            headerOverlap = overlap;
            if (overlap) list.style.setProperty('--server-header-clip', `inset(${overlap}px -12px -12px)`);
            else list.style.removeProperty('--server-header-clip');
          }
        }
      }
      if (scrollClip) return;
      // Sticky headers share the panel background, so clip rows where they pass underneath.
      const top = serverHead?.getBoundingClientRect().bottom ?? scroll.getBoundingClientRect().top;
      for (const { head, body } of sections) {
        const bottom = head.getBoundingClientRect().bottom;
        if (bottom <= top) continue;
        const overlap = bottom - body.getBoundingClientRect().top;
        if (overlap <= 0) break;
        if (clipped !== body) clipped?.style.removeProperty('--channel-clip');
        body.style.setProperty('--channel-clip', `inset(${overlap}px -12px -12px)`);
        clipped = body;
        return;
      }
      clipped?.style.removeProperty('--channel-clip');
      clipped = undefined;
    };
    const measure = () => {
      if (banner && serverHead) collapseDistance = Math.max(1, banner.offsetHeight - serverHead.offsetHeight);
      if (scrollClip) {
        for (const { head, body } of sections) body.style.setProperty('--channel-category-height', `${head.offsetHeight}px`);
      }
      update();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(scroll);
    if (banner) observer.observe(banner);
    if (serverHead) observer.observe(serverHead);
    if (scrollClip) {
      for (const { head } of sections) observer.observe(head);
    } else {
      for (const child of list.children) observer.observe(child);
    }
    if (banner || !scrollClip) scroll.addEventListener('scroll', update, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      scroll.removeEventListener('scroll', update);
      if (banner) {
        scroll.style.removeProperty('--server-header-collapse');
        list.style.removeProperty('--server-header-clip');
      }
      clipped?.style.removeProperty('--channel-clip');
    };
  }, [groups, mobile, withBanner]);
  const fold = useCollapsed(app.server.id, !!onOpen);
  // A folded category still shows the chat that is open, voice channels with people and the one we are in.
  const keep = (c: Channel) =>
    c.id === active || (c.kind === 'voice' && (app.usersIn(c.room, roster).length > 0 || (app.voice.state !== 'idle' && app.voice.channel === c.room)));
  const content = (
    <>
      {menu && <RoomListMenu target={menu} close={() => setMenu(undefined)}
        leaveVoice={app.voice.state !== 'idle' && app.voice.channel === menu.room ? app.voice.leave : undefined}
        onError={(message) => app.notify(message, 'error')} />}
      {groups.map(({ cat, channels }) => {
        if (!cat) return channels.map(row);
        const folded = fold.isCollapsed(cat.id);
        const kept = new Set(channels.filter(keep).map((c) => c.id));
        const foldTime = Math.min(540, 280 + Math.max(0, channels.length - kept.size - 4) * 9);
        return (
          <div key={cat.id} className={'ch-group' + (folded ? ' folded' : '')} style={{ '--fold-time': `${foldTime}ms` } as React.CSSProperties}>
            <SectionHead
              title={cat.name}
              collapsed={folded}
              onToggle={() => fold.toggle(cat.id)}
              onAdd={canManageChannels ? () => setCreating({ kind: cat.base === 'voice' ? 'voice' : 'text', category: cat.id }) : undefined}
            />
            <div className="ch-group-fold" data-keep={kept.size > 0 || undefined}>
              <div className="ch-group-inner">
                {channels.map((c) => {
                  const hidden = folded && !kept.has(c.id);
                  return (
                    // Folded channels stay out of the Tab order.
                    <div key={c.id} className={'ch-item' + (hidden ? ' hidden' : '')} {...(hidden ? { inert: '' } : {})}>
                      <div>{row(c)}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        );
      })}
      {canManageChannels && creating && (
        <CreateChannelDialog server={app.server} kind={creating.kind} category={creating.category} onClose={() => setCreating(null)}
          onCreated={(channel) => { if (channel.kind === 'text') onOpen?.(channel); }} />
      )}
    </>
  );
  const list = mobile || withBanner ? <div ref={contentRef} className={'channel-list-content' + (mobile ? ' srv-channels' : '')}>
    {content}
  </div> : content;
  return (
    <>
      {!withBanner && header}
      <div ref={scrollRef} className="sidebar-scroll channel-scroll" data-server-banner={withBanner || undefined}>
        {withBanner && header}
        {withBanner ? <div className="channel-list-window"><div className="channel-list-edge">{list}</div></div> : list}
      </div>
    </>
  );
}
