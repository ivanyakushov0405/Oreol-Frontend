import { useState } from 'react';
import type { AppState } from '../../app/useAppState';
import { Icon } from '../../shared/icons';
import type { Category, Channel, Server } from '../../shared/model';
import { justArrived, roomUnread, UnreadBadge } from '../chat/unread';
import { VoiceUserRow } from '../voice/VoiceUserRow';
import { usePeerAnim } from '../voice/peerAnim';
import { t } from '../../shared/i18n';
import { useMuted } from '../notifications/mute';
import { CreateChannelDialog } from './CreateChannel';
import { RoomListMenu, type RoomMenuTarget } from '../chat/RoomListMenu';

function MutedMark({ room }: { room: string }) {
  if (!useMuted(room)) return null;
  return (
    <span className="ch-muted" title={t('Уведомления выключены')} aria-label={t('Уведомления выключены')}>
      <Icon name="bell-off" size={18} />
    </span>
  );
}

type Badge = (c: Channel) => React.ReactNode;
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

function VoiceChannelRow({ app, c, active, badge, onOpen, onUser, onContextMenu }: { app: AppState; c: Channel; active: boolean; badge: Badge; onOpen: (c: Channel) => void; onUser?: OnUser; onContextMenu: React.MouseEventHandler }) {
  const users = app.usersIn(c.room);
  const mine = app.voice.state !== 'idle' && app.voice.channel === c.room;
  // Animate only when someone else joins or leaves; on our own join/leave the list switches source and must not jump.
  const rows = usePeerAnim(users, (p) => p.identity, `${c.room}:${app.voiceSourceOf(c.room)}`, 1500);
  return (
    <div>
      <button {...channelPointer} onContextMenu={onContextMenu} className={'channel' + (active ? ' on' : '') + (mine ? ' mine' : '')}
        data-voice-unjoined={!(mine && app.voice.state === 'connected') || undefined} onClick={() => onOpen(c)}>
        <Icon name="voice" size={18} />
        <span className="name">{c.name}</span>
        {badge(c)}
      </button>
      {rows.length > 0 && (
        <div className="voice-users">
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
function useCollapsed(serverId: string) {
  const [all, setAll] = useState(readCollapsed);
  const list = all[serverId] ?? [];
  const toggle = (id: number) =>
    setAll((prev) => {
      const cur = prev[serverId] ?? [];
      const next = { ...prev, [serverId]: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] };
      if (!next[serverId].length) delete next[serverId];
      try {
        localStorage.setItem(LS_COLLAPSED, JSON.stringify(next));
      } catch {
        // Storage off: folding still works until reload.
      }
      return next;
    });
  return { isCollapsed: (id: number) => list.includes(id), toggle };
}

function SectionHead({ title, collapsed, onToggle, onAdd }: { title: string; collapsed: boolean; onToggle: () => void; onAdd?: () => void }) {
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
}: {
  app: AppState;
  active: string | null;
  onOpen: (c: Channel) => void;
  /** A person in a voice channel was clicked; without it their profile opens. */
  onUser?: OnUser;
}) {
  const [creating, setCreating] = useState<{ kind: Channel['kind']; category: number | null } | null>(null);
  const canManageChannels = app.server.ownerId === app.me.id;
  const [menu, setMenu] = useState<RoomMenuTarget>();
  const context = (channel: Channel) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ room: channel.room, joinVoice: channel.kind === 'voice' ? () => onOpen(channel) : undefined, x: e.clientX, y: e.clientY });
  };
  const badge = (c: Channel) => {
    const chat = c.room === app.general.room ? app.general : c.room === app.lobby.room ? app.lobby : null;
    const { n, at } = roomUnread(app, chat, c.room);
    if (!n) return null;
    return (
      <span className="ch-badges">
        {at > 0 && (
          <span key={'@' + at} className={'badge unread-badge mention-badge' + (justArrived([c.room]) ? '' : ' still')} title={t('Упоминаний: {0}', { 0: at })}>
            <Icon name="at" size={12} />
          </span>
        )}
        <UnreadBadge n={n} rooms={[c.room]} />
      </span>
    );
  };
  const row = (c: Channel) =>
    c.kind === 'voice' ? (
      <VoiceChannelRow key={c.id} app={app} c={c} active={active === c.id} badge={badge} onOpen={onOpen} onUser={onUser} onContextMenu={context(c)} />
    ) : (
      <button key={c.id} {...channelPointer} className={'channel' + (active === c.id ? ' on' : '')} onClick={() => onOpen(c)} onContextMenu={context(c)}>
        <Icon name="chats" size={18} />
        <span className="name">{c.name}</span>
        <MutedMark room={c.room} />
        {badge(c)}
      </button>
    );
  const groups = channelGroups(app.server);
  const fold = useCollapsed(app.server.id);
  // A folded category still shows the chat that is open, voice channels with people and the one we are in.
  const keep = (c: Channel) =>
    c.id === active || (c.kind === 'voice' && (app.usersIn(c.room).length > 0 || (app.voice.state !== 'idle' && app.voice.channel === c.room)));
  return (
    <>
      {menu && <RoomListMenu target={menu} close={() => setMenu(undefined)}
        leaveVoice={app.voice.state !== 'idle' && app.voice.channel === menu.room ? app.voice.leave : undefined}
        onError={(message) => app.notify(message, 'error')} />}
      {groups.map(({ cat, channels }) => {
        if (!cat) return channels.map(row);
        const folded = fold.isCollapsed(cat.id);
        return (
          <div key={cat.id} className={'ch-group' + (folded ? ' folded' : '')}>
            <SectionHead
              title={cat.name}
              collapsed={folded}
              onToggle={() => fold.toggle(cat.id)}
              onAdd={canManageChannels ? () => setCreating({ kind: cat.base === 'voice' ? 'voice' : 'text', category: cat.id }) : undefined}
            />
            <div className="ch-group-inner">
              {channels.map((c) => {
                const hidden = folded && !keep(c);
                return (
                  // Folded channels stay out of the Tab order.
                  <div key={c.id} className={'ch-item' + (hidden ? ' hidden' : '')} {...(hidden ? { inert: '' } : {})}>
                    <div>{row(c)}</div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
      {canManageChannels && creating && (
        <CreateChannelDialog server={app.server} kind={creating.kind} category={creating.category} onClose={() => setCreating(null)}
          onCreated={(channel) => { if (channel.kind === 'text') onOpen(channel); }} />
      )}
    </>
  );
}
