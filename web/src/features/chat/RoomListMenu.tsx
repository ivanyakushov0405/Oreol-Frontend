import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../../shared/api';
import { Icon, type IconName } from '../../shared/icons';
import { t } from '../../shared/i18n';
import type { ChatMessage } from '../../shared/model';
import { MessageList } from './MessageList';
import { setMuted, useMuted } from '../notifications/mute';
import { cachedChatHistory, DIRECT_CHAT_CHANGED, UNREAD_CHANGED } from './useChat';
import { Dialog } from '../../shared/ui/Dialog';
import { HoldButton } from '../../shared/ui/HoldButton';
import { Toggle } from '../settings/Toggle';
import { haptic } from '../../shared/haptic';
import { LONG_PRESS_MS } from './mentions';

export type RoomMenuTarget = { room: string; x: number; y: number; joinVoice?: () => void; pinned?: boolean; focusRow?: HTMLElement; previewRow?: HTMLElement; deleteOnly?: boolean };

export async function markRoomRead(room: string) {
  await api(`/api/chat/${encodeURIComponent(room)}/read`, { body: { all: true } });
  window.dispatchEvent(new Event(room.startsWith('dm-') ? DIRECT_CHAT_CHANGED : UNREAD_CHANGED));
}

export function useRoomMenu({ lift = false, previewOnRightClick = false }: { lift?: boolean; previewOnRightClick?: boolean } = {}) {
  const [menu, setMenu] = useState<RoomMenuTarget>();
  const press = useRef<{ x: number; y: number; timer: number; squeeze: number; row: HTMLElement }>();
  const held = useRef(false);
  const cancel = () => {
    const p = press.current;
    if (p) {
      window.clearTimeout(p.timer);
      window.clearTimeout(p.squeeze);
      delete p.row.dataset.roomPressing;
    }
    press.current = undefined;
  };
  useEffect(() => cancel, []);
  const bindings = (target: Omit<RoomMenuTarget, 'x' | 'y'>) => ({
    onPointerDownCapture(e: React.PointerEvent<HTMLButtonElement>) {
      cancel();
      held.current = false;
      if (e.pointerType === 'mouse' || !e.isPrimary || e.currentTarget.closest('[data-row-open]')) return;
      const { clientX: x, clientY: y, currentTarget: row } = e;
      press.current = { x, y, row, squeeze: lift ? window.setTimeout(() => (row.dataset.roomPressing = ''), 140) : 0, timer: window.setTimeout(() => {
        press.current = undefined;
        if (!row.isConnected) { delete row.dataset.roomPressing; return; }
        held.current = true;
        haptic();
        setMenu({ ...target, x, y, focusRow: lift ? row : undefined });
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
    onContextMenu(e: React.MouseEvent<HTMLButtonElement>) {
      e.preventDefault();
      if (press.current || held.current) return;
      const { pointerType } = e.nativeEvent as PointerEvent;
      const mouse = pointerType === 'mouse' || (!pointerType && e.button === 2);
      setMenu({ ...target, x: e.clientX, y: e.clientY, previewRow: previewOnRightClick && mouse ? e.currentTarget : undefined });
    },
  });
  return { menu, setMenu, bindings };
}

const EMPTY_PREVIEW: ChatMessage[] = [];
const PREVIEW_PAGE = 100;

type PreviewHistory = { messages: ChatMessage[]; more: boolean; reads?: Record<string, number>; floor?: number; myRead?: number };

function ChatPreview({ room, user, glass, open }: { room: string; user: string; glass?: boolean; open: () => void }) {
  const [history, setHistory] = useState<PreviewHistory | undefined>(() => {
    const cached = cachedChatHistory(user, room);
    return cached ? { messages: cached.messages.slice(-PREVIEW_PAGE), more: cached.more || cached.messages.length > PREVIEW_PAGE, reads: cached.reads, myRead: cached.myRead } : undefined;
  });
  const [failed, setFailed] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState(false);
  const active = useRef(true);
  const fresh = useRef(false);
  const olderBusy = useRef(false);
  const start = useRef<{ x: number; y: number }>();
  const moved = useRef(false);
  useEffect(() => {
    active.current = true;
    fresh.current = false;
    void api<PreviewHistory>(`/api/chat/${encodeURIComponent(room)}/history?limit=${PREVIEW_PAGE}`).then((data) => {
      if (active.current) { fresh.current = true; setHistory(data); }
    }).catch(() => { if (active.current) setFailed(true); });
    return () => { active.current = false; };
  }, [room]);
  const loadOlder = async () => {
    const before = history?.messages[0]?.id;
    if (!fresh.current || olderBusy.current || !history?.more || before == null) return;
    olderBusy.current = true;
    setLoadingOlder(true);
    setOlderError(false);
    try {
      const data = await api<PreviewHistory>(`/api/chat/${encodeURIComponent(room)}/history?before=${encodeURIComponent(before)}&limit=${PREVIEW_PAGE}`);
      if (active.current) setHistory((previous) => {
        if (!previous) return previous;
        const ids = new Set(previous.messages.map((message) => message.id));
        return { ...previous, more: data.more, messages: [...data.messages.filter((message) => !ids.has(message.id)), ...previous.messages] };
      });
    } catch { if (active.current) setOlderError(true); }
    finally {
      olderBusy.current = false;
      if (active.current) setLoadingOlder(false);
    }
  };
  const readUpTo = Object.entries(history?.reads ?? {}).reduce((max, [name, id]) => name !== user ? Math.max(max, id) : max, 0);
  const myRead = history?.myRead ?? history?.reads?.[user] ?? history?.floor ?? 0;
  const newAfter = history?.messages.some((message) => !message.sys && message.user !== user && Number(message.id) > myRead) ? myRead || -1 : 0;
  return <div className={'chat room-chat-preview' + (glass ? ' transparent' : '')} role="region" aria-label={t('Открыть чат')} tabIndex={0}
    onPointerDown={(e) => { start.current = { x: e.clientX, y: e.clientY }; moved.current = false; }}
    onPointerMove={(e) => { const p = start.current; if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) moved.current = true; }}
    onPointerCancel={() => { moved.current = true; start.current = undefined; }}
    onPointerUp={() => { start.current = undefined; }}
    onClickCapture={(e) => {
      if ((e.target as Element).closest('.chat-older .btn-chip, .to-bottom')) return;
      e.preventDefault(); e.stopPropagation();
      if (!moved.current) open();
    }}
    onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); open(); } }}>
    <div className="room-preview-list">
      <MessageList direct preview messages={history?.messages ?? EMPTY_PREVIEW} me={user} readUpTo={readUpTo}
        ready={fresh.current || failed} myRead={myRead} newAfter={newAfter}
        more={history?.more} loadingOlder={loadingOlder} olderError={olderError} onOlder={loadOlder}
        empty={failed ? t('Не удалось загрузить') : history ? t('Сообщений пока нет. Напишите первым') : <i className="conn-spin" />} />
    </div>
  </div>;
}

export function RoomListMenu({ target, close, removed, leaveVoice, onError, preview }: {
  target: RoomMenuTarget; close: () => void; removed?: () => void; leaveVoice?: () => void; onError: (message: string) => void;
  preview?: { user: string; glass?: boolean; open: () => void; request?: () => void };
}) {
  const { room, x, y, joinVoice, pinned } = target;
  const direct = room.startsWith('dm-');
  const muted = useMuted(room);
  const ref = useRef<HTMLDivElement>(null);
  const focusHost = useRef<HTMLDivElement>(null);
  const shownPreview = preview && !preview.request ? preview : undefined;
  const focus = !!target.focusRow && !!shownPreview;
  const armed = useRef(!focus);
  const [choosingScope, setChoosingScope] = useState(!!target.deleteOnly);
  const [both, setBoth] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const element = ref.current;
    if (shownPreview || !element) return;
    const position = () => {
      const { offsetWidth: width, offsetHeight: height } = element;
      setPos({ left: Math.max(6, Math.min(x, innerWidth - width - 6)), top: Math.max(6, Math.min(y, innerHeight - height - 6)) });
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    window.addEventListener('resize', position);
    return () => { observer.disconnect(); window.removeEventListener('resize', position); };
  }, [x, y, choosingScope, !!shownPreview]);
  useLayoutEffect(() => {
    const row = target.focusRow;
    const host = focusHost.current;
    if (!focus || choosingScope || !row || !host) return;
    const rect = row.getBoundingClientRect();
    const clone = row.cloneNode(true) as HTMLElement;
    clone.removeAttribute('data-room-pressing');
    clone.removeAttribute('aria-pressed');
    clone.inert = true;
    host.replaceChildren(clone);
    const destination = host.getBoundingClientRect();
    const lift = clone.animate([
      {
        transform: `translate(${rect.left - destination.left}px, ${rect.top - destination.top}px) scale(${rect.width / destination.width || 1}, ${rect.height / destination.height || 1})`,
        easing: 'cubic-bezier(.28,.62,.28,1)',
      },
      { transform: 'translateY(-5px) scale(1.014)', offset: .8, easing: 'cubic-bezier(.2,.7,.25,1)' },
      { transform: 'none' },
    ], { duration: 500, fill: 'backwards' });
    delete row.dataset.roomPressing;
    row.style.visibility = 'hidden';
    return () => {
      lift.cancel();
      delete row.dataset.roomPressing;
      row.style.removeProperty('visibility');
    };
  }, [focus, target.focusRow, choosingScope]);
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
      if (!armed.current) return;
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
  const openPreview = () => { if (armed.current && shownPreview) { close(); shownPreview.open(); } };
  const actions = <div className={'msg-menu' + (shownPreview ? ' focus room-focus-menu' : '')} role="menu" ref={ref} style={shownPreview ? undefined : pos}>
      {joinVoice ? (
        leaveVoice ? item('phone-off', t('Отключиться'), leaveVoice, true) : item('voice', t('Присоединиться'), joinVoice)
      ) : <>
      {preview?.request && <button type="button" role="menuitem" className="msg-menu-item" onClick={preview.request}>
        <Icon name="eye" size={18} /><span>{t('Превью')}</span>
      </button>}
      {item('check-double', t('Пометить как прочитанные'), () => markRoomRead(room))}
      {direct && item(pinned ? 'pin-off' : 'pin', pinned ? t('Открепить') : t('Закрепить'), () => change(pinned ? 'unpin' : 'pin'))}
      {item(muted ? 'bell' : 'bell-off', muted ? t('Включить уведомления') : t('Заглушить'), () => setMuted(room, !muted))}
      {direct && <div role="separator" className="msg-menu-sep" />}
      {direct && <button role="menuitem" className="msg-menu-item danger" onClick={() => armed.current && setChoosingScope(true)}>
        <Icon name="trash" size={18} /><span>{t('Удалить')}</span>
      </button>}
      </>}
    </div>;
  return createPortal(<>
    <div className={'msg-menu-backdrop' + (shownPreview ? ' msg-focus' : '') + (focus ? ' room-focus-lift' : '')}
      onPointerDown={() => (armed.current = true)} onClick={() => armed.current && close()} onContextMenu={(e) => { e.preventDefault(); if (!focus) close(); }} />
    {shownPreview ? <div className={'room-focus-stack' + (focus ? ' room-focus-lift' : '')}
      onPointerDownCapture={() => (armed.current = true)} onContextMenu={(e) => e.preventDefault()}>
      <div className="room-focus-card">
        {focus && <div ref={focusHost} className="room-focus-row" aria-hidden="true" />}
        <ChatPreview key={room} room={room} user={shownPreview.user} glass={shownPreview.glass} open={openPreview} />
      </div>
      {actions}
    </div> : actions}
  </>, document.body);
}
