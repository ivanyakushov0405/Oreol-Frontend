import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../../shared/api';
import { Icon, type IconName } from '../../shared/icons';
import { t } from '../../shared/i18n';
import { setMuted, useMuted } from '../notifications/mute';
import { DIRECT_CHAT_CHANGED, UNREAD_CHANGED } from './useChat';
import { Dialog } from '../../shared/ui/Dialog';
import { HoldButton } from '../../shared/ui/HoldButton';
import { Toggle } from '../settings/Toggle';
import { haptic } from '../../shared/haptic';
import { LONG_PRESS_MS } from './mentions';

export type RoomMenuTarget = { room: string; x: number; y: number; joinVoice?: () => void; pinned?: boolean };

export function useRoomMenu() {
  const [menu, setMenu] = useState<RoomMenuTarget>();
  const press = useRef<{ x: number; y: number; timer: number }>();
  const held = useRef(false);
  const cancel = () => {
    window.clearTimeout(press.current?.timer);
    press.current = undefined;
  };
  useEffect(() => cancel, []);
  const bindings = (target: Omit<RoomMenuTarget, 'x' | 'y'>) => ({
    onPointerDownCapture(e: React.PointerEvent<HTMLButtonElement>) {
      cancel();
      held.current = false;
      if (e.pointerType === 'mouse' || !e.isPrimary) return;
      const { clientX: x, clientY: y, currentTarget: row } = e;
      press.current = { x, y, timer: window.setTimeout(() => {
        press.current = undefined;
        if (!row.isConnected) return;
        held.current = true;
        haptic();
        setMenu({ ...target, x, y });
      }, LONG_PRESS_MS) };
    },
    onPointerMoveCapture(e: React.PointerEvent<HTMLButtonElement>) {
      const p = press.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onClickCapture(e: React.MouseEvent) {
      if (held.current && e.detail) {
        e.preventDefault();
        e.stopPropagation();
      }
      held.current = false;
    },
    onContextMenu(e: React.MouseEvent) {
      e.preventDefault();
      if (!press.current && !held.current) setMenu({ ...target, x: e.clientX, y: e.clientY });
    },
  });
  return { menu, setMenu, bindings };
}

export function RoomListMenu({ target, close, removed, leaveVoice, onError }: {
  target: RoomMenuTarget; close: () => void; removed?: () => void; leaveVoice?: () => void; onError: (message: string) => void;
}) {
  const { room, x, y, joinVoice, pinned } = target;
  const direct = room.startsWith('dm-');
  const muted = useMuted(room);
  const ref = useRef<HTMLDivElement>(null);
  const [choosingScope, setChoosingScope] = useState(false);
  const [both, setBoth] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    if (!ref.current) return;
    const box = ref.current.getBoundingClientRect();
    setPos({ left: Math.max(6, Math.min(x, innerWidth - box.width - 6)), top: Math.max(6, Math.min(y, innerHeight - box.height - 6)) });
  }, [x, y, choosingScope]);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [close]);
  const change = async (action: string) => {
    await api(`/api/direct-chats/${encodeURIComponent(room)}/list-action/${action}`, { method: 'PUT' });
    if (action === 'remove' || action === 'remove-both') removed?.();
    window.dispatchEvent(new Event(DIRECT_CHAT_CHANGED));
  };
  const item = (icon: IconName, label: string, run: () => Promise<void> | void, danger = false) => (
    <button role="menuitem" className={'msg-menu-item' + (danger ? ' danger' : '')} onClick={() => {
      close();
      void Promise.resolve().then(run).catch((err: Error) => onError(err.message));
    }}><Icon name={icon} size={18} /><span>{label}</span></button>
  );
  if (choosingScope) return <Dialog title={t('Удалить чат?')} onClose={() => { if (!busy) close(); }}>
    <p>{t('История сообщений будет удалена. Это действие нельзя отменить.')}</p>
    <div className="delete-chat-scope">
      <span id="delete-chat-scope-label">{t('Удалить у всех')}</span>
      <Toggle on={both} onChange={setBoth} disabled={busy} labelledBy="delete-chat-scope-label" />
    </div>
    <div className="dialog-actions">
      <button className="btn btn-secondary" disabled={busy} onClick={close}>{t('Отмена')}</button>
      <HoldButton className="delete-chat-confirm" disabled={busy} onDone={async () => {
        setBusy(true);
        try {
          await change(both ? 'remove-both' : 'remove');
          close();
        } catch (err) {
          setBusy(false);
          onError((err as Error).message);
        }
      }}>
        <Icon name="trash" size={18} />
        <span>{t('Удалить у')}{' '}
          <span className="delete-chat-label">
            <span aria-hidden={both}>{t('меня')}</span>
            <span aria-hidden={!both}>{t('всех')}</span>
          </span>
        </span>
      </HoldButton>
    </div>
  </Dialog>;
  return createPortal(<>
    <div className="msg-menu-backdrop" onClick={close} onContextMenu={(e) => { e.preventDefault(); close(); }} />
    <div className="msg-menu" role="menu" ref={ref} style={pos}>
      {joinVoice ? (
        leaveVoice ? item('phone-off', t('Отключиться'), leaveVoice, true) : item('voice', t('Присоединиться'), joinVoice)
      ) : <>
      {item('check-double', t('Пометить как прочитанные'), async () => {
        await api(`/api/chat/${encodeURIComponent(room)}/read`, { body: { all: true } });
        window.dispatchEvent(new Event(direct ? DIRECT_CHAT_CHANGED : UNREAD_CHANGED));
      })}
      {direct && item(pinned ? 'pin-off' : 'pin', pinned ? t('Открепить') : t('Закрепить'), () => change(pinned ? 'unpin' : 'pin'))}
      {item(muted ? 'bell' : 'bell-off', muted ? t('Включить уведомления') : t('Заглушить'), () => setMuted(room, !muted))}
      {direct && <div role="separator" className="msg-menu-sep" />}
      {direct && <button role="menuitem" className="msg-menu-item danger" onClick={() => setChoosingScope(true)}>
        <Icon name="trash" size={18} /><span>{t('Удалить')}</span>
      </button>}
      </>}
    </div>
  </>, document.body);
}
