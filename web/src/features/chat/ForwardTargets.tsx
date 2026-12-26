import { ServerAvatarPhoto } from '../servers/ServerImages';
import { useId, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import type { AppState } from '../../app/useAppState';
import type { PublicUser } from '../../shared/api';
import { Icon } from '../../shared/icons';
import { plural, t } from '../../shared/i18n';
import { serverBackground, type Channel, type Server } from '../../shared/model';
import { SlidingSelection } from '../../shared/ui/SlidingSelection';
import { sortServers, useServerOrder } from '../servers/serverOrder';
import { DirectChatList } from './DirectChats';

export type ForwardTarget =
  | { room: string; peer: PublicUser }
  | { room: string; server: Server; channel: Channel; label: string };

const TABS = ['direct', 'servers'] as const;
type Tab = (typeof TABS)[number];

export function ForwardTargets({ app, currentRoom, onForward }: {
  app: AppState;
  currentRoom: string;
  onForward: (target: ForwardTarget) => void;
}) {
  const [tab, setTab] = useState<Tab>(() => currentRoom.startsWith('dm-') || !app.servers.length ? 'direct' : 'servers');
  const [serverId, setServerId] = useState(() => (
    app.servers.find((server) => server.channels.some((channel) => channel.room === currentRoom))?.id ?? app.serverId
  ));
  const order = useServerOrder(`oreol.server-order.${app.me.id}`);
  const servers = sortServers(app.servers, order);
  const server = servers.find((item) => item.id === serverId) ?? servers[0];
  const channels = server?.channels.filter((channel) => !channel.welcome) ?? [];
  const memberCount = server?.id === app.serverId && app.membersReady ? app.members.length : server?.memberCount;
  const id = useId();
  const tabId = (value: Tab) => `${id}-${value}`;
  const swipe = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const dragged = useRef(false);

  const startSwipe = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    dragged.current = false;
    swipe.current = (event.target as Element).closest('input, textarea, [contenteditable]')
      ? null
      : { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  };
  const trackSwipe = (event: PointerEvent<HTMLDivElement>) => {
    const start = swipe.current;
    if (!start || start.pointerId !== event.pointerId || dragged.current) return;
    if (Math.abs(event.clientX - start.x) < Math.max(12, Math.abs(event.clientY - start.y) * 1.5)) return;
    dragged.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const endSwipe = (event: PointerEvent<HTMLDivElement>) => {
    const start = swipe.current;
    if (!start || start.pointerId !== event.pointerId) return;
    swipe.current = null;
    const dx = event.clientX - start.x;
    if (Math.abs(dx) < Math.max(56, Math.abs(event.clientY - start.y) * 1.5)) return;
    dragged.current = true;
    setTab(dx < 0 ? 'servers' : 'direct');
  };
  const cancelSwipe = (event: PointerEvent<HTMLDivElement>) => {
    if (swipe.current?.pointerId === event.pointerId) swipe.current = null;
  };
  const suppressDragClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!dragged.current || !event.detail) return;
    dragged.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div className="fwd-targets" onPointerDown={startSwipe} onPointerMove={trackSwipe} onPointerUp={endSwipe}
      onPointerCancel={cancelSwipe}
      onLostPointerCapture={(event) => { if (event.target === event.currentTarget) cancelSwipe(event); }}
      onClickCapture={suppressDragClick}
      onDragStart={(event) => { if (swipe.current) event.preventDefault(); }}>
      <div className="ci-tabs fwd-tabs" role="tablist" aria-label={t('Куда переслать')} onKeyDown={(event) => {
        const key = event.key;
        if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return;
        event.preventDefault();
        const next = key === 'Home' ? 'direct' : key === 'End' ? 'servers' : tab === 'direct' ? 'servers' : 'direct';
        setTab(next);
        document.getElementById(tabId(next))?.focus();
      }}>
        <SlidingSelection value={tab} />
        {TABS.map((value) => (
          <button key={value} type="button" id={tabId(value)} role="tab" className={tab === value ? 'on' : undefined}
            tabIndex={tab === value ? 0 : -1} aria-selected={tab === value} aria-controls={`${id}-panel`}
            onClick={() => setTab(value)}>
            {value === 'direct' ? t('Личные сообщения') : t('Серверы')}
          </button>
        ))}
      </div>

      <div className="fwd-target-body" id={`${id}-panel`} role="tabpanel" aria-labelledby={tabId(tab)}>
        {tab === 'direct' ? (
          <DirectChatList app={app} picker={{ currentRoom, onPick: ({ room, user }) => onForward({ room, peer: user }) }} />
        ) : server ? (
          <>
            <nav className="rail fwd-server-rail" aria-label={t('Серверы')}>
              <div className="rail-scroll">
                {servers.map((item) => (
                  <button type="button" key={item.id} className={'server-icon' + (item.id === server.id ? ' on' : '')}
                    style={{ background: serverBackground(item) }} aria-pressed={item.id === server.id}
                    aria-label={item.name} title={item.name} onClick={() => setServerId(item.id)}>
                    {!item.avatar && item.short}
                    <ServerAvatarPhoto server={item} />
                  </button>
                ))}
              </div>
            </nav>
            <div className="fwd-server-chats">
              <h3 className="fwd-server-heading">
                <span className="fwd-server-name" title={server.name}>{server.name}</span>
                {memberCount != null && <span className="fwd-server-count">
                  · {plural(memberCount, 'участник', 'участника', 'участников')}
                </span>}
              </h3>
              <div className="fwd-list" key={server.id}>
                {!channels.length && <div className="empty-state">{t('Нет доступных каналов')}</div>}
                {channels.map((channel) => {
                  const voice = channel.kind === 'voice';
                  const label = voice ? t('Чат {0}', { 0: channel.name }) : channel.name;
                  return (
                    <button type="button" key={channel.room} className="fwd-item"
                      onClick={() => onForward({ room: channel.room, server, channel, label })}>
                      <span className="fwd-srv" style={{ background: serverBackground(server) }}>
                        {!server.avatar && server.short}
                        <ServerAvatarPhoto server={server} />
                      </span>
                      <span className="fwd-text">
                        <b><Icon name={voice ? 'voice' : 'chats'} size={16} /><span>{label}</span></b>
                      </span>
                      {channel.room === currentRoom && <span className="fwd-here">{t('этот чат')}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        ) : <div className="empty-state">{t('Серверов пока нет')}</div>}
      </div>
    </div>
  );
}
