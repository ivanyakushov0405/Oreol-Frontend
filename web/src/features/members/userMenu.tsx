import { BlockMenuItem, FriendMenuItem, useDirectChats } from '../chat/DirectChats';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { AppState } from '../../app/useAppState';
import { Icon } from '../../shared/icons';
import { handleOf } from '../../shared/model';
import { Avatar } from '../../shared/ui/Avatar';
import { MENTION_EVENT } from '../chat/mentions';
import { openProfile } from '../profile/profile';
import { getPeerVolume, setPeerVolume, subscribePeerVolume } from '../voice/peerVolume';
import { DisplayName } from './Nick';
import { t } from '../../shared/i18n';
import { ModerationDialog } from './Moderation';

// compact: the profile's «Ещё» menu, without the header and the items the profile already shows.
type Open = { name: string; x: number; y: number; compact?: boolean; inChat?: boolean; direct?: boolean; copyOnly?: boolean } | null;
let state: Open = null;
const subs = new Set<() => void>();
const set = (v: Open) => {
  state = v;
  subs.forEach((f) => f());
};
export function openUserMenu(name: string, x: number, y: number, compact?: boolean, inChat?: boolean, direct?: boolean) {
  set({ name, x, y, compact, inChat, direct });
}
export function CopyUsername({ name, notify, menuItem = false, floatingFeedback = false }: {
  name: string; notify: AppState['notify']; menuItem?: boolean; floatingFeedback?: boolean;
}) {
  const [copied, setCopied] = useState<{ name: string }>();
  const done = copied?.name === name;
  const label = done ? t('Скопировано') : t('Копировать юзернейм');
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(undefined), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(handleOf(name));
      setCopied({ name });
    } catch {
      notify(t('Не удалось скопировать'), 'error');
    }
  };
  const props = {
    'aria-label': label,
    'data-copied': done || undefined,
    onClick: (event: React.MouseEvent) => {
      event.stopPropagation();
      void copy();
    },
  };
  const faces = <>
    <span className="invite-copy-face" aria-hidden="true">
      {menuItem && <Icon name="copy" size={18} />}<span>{menuItem ? t('Копировать') : handleOf(name)}</span>
    </span>
    {!floatingFeedback && <span className="invite-copy-face invite-copy-done" aria-hidden="true">
      <Icon name="check" className="invite-action-check" size={menuItem ? 18 : 14} /><span>{t('Скопировано')}</span>
    </span>}
  </>;
  return <>
    {menuItem ? <button {...props} type="button" role="menuitem" className="msg-menu-item invite-copy username-copy-item">{faces}</button>
      : <span {...props} className={'copy-username' + (floatingFeedback ? ' username-copy-anchor' : ' invite-copy')} role="button" tabIndex={0} title={done ? undefined : label}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) void copy();
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          set({ name, x: event.clientX, y: event.clientY, copyOnly: true });
        }}>
          {faces}
          {floatingFeedback && done && <span className="username-copy-tip" aria-hidden="true">
            <Icon name="check" className="invite-action-check" size={14} />{label}
          </span>}
        </span>}
    <span className="sr-only" role="status">{done ? label : ''}</span>
  </>;
}
export const userMenuProps = (name: string, direct?: boolean) => ({
  onContextMenu: (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget as Element;
    // The members panel sits beside the open chat: a mention goes to its composer.
    const nextToChat = !!el.closest('aside.members') && !!document.querySelector('.chat .composer');
    openUserMenu(name, e.clientX, e.clientY, false, !!el.closest('.chat') || nextToChat, direct);
  },
});

export function UserMenuHost({ app }: { app: AppState }) {
  const [moderate, setModerate] = useState<{ username: string; serverId: string } | null>(null);
  const open = useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => state,
  );
  return <>
    {open && <UserMenu app={app} {...open} onClose={() => set(null)}
      onModerate={(username) => setModerate({ username, serverId: app.server.id })} />}
    {moderate?.serverId === app.server.id && <ModerationDialog app={app} username={moderate.username} onClose={() => setModerate(null)} />}
  </>;
}

function UserMenu({
  app,
  name,
  x,
  y,
  compact,
  copyOnly,
  direct,
  inChat,
  onClose,
  onModerate,
}: {
  app: AppState;
  name: string;
  x: number;
  y: number;
  compact?: boolean;
  copyOnly?: boolean;
  direct?: boolean;
  inChat?: boolean;
  onClose: () => void;
  onModerate: (username: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y, origin: 'top left' });
  const { open, startCall } = useDirectChats();
  const self = name === app.name;
  const canModerate = !self && !direct && app.server.ownerId === app.me.id &&
    (app.members.some((member) => member.username === name) || !!app.voiceWhere(name));
  const vol = useSyncExternalStore(subscribePeerVolume, () => getPeerVolume(name));
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const pad = 8;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const up = y + h + pad > innerHeight;
    const left = Math.max(pad, Math.min(x, innerWidth - w - pad));
    setPos({ left, top: Math.max(pad, up ? y - h : y), origin: `${up ? 'bottom' : 'top'} ${left < x - w / 2 ? 'right' : 'left'}` });
  }, [x, y]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const item = (icon: Parameters<typeof Icon>[0]['name'], label: string, run: () => void) => (
    <button
      role="menuitem"
      className="msg-menu-item"
      onClick={() => {
        onClose();
        run();
      }}
    >
      <Icon name={icon} size={18} />
      <span>{label}</span>
    </button>
  );
  return createPortal(
    <>
      <div className="msg-menu-backdrop" onClick={onClose} onContextMenu={(e) => (e.preventDefault(), onClose())} />
      <div ref={ref} className="msg-menu user-menu" role="menu" style={{ left: pos.left, top: pos.top, transformOrigin: pos.origin }}>
        {copyOnly ? <CopyUsername name={name} notify={app.notify} menuItem /> : <>
          {!compact && (
            <div className="um-head">
              <Avatar name={name} size={32} />
              <span className="um-who">
                <b>
                  <DisplayName name={name} global={direct} />
                </b>
                <CopyUsername name={name} notify={app.notify} />
              </span>
            </div>
          )}
          {!compact && item('user', t('Профиль'), () => openProfile(name, { inChat, direct }))}
          {self && !direct && !compact && app.servers.length > 0 && item('pencil', t('Изменить ник на сервере'), () => app.setNicknameServer(app.server))}
          {!self && (
            <label className="um-volume">
              <span className="um-vol-top">
                <Icon name="headphones" size={16} />
                <span>{t('Громкость')}</span>
                <b>{Math.round(vol * 100)}%</b>
              </span>
              <input
                type="range"
                className="range"
                min={0}
                max={200}
                step={1}
                value={Math.round(vol * 100)}
                style={{ ['--p' as string]: `${Math.round(vol * 50)}%` }}
                onChange={(e) => setPeerVolume(name, Number(e.target.value) / 100)}
              />
            </label>
          )}
          {!self && !direct && (inChat || compact) && item('at', t('Упомянуть'), () => window.dispatchEvent(new CustomEvent(MENTION_EVENT, { detail: name })))}
          {!self && compact && <>
            <FriendMenuItem key={name} app={app} peer={name} close={onClose} desktop />
            <BlockMenuItem key={'block-' + name} app={app} peer={name} close={onClose} desktop />
          </>}
          {!self && !compact && item('chats', t('Написать сообщение'), () => void open(name).catch((err: Error) => app.notify(err.message, 'error')))}
          {!self && !compact && item('phone', t('Позвонить'), () => void startCall(name))}
          {canModerate && item('shield', t('Модерация'), () => onModerate(name))}
        </>}
      </div>
    </>,
    document.body,
  );
}
