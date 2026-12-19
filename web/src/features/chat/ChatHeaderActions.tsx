import { ChatMoreButton } from './ChatMore';
import type { Channel } from '../../shared/model';
import type { ReactNode } from 'react';
import type { AppState } from '../../app/useAppState';
import { Icon, StrikeIcon } from '../../shared/icons';
import { t } from '../../shared/i18n';
import { setMuted, useMuted } from '../notifications/mute';
import { PinnedButton } from './ChatBody';
import { openChatSearch, useChatSearchActive } from './ChatInfo';

export function ChatNotificationsAction({ app, room, tile = false }: { app: AppState; room: string; tile?: boolean }) {
  const muted = useMuted(room);
  return (
      <button
        type="button"
        className={tile ? 'mc-btn' : 'icon-btn' + (muted ? ' active' : '')}
        title={muted ? t('Включить уведомления') : t('Выключить уведомления')}
        aria-pressed={muted}
        onClick={() => {
          setMuted(room, !muted);
          app.notify(muted ? t('Уведомления включены') : room.startsWith('dm-') ? t('Уведомления выключены') : t('Уведомления выключены, кроме упоминаний'), 'success');
        }}
      >
        <StrikeIcon name="bell" off={muted} size={tile ? 24 : 20} />
        {tile && <span className="profile-action-label">{t('Уведомления')}</span>}
      </button>
  );
}

export function ChatHeaderActions({ app, chat, channel, onSearch, leading, children }: {
  app: AppState; chat: AppState['general']; channel: Channel; onSearch: () => void; leading?: ReactNode; children?: ReactNode;
}) {
  const room = channel.room;
  const searchActive = useChatSearchActive(room);
  return (
    <div className="actions">
      {leading}
      {!channel.welcome && <PinnedButton chat={chat} />}
      {!room.startsWith('dm-') && <ChatNotificationsAction app={app} room={room} />}
      {!channel.welcome && <button className="icon-btn chat-search-toggle" title={t('Поиск')} aria-pressed={searchActive} onClick={() => { onSearch(); openChatSearch(room); }}>
        <Icon name="search" />
      </button>}
      {children}
      <ChatMoreButton key={room} app={app} chat={chat} channel={channel} />
    </div>
  );
}
