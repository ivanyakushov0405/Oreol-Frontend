import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AppState } from '../../app/useAppState';
import { Icon } from '../../shared/icons';
import { t } from '../../shared/i18n';
import { serverBackground } from '../../shared/model';
import { serverMuteKey, setMuted, useMuted } from '../notifications/mute';
import { LeaveServerDialog } from '../settings/ServerSettings';
import { currentServerPresence, ServerCard, ServerPresenceCounts, ServerPrivacyLock } from './ServerCard';
import { ServerAvatarPhoto, ServerBanner } from './ServerImages';

export function ServerHeader({ app, onBack, onOpen, onSettings, onInvites, onMembers }: {
  app: AppState;
  onBack?: () => void;
  onOpen?: () => void;
  onSettings?: () => void;
  onInvites: () => void;
  onMembers?: () => void;
}) {
  const { server } = app;
  const canLeave = server.ownerId !== app.me.id;
  const canInvite = server.private === false || !canLeave;
  const muteKey = serverMuteKey(server.id);
  const muted = useMuted(muteKey);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstItem = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [position, setPosition] = useState<{ left: number; top?: number; bottom?: number; width: number; maxHeight: number } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const counts = currentServerPresence(app);

  const toggle = () => {
    if (position) {
      setPosition(null);
      return;
    }
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(320, window.innerWidth - 16);
    const itemCount = 2 + Number(!!onSettings) + Number(canInvite) + Number(!!onMembers) + Number(canLeave);
    const height = 68 + 42 * itemCount + (canLeave ? 9 : 0);
    const below = window.innerHeight - rect.bottom - 14;
    const above = rect.top - 14;
    const up = below < height && above > below;
    onOpen?.();
    setExpanded(false);
    setPosition({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      ...(up ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
      width,
      maxHeight: Math.max(up ? above : below, 0),
    });
  };
  useEffect(() => {
    if (!position) return;
    firstItem.current?.focus({ preventScroll: true });
    const close = () => setPosition(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopImmediatePropagation();
      close();
      trigger.current?.focus();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', close);
    };
  }, [position]);

  const select = (action: () => void) => {
    setPosition(null);
    action();
  };
  return (
    <>
      {server.banner && <ServerBanner server={server} className="server-channel-banner" />}
      <div className="sidebar-head">
        {onBack && <button type="button" className="icon-btn server-list-back" title={t('К списку серверов')}
          aria-label={t('К списку серверов')} onClick={onBack}>
          <Icon name="back" size={20} />
        </button>}
        <button ref={trigger} type="button" className="srv-name" title={t('Меню сервера')}
          aria-expanded={!!position} aria-controls={position ? id : undefined} onClick={toggle}>
          {server.private && <ServerPrivacyLock size={18} />}
          <span className="srv-name-text">{server.name}</span>
          {muted && <span className="srv-muted" title={t('Уведомления выключены')}><Icon name="bell-off" size={17} /></span>}
          <Icon name="chevron-down" className="srv-arrow" size={18} />
        </button>
      </div>
      {position && createPortal(<>
        <div className="popover-backdrop select-backdrop" onClick={() => {
          setPosition(null);
          trigger.current?.focus();
        }} />
        <div id={id} role="group" aria-label={t('Меню сервера')} className={'select-menu server-header-menu' + (position.bottom === undefined ? '' : ' up')} style={position}
          onBlur={(event) => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setPosition(null);
          }}>
          <button ref={firstItem} type="button" className="select-opt server-header-summary" aria-expanded={expanded}
            aria-controls={expanded ? `${id}-card` : undefined} onClick={() => setExpanded((open) => !open)}>
            <span className="avatar" aria-hidden="true" style={{ background: serverBackground(server) }}>
              {!server.avatar && server.short}
              <ServerAvatarPhoto server={server} />
            </span>
            <span className="um-who"><b>{server.name}</b><ServerPresenceCounts {...counts} /></span>
            <Icon name="chevron-down" size={16} />
          </button>
          <hr className="server-header-menu-divider server-header-summary-divider" />
          {expanded && <div id={`${id}-card`} className="server-header-card">
            <ServerCard server={server} presence={counts} showPrivacy typeLabel={server.private === false ? t('Публичный') : t('Приватный')} />
          </div>}
          {onSettings && <button type="button" className="select-opt" onClick={() => select(onSettings)}>
            <Icon name="gear" size={18} /><span>{t('Настройки')}</span>
          </button>}
          {canInvite && <button type="button" className="select-opt" onClick={() => select(onInvites)}>
            <Icon name="plus" size={18} /><span>{t('Приглашения')}</span>
          </button>}
          {onMembers && <button type="button" className="select-opt" onClick={() => select(onMembers)}>
            <Icon name="users" size={18} /><span>{t('Участники')}</span>
          </button>}
          <button type="button" className="select-opt" onClick={() => select(() => app.setNicknameServer(server))}>
            <Icon name="pencil" size={18} /><span>{t('Изменить ник на сервере')}</span>
          </button>
          <button type="button" className="select-opt" onClick={() => select(() => {
            setMuted(muteKey, !muted);
            trigger.current?.focus();
          })}>
            <Icon name={muted ? 'bell' : 'bell-off'} size={18} />
            <span>{t(muted ? 'Включить уведомления сервера' : 'Заглушить сервер')}</span>
          </button>
          {canLeave && <>
            <hr className="server-header-menu-divider" />
            <button type="button" className="select-opt danger" onClick={() => select(() => setLeaveOpen(true))}>
              <Icon name="logout" size={18} /><span>{t('Покинуть сервер')}</span>
            </button>
          </>}
        </div>
      </>, document.body)}
      {leaveOpen && <LeaveServerDialog app={app} server={server} onClose={() => {
        setLeaveOpen(false);
        trigger.current?.focus();
      }} />}
    </>
  );
}
