import { ServerAvatarPhoto } from '../servers/ServerImages';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { paths } from '../../app/router';
import type { AppState } from '../../app/useAppState';
import { Icon, type IconName } from '../../shared/icons';
import { haptic } from '../../shared/haptic';
import { easeOut } from '../../shared/scroll';
import { Avatar } from '../../shared/ui/Avatar';
import { liftPointerDown, springNavigate, springPointerDown } from '../../shared/ui/press';
import { isMembershipMessage, isUnreadMessage, firstPhotoUrl, previewText, serverBackground, type Channel, type ChatMessage } from '../../shared/model';
import { EmojiPicker } from './EmojiPicker';
import { quickReactions, rememberEmoji } from './recentEmoji';
import { DisplayName, useDisplayName } from '../members/Nick';
import { openProfile } from '../profile/profile';
import { useOpenChat } from '../notifications/notifications';
import { Composer, syncComposerHeight } from './Composer';
import { CHAT_SEARCH, ChatSearchResults, setChatSearchActive } from './ChatInfo';
import { MessageList } from './MessageList';
import { captureMessageFlight, MESSAGE_FLIGHT_MAX_AGE, type MessageFlightSource } from './messageFlight';
import { copyPhoto, prefetchPhoto, savePhoto, touchDevice } from './Photos';
import { dateFormat, plural, t } from '../../shared/i18n';
import { firstInvitePath } from './mentions';
import { loadInvitePreview } from '../servers/inviteLink';
import type { ServerInvitePreview } from '../servers/ServerCard';
import { useDirectChats } from './DirectChats';
import { ForwardTargets, type ForwardTarget } from './ForwardTargets';

type Chat = AppState['general'];
let messageFlightId = 0;

function usePinnedInvite(token: string | null) {
  const [result, setResult] = useState<{ token: string; preview?: ServerInvitePreview; error?: string }>();
  useEffect(() => {
    if (!token) return;
    let active = true;
    void loadInvitePreview(token).then(
      (preview) => { if (active) setResult({ token, preview }); },
      (err: Error) => { if (active) setResult({ token, error: err.message }); },
    );
    return () => { active = false; };
  }, [token]);
  return result?.token === token ? result : undefined;
}
type Id = number | string;

export function PinnedButton({ chat, className = 'icon-btn' }: { chat: Chat; className?: string }) {
  const on = chat.view === 'pinned';
  return (
    <button
      className={className + (on ? ' active' : '')}
      title={on ? t('Вернуться к чату') : t('Закреплённые')}
      aria-label={t('Закреплённые')}
      aria-pressed={on}
      onClick={() => chat.setView(on ? 'all' : 'pinned')}
    >
      <Icon name={on ? 'pin-fill' : 'pin'} />
      {chat.pinned.length > 0 && <span className="pin-count">{chat.pinned.length}</span>}
    </button>
  );
}

interface MenuItem {
  icon: IconName;
  label: string;
  danger?: boolean;
  flip?: boolean;
  tail?: boolean;
  page?: 'delete';
  run: () => void;
}
interface DeleteAsk {
  mine: boolean;
  run: (scope: 'me' | 'all') => void;
}

const readTimeFmt = dateFormat({ hour: '2-digit', minute: '2-digit' });
const readDayFmt = dateFormat({ day: 'numeric', month: 'short' });
function readWhen(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  const hm = readTimeFmt.format(d);
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return t('сегодня в {0}', { 0: hm });
  if (d.toDateString() === y.toDateString()) return t('вчера в {0}', { 0: hm });
  return t('{0} в {1}', { 0: readDayFmt.format(d), 1: hm });
}

type Reads = { user: string; at: string | null }[] | null;
/** Read receipts already seen, per message: shown at once on the next press and refreshed behind it. */
const readsSeen = new Map<string, NonNullable<Reads>>();
function useReads(src?: { room: string; id: Id }) {
  const room = src?.room;
  const id = src?.id;
  const key = room && id != null ? `${room}
${id}` : '';
  const [reads, setReads] = useState<Reads>(() => readsSeen.get(key) ?? null);
  useEffect(() => {
    if (!room || id == null) return;
    let alive = true;
    const keep = (list: NonNullable<Reads>) => {
      readsSeen.set(key, list);
      if (alive) setReads(list);
    };
    fetch(`/api/chat/${encodeURIComponent(room)}/reads/${encodeURIComponent(String(id))}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => (d ? keep(d.reads ?? []) : alive && setReads((x) => x ?? [])))
      .catch(() => alive && setReads((x) => x ?? []));
    return () => {
      alive = false;
    };
  }, [room, id, key]);
  return reads;
}

function ReadsList({ reads, reactions }: { reads: NonNullable<Reads>; reactions: ChatMessage['reactions'] }) {
  const byUser = new Map<string, string[]>();
  for (const { e, users } of reactions ?? []) {
    for (const user of users) {
      const emojis = byUser.get(user) ?? [];
      emojis.push(e);
      byUser.set(user, emojis);
    }
  }
  return (
    <div className="mm-reads-list">
      {reads.map((r) => (
        <div key={r.user} className="mm-read">
          <Avatar name={r.user} size={32} />
          <span className="mm-read-text">
            <span className="mm-read-name">
              <DisplayName name={r.user} />
            </span>
            <span className="mm-read-at">{r.at ? readWhen(r.at) : t('прочитано до записи времени')}</span>
          </span>
          {byUser.has(r.user) ? (
            <span className="mm-read-reactions">
              {byUser.get(r.user)?.map((emoji) => <span key={emoji}>{emoji}</span>)}
            </span>
          ) : <Icon name="check-double" size={18} className="mm-read-tick" />}
        </div>
      ))}
    </div>
  );
}

function MessageMenu({
  x,
  y,
  row,
  lift,
  readsOf,
  directRead,
  del,
  items,
  react,
  onClose,
}: {
  x: number;
  y: number;
  row?: HTMLElement;
  lift?: boolean;
  readsOf?: { room: string; id: Id; unread: boolean; reactions: ChatMessage['reactions'] };
  directRead?: boolean;
  del?: DeleteAsk;
  items: MenuItem[];
  react?: { mine: string[]; quick: string[]; pick: (emoji: string) => void };
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const fetchedReads = useReads(readsOf?.unread ? undefined : readsOf);
  const reads = readsOf?.unread ? [] : fetchedReads;
  const [page, setPage] = useState<'main' | 'reads' | 'delete' | 'reactions'>('main');
  const [width, setWidth] = useState<number | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxH?: number; origin: string }>({ left: x, top: y, origin: 'top left' });
  const focus = !!lift && !!row;
  /** The finger that held the message is released over the menu; that release must not trigger an item. */
  const armed = useRef(!focus);
  /** The row the lifted copy was made from: re-measuring (read receipts loaded) must not rebuild it, the photos blinked. */
  const clonedFrom = useRef<HTMLElement | null>(null);
  // Keep the menu on screen and off the message: right below it, or above when there is no room below.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const pad = 8;
    const gap = 6;
    if (row) {
      // The pressed row is squeezed around its centre, possibly still mid-way. Undo that squeeze in the measurements and
      // start the clone from the same scale, so the copy takes over without a jump.
      const tf = getComputedStyle(row).transform;
      const k = focus && tf && tf !== 'none' ? new DOMMatrixReadOnly(tf).a || 1 : 1;
      const vr = row.getBoundingClientRect();
      const cx = vr.left + vr.width / 2;
      const cy = vr.top + vr.height / 2;
      const unsqueeze = (b: DOMRect) => {
        const left = cx + (b.left - cx) / k;
        const top = cy + (b.top - cy) / k;
        return { left, top, right: left + b.width / k, bottom: top + b.height / k, width: b.width / k, height: b.height / k };
      };
      const r = unsqueeze(vr);
      const bubbleEl = row.querySelector('.bubble, .sys-note') as HTMLElement | null;
      const bubble = bubbleEl ? unsqueeze(bubbleEl.getBoundingClientRect()) : r;
      const box = host.current;
      if (focus && box && clonedFrom.current !== row) {
        clonedFrom.current = row;
        box.replaceChildren();
        const clone = row.cloneNode(true) as HTMLElement;
        clone.removeAttribute('data-pressing');
        clone.style.cssText = '';
        // Full width of the clone, otherwise a service-row button shrinks to its content and drifts left.
        clone.style.width = '100%';
        // A lazy copy of an already shown photo is decoded again and blinks; decode it with the first frame.
        for (const img of clone.querySelectorAll('img')) {
          img.loading = 'eager';
          img.decoding = 'sync';
        }
        // Keep the list classes (bubble colors depend on them) but drop the list's own layout.
        const scroll = document.createElement('div');
        scroll.className = 'chat-scroll';
        scroll.style.cssText = 'all: unset; display: block';
        // The own-message gradient is computed from the list height (--vh/--by/--bh); without them only the top strip
        // of the cloned bubble was painted.
        const cs = getComputedStyle(row.querySelector('.bubble') ?? row);
        for (const v of ['--vh', '--by', '--bh']) {
          const val = cs.getPropertyValue(v);
          if (val) scroll.style.setProperty(v, val);
        }
        scroll.style.setProperty('--lift-from', String(k));
        scroll.appendChild(clone);
        box.appendChild(scroll);
        box.style.left = `${r.left}px`;
        box.style.width = `${r.width}px`;
        box.style.top = `${r.top}px`;
        // Hide the original under the blur so the clone is the only message on screen, but only once the clone's photos
        // are decoded: until then the original, exactly underneath, fills in for them instead of a blank frame.
        const imgs = [...clone.querySelectorAll('img')];
        const hide = () => {
          if (clone.isConnected) row.style.visibility = 'hidden';
        };
        if (!imgs.length) hide();
        else void Promise.all(imgs.map((i) => i.decode().catch(() => undefined))).then(hide);
      }
      const mine = row.classList.contains('mine');
      const want = focus ? (mine ? bubble.right - w : bubble.left) : Math.min(Math.max(x - 24, bubble.left), Math.max(bubble.left, bubble.right - w));
      const left = Math.max(pad, Math.min(want, innerWidth - w - pad));
      const spaceBelow = innerHeight - pad - (bubble.bottom + gap);
      const spaceAbove = bubble.top - gap - pad;
      const below = spaceBelow >= h || (spaceBelow >= spaceAbove && spaceBelow >= 160);
      const origin = `${below ? 'top' : 'bottom'} ${mine ? 'right' : 'left'}`;
      if (below) return setPos({ left, top: bubble.bottom + gap, maxH: spaceBelow, origin });
      // Above the message the menu is anchored by its bottom edge, so pages grow upward instead of over the message.
      if (spaceAbove >= h) return setPos({ left, bottom: innerHeight - bubble.top + gap, maxH: spaceAbove, origin });
      // A tall message on a short screen (landscape phone, photo): place the menu beside the bubble if it fits.
      const side = mine ? bubble.left - gap - w : bubble.right + gap;
      if (side >= pad && side + w <= innerWidth - pad) {
        const st = Math.max(pad, Math.min(bubble.top, innerHeight - h - pad));
        return setPos({ left: side, top: st, maxH: innerHeight - st - pad, origin: `top ${mine ? 'right' : 'left'}` });
      }
      if (spaceAbove >= Math.min(h, 160) || !focus) return setPos({ left, bottom: innerHeight - bubble.top + gap, maxH: Math.max(spaceAbove, 120), origin });
      // A long message on a phone: pin the menu to the bottom and fit as much of the message above it as possible.
      const top = innerHeight - h - pad;
      if (box) box.style.top = `${Math.max(pad, Math.min(r.top, top - gap - r.height))}px`;
      setPos({ left, top, maxH: h, origin });
      return;
    }
    const up = y + h + pad > innerHeight;
    const left = Math.max(pad, Math.min(x, innerWidth - w - pad));
    const top = Math.max(pad, up ? y - h : y);
    setPos({ left, top, origin: `${up ? 'bottom' : 'top'} ${left < x - w / 2 ? 'right' : 'left'}` });
    // Once read receipts load the menu changes width; re-measure so it stays on screen.
  }, [x, y, row, focus, !!reads]);
  useEffect(
    () =>
      focus && row
        ? () => {
            row.style.removeProperty('visibility');
          }
        : undefined,
    [row, focus],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  // Opened by a long press, the menu follows the finger that is still down: the item under it lights up and
  // letting go there picks it, without lifting the finger first.
  useEffect(() => {
    if (!focus) return;
    let over: HTMLElement | null = null;
    const hit = (t: Touch) => {
      const el = document.elementFromPoint(t.clientX, t.clientY)?.closest<HTMLElement>('button');
      return el && ref.current?.contains(el) ? el : null;
    };
    const move = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      if (e.cancelable) e.preventDefault();
      const next = hit(t);
      if (next === over) return;
      if (over) delete over.dataset.hover;
      over = next;
      if (over) {
        over.dataset.hover = '';
        haptic();
      }
    };
    const off = () => {
      window.removeEventListener('touchmove', move);
      window.removeEventListener('touchend', end);
      window.removeEventListener('touchcancel', end);
    };
    const end = (e: TouchEvent) => {
      const picked = over;
      if (over) delete over.dataset.hover;
      over = null;
      off();
      if (!picked || e.type === 'touchcancel') return;
      if (e.cancelable) e.preventDefault();
      armed.current = true;
      picked.click();
    };
    window.addEventListener('touchmove', move, { passive: false });
    window.addEventListener('touchend', end);
    window.addEventListener('touchcancel', end);
    return off;
  }, [focus]);
  /** Window size before the page switch, so the new page grows from it instead of jumping. */
  const before = useRef<DOMRect | null>(null);
  const go = (to: typeof page) => {
    if (ref.current) {
      before.current = ref.current.getBoundingClientRect();
      if (to !== 'main') setWidth(ref.current.offsetWidth);
    }
    setPage(to);
  };
  useLayoutEffect(() => {
    const el = ref.current;
    const old = before.current;
    before.current = null;
    if (!el || !old) return;
    const now = el.getBoundingClientRect();
    // Anchored to the bubble's right edge (own message), the menu keeps that edge fixed and stays on screen.
    const right = pos.origin.endsWith('right');
    const left = Math.max(8, Math.min(right ? old.right - now.width : old.left, innerWidth - now.width - 8));
    if (Math.abs(left - now.left) > 0.5) setPos((p) => ({ ...p, left }));
    if (Math.abs(old.height - now.height) < 1 && Math.abs(old.width - now.width) < 1) return;
    // The window takes its new size at once and is scaled from the old box; the page inside is scaled back so the
    // text keeps its shape. Animating width and height relaid the menu and redrew the blur under it every frame.
    const sx = old.width / now.width;
    const sy = old.height / now.height;
    const dx = old.left - left;
    const dy = old.top - now.top;
    const outer: Keyframe[] = [];
    const inner: Keyframe[] = [];
    for (let i = 0; i <= 16; i++) {
      const p = easeOut(i / 16);
      const x = sx + (1 - sx) * p;
      const y = sy + (1 - sy) * p;
      outer.push({ offset: i / 16, translate: `${dx * (1 - p)}px ${dy * (1 - p)}px`, scale: `${x} ${y}` });
      inner.push({ offset: i / 16, scale: `${1 / x} ${1 / y}` });
    }
    const origin = el.style.transformOrigin;
    el.style.transformOrigin = '0 0';
    el.animate(outer, { duration: 240 }).finished.then(
      () => (el.style.transformOrigin = origin),
      () => (el.style.transformOrigin = origin),
    );
    el.querySelector<HTMLElement>(':scope > .mm-page')?.animate(inner, { duration: 240 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);
  const main = items.filter((it) => !it.tail);
  const tail = items.filter((it) => it.tail);
  const button = (it: MenuItem) => (
    <button
      key={it.label}
      role="menuitem"
      className={'msg-menu-item' + (it.danger ? ' danger' : '')}
      onPointerDown={() => (armed.current = true)}
      onClick={() => {
        if (!armed.current) return;
        if (it.page) return go(it.page);
        onClose();
        it.run();
      }}
    >
      <Icon name={it.icon} size={18} className={it.flip ? 'flip' : undefined} />
      <span>{it.label}</span>
    </button>
  );
  return createPortal(
    <>
      <div
        className={'msg-menu-backdrop' + (focus ? ' msg-focus' : '')}
        onPointerDown={() => (armed.current = true)}
        onClick={() => armed.current && onClose()}
        onContextMenu={(e) => (e.preventDefault(), onClose())}
      />
      {focus && <div ref={host} className="msg-focus-host" aria-hidden="true" onClick={() => armed.current && onClose()} />}
      <div
        ref={ref}
        className={'msg-menu' + (focus ? ' focus' : '')}
        role={page === 'reactions' ? 'dialog' : 'menu'}
        aria-label={page === 'reactions' ? t('Добавить реакцию') : undefined}
        style={{
          left: pos.left,
          top: pos.top,
          bottom: pos.bottom,
          transformOrigin: pos.origin,
          maxHeight: pos.maxH ?? 'calc(100dvh - 16px)',
          overflowY: 'auto',
          minWidth: page !== 'main' && page !== 'reactions' && width ? Math.max(width, 260) : undefined,
          maxWidth: page === 'delete' && width ? Math.max(width, 280) : undefined,
        }}
      >
        {page === 'main' ? (
          <div className={'mm-page' + (width ? ' anim' : '')} key="main">
            {react && (
              <>
                <div className="mm-reacts" role="group" aria-label={t('Реакции')}>
                  {react.quick.map((e) => (
                    <button
                      key={e}
                      type="button"
                      className={'mm-react' + (react.mine.includes(e) ? ' on' : '')}
                      aria-label={t('Реакция {0}', { 0: e })}
                      onPointerDown={() => (armed.current = true)}
                      onClick={() => {
                        if (!armed.current) return;
                        onClose();
                        react.pick(e);
                      }}
                    >
                      {e}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="mm-react mm-add-reaction"
                    aria-label={t('Добавить реакцию')}
                    title={t('Добавить реакцию')}
                    aria-haspopup="dialog"
                    onPointerDown={() => (armed.current = true)}
                    onClick={() => armed.current && go('reactions')}
                  >
                    <Icon name="plus" size={22} />
                  </button>
                </div>
                {(items.length > 0 || directRead != null || readsOf) && <div className="msg-menu-sep" />}
              </>
            )}
            {directRead != null && <>
              <div className="msg-menu-item mm-read-status">
                <Icon name={directRead ? 'check-double' : 'check'} size={18} />
                <span>{directRead ? t('Прочитали') : t('Ещё не прочитано')}</span>
              </div>
              <div className="msg-menu-sep" />
            </>}
            {readsOf && (
              <>
                <button
                  type="button"
                  className="msg-menu-item mm-reads-btn"
                  disabled={!reads?.length}
                  onPointerDown={() => (armed.current = true)}
                  onClick={() => armed.current && reads?.length && go('reads')}
                >
                  <Icon name={reads?.length ? 'check-double' : 'check'} size={18} />
                  <span>{!reads ? t('Загружаем…') : reads.length ? t('Прочитали: {0}', { 0: reads.length }) : t('Ещё никто не прочитал')}</span>
                  {!!reads?.length && <Icon name="chevron-right" size={16} className="mm-chev" />}
                </button>
                <div className="msg-menu-sep" />
              </>
            )}
            {main.map(button)}
            {tail.length > 0 && main.length > 0 && <div className="msg-menu-sep" />}
            {tail.map(button)}
          </div>
        ) : page === 'reactions' && react ? (
          <div className="mm-page mm-page-reads mm-page-reactions anim" key="reactions">
            <button type="button" className="msg-menu-item mm-back" aria-label={t('Назад')} autoFocus onClick={() => go('main')}>
              <Icon name="back" size={18} />
              <span>{t('Добавить реакцию')}</span>
            </button>
            <EmojiPicker selected={react.mine} onPick={(emoji) => {
              onClose();
              react.pick(emoji);
            }} />
          </div>
        ) : page === 'delete' && del ? (
          <div className="mm-page mm-page-reads anim" key="delete">
            {del.mine && (
              <button type="button" className="msg-menu-item danger" onClick={() => (onClose(), del.run('all'))}>
                <Icon name="users" size={18} />
                <span>{t('Удалить у всех')}</span>
              </button>
            )}
            <button type="button" className="msg-menu-item danger" onClick={() => (onClose(), del.run('me'))}>
              <Icon name="user" size={18} />
              <span>{t('Удалить у меня')}</span>
            </button>
          </div>
        ) : (
          <div className="mm-page mm-page-reads anim" key="reads">
            <button type="button" className="msg-menu-item mm-back" onClick={() => go('main')}>
              <Icon name="back" size={18} />
              <span>{t('Прочитали: ')}{reads?.length ?? 0}</span>
            </button>
            <div className="msg-menu-sep" />
            {reads && <ReadsList reads={reads} reactions={readsOf?.reactions} />}
          </div>
        )}
      </div>
    </>,
    document.body,
  );
}

export function ChatModal({ title, header, children, onClose, closeButton = true, movable = false }: {
  title: string; header?: ReactNode; children: ReactNode; onClose?: () => void; closeButton?: boolean; movable?: boolean;
}) {
  const position = useRef({ x: 0, y: 0 });
  const drag = useRef<{ pointerX: number; pointerY: number; minX: number; maxX: number; minY: number; maxY: number }>();
  useEffect(() => {
    if (!onClose || movable) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, movable]);
  return createPortal(
    <div className={'chat-modal-wrap' + (movable ? ' movable' : '')} onClick={movable ? undefined : onClose}>
      <div className="chat-modal" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}
        onPointerDown={movable ? (e) => {
          const target = e.target as Element;
          if (e.button !== 0 || !e.isPrimary || !e.currentTarget.contains(target) || target.closest('button, a, input, textarea, select')) return;
          if (e.pointerType === 'mouse') e.preventDefault();
          const modal = e.currentTarget;
          const rect = modal.getBoundingClientRect();
          const bounds = modal.parentElement!.getBoundingClientRect();
          drag.current = {
            pointerX: e.clientX - position.current.x, pointerY: e.clientY - position.current.y,
            minX: position.current.x + bounds.left + 8 - rect.left,
            maxX: position.current.x + bounds.right - 8 - rect.right,
            minY: position.current.y + bounds.top + 8 - rect.top,
            maxY: position.current.y + bounds.bottom - 8 - rect.bottom,
          };
          modal.setPointerCapture(e.pointerId);
        } : undefined}
        onPointerMove={movable ? (e) => {
          const start = drag.current;
          if (!start || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const x = Math.max(start.minX, Math.min(start.maxX, e.clientX - start.pointerX));
          const y = Math.max(start.minY, Math.min(start.maxY, e.clientY - start.pointerY));
          position.current = { x, y };
          e.currentTarget.style.translate = `${x}px ${y}px`;
        } : undefined}
        onLostPointerCapture={movable ? () => { drag.current = undefined; } : undefined}>
        <div className="chat-modal-head">
          {header ?? <b>{title}</b>}
          {closeButton && onClose && <button className="icon-btn" title={t('Закрыть')} onClick={onClose}>
            <Icon name="close" />
          </button>}
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

const msgs = (n: number) => plural(n, 'сообщение', 'сообщения', 'сообщений');

/** The chat list keeps running under the bar in the composer's place. */
function ChatModeBar({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const box = el?.parentElement;
    if (!el || !box) return;
    const set = () => syncComposerHeight(el);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => {
      ro.disconnect();
      box.style.removeProperty('--composer-h');
    };
  }, []);
  return (
    <div ref={ref} className="composer sel-mode">
      {children}
    </div>
  );
}

/** The last search jump already shown, shared by every mount of the chat view. */
let jumpDone = 0;

export function ChatBody({ app, chat, channel, compact, directPeer, splitHeader, historyIntro, messagingBlocked }: {
  app: AppState; chat: Chat; channel: Channel; compact?: boolean; directPeer?: string; splitHeader?: ReactNode; historyIntro?: ReactNode; messagingBlocked?: boolean;
}) {
  const welcome = !!channel.welcome || (!directPeer && channel.room === `${app.server.id}-welcome`);
  const cls = 'chat compose-chat' + (app.glassChat ? ' transparent' : '') + (welcome ? ' welcome-chat' : '');
  const title = directPeer ? channel.name : channel.kind === 'voice' ? t('чат «{0}»', { 0: channel.name }) : `#${channel.name}`;
  const me = app.name;
  const serverId = directPeer ? undefined : app.serverOfRoom(channel.room)?.id;
  const timeoutUntil = serverId && serverId in app.chatTimeouts ? app.chatTimeouts[serverId] : chat.timeoutUntil;
  const [, updateClock] = useState(0);
  const timedOut = !!timeoutUntil && timeoutUntil * 1000 > Date.now();
  useEffect(() => {
    if (!timedOut || !timeoutUntil) return;
    const wake = window.setTimeout(() => updateClock((version) => version + 1), Math.max(0, timeoutUntil * 1000 - Date.now()));
    return () => window.clearTimeout(wake);
  }, [timedOut, timeoutUntil]);
  const mentionPeople = useMemo(() => directPeer ? undefined : app.members.map((m) => m.username).filter((n) => n !== me), [app.members, directPeer, me]);
  useOpenChat(channel.room);

  const [menu, setMenu] = useState<{ m: ChatMessage; x: number; y: number; row?: HTMLElement; lift?: boolean; photo?: string } | null>(null);
  const [reply, setReply] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [seed, setSeed] = useState<{ key: number; text: string | null } | null>(null);
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [del, setDel] = useState<Id[] | null>(null);
  const [fwd, setFwd] = useState<Id[] | null>(null);
  const [focus, setFocus] = useState<{ id: Id; n: number } | null>(null);
  const [sent, setSent] = useState<{ room: string }>();
  const messageFlights = useRef(new Map<string, MessageFlightSource>()).current;
  useLayoutEffect(() => () => messageFlights.clear(), [channel.room, messageFlights]);
  const pinnedView = chat.view === 'pinned';
  const [search, setSearch] = useState<{ room: string; query: string } | null>(null);
  const searching = search?.room === channel.room && !pinnedView && selected === null;
  useLayoutEffect(() => {
    setChatSearchActive(channel.room, searching);
    return () => setChatSearchActive(channel.room, false);
  }, [channel.room, searching]);
  const showingResults = searching && !!search.query.trim();
  useLayoutEffect(() => {
    if (pinnedView || selected !== null) setSearch(null);
  }, [pinnedView, selected !== null]);
  const modeBarOpen = pinnedView || selected !== null || searching;
  useEffect(() => {
    const open = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== channel.room) return;
      setSelected(null);
      chat.setView('all');
      setSearch((current) => current?.room === channel.room ? null : { room: channel.room, query: '' });
    };
    window.addEventListener(CHAT_SEARCH, open);
    return () => window.removeEventListener(CHAT_SEARCH, open);
  }, [channel.room, chat.setView]);
  const lastComposerMode = useRef({ room: channel.room, modeBarOpen });
  const returningToComposer = !modeBarOpen && lastComposerMode.current.modeBarOpen && lastComposerMode.current.room === channel.room;
  useLayoutEffect(() => {
    lastComposerMode.current = { room: channel.room, modeBarOpen };
  }, [channel.room, modeBarOpen]);

  useEffect(() => {
    setMenu(null);
    setReply(null);
    setEditing(null);
    setSelected(null);
    setSearch(null);
    setDel(null);
    setFwd(null);
  }, [channel.room]);

  const byId = useMemo(() => new Map(chat.messages.map((m) => [String(m.id), m])), [chat.messages]);
  useEffect(() => {
    if (reply && !byId.has(String(reply.id))) setReply(null);
    if (editing && !byId.has(String(editing.id))) setEditing(null);
    if (selected) {
      const next = new Set([...selected].filter((id) => byId.has(id)));
      if (next.size !== selected.size) setSelected(next);
    }
  }, [byId]); // eslint-disable-line react-hooks/exhaustive-deps

  const seedText = (text: string | null) => setSeed({ key: Date.now(), text });
  const draft = useRef('');
  const stash = useRef('');
  const startReply = (m: ChatMessage) => {
    seedText(editing ? stash.current : null);
    setEditing(null);
    setReply(m);
  };
  const startEdit = (m: ChatMessage) => {
    if (!editing) stash.current = draft.current;
    setReply(null);
    setEditing(m);
    seedText(m.content);
  };
  const cancelBar = () => {
    if (editing) seedText(stash.current);
    setReply(null);
    setEditing(null);
  };
  // The Clipboard API needs focus and HTTPS; otherwise copy through a hidden textarea.
  const copyLegacy = (text: string) => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  };
  const copy = (text: string) => {
    const done = (ok: boolean) => app.notify(ok ? t('Скопировано') : t('Не удалось скопировать'), ok ? 'success' : 'error');
    if (!navigator.clipboard) return done(copyLegacy(text));
    navigator.clipboard.writeText(text).then(
      () => done(true),
      () => done(copyLegacy(text)),
    );
  };
  const jump = (id: Id) => {
    if (!byId.has(String(id))) {
      // An old message (a pin from long ago) is not loaded yet: load history back to it, then jump (as search does).
      void chat.reveal(id).then((ok) => !ok && app.notify(t('Сообщение не найдено, возможно его удалили')));
      return;
    }
    if (pinnedView) chat.setView('all');
    setFocus({ id, n: Date.now() });
  };
  useEffect(() => {
    const req = chat.jumpReq;
    // The request outlives this view; reopening the chat must not jump to the found message again.
    if (!req || req.n <= jumpDone) return;
    jumpDone = req.n;
    setFocus({ id: req.id, n: Date.now() });
  }, [chat.jumpReq]);
  const selectionAnchor = useRef<{ id: Id; top: number } | null>(null);
  const selectionRow = (id: Id) => {
    const list = rootRef.current?.querySelector<HTMLElement>('.chat-scroll');
    const row = list?.querySelector<HTMLElement>(`:scope > [data-mid="${CSS.escape(String(id))}"]`);
    return { list, row };
  };
  useLayoutEffect(() => {
    const point = selectionAnchor.current;
    selectionAnchor.current = null;
    if (!selected || !point) return;
    const { list, row } = selectionRow(point.id);
    if (list && row) list.scrollTop += row.getBoundingClientRect().top - point.top;
  }, [selected]);
  const toggle = (m: ChatMessage) =>
    setSelected((s) => {
      const next = new Set(s ?? []);
      const k = String(m.id);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  const selList = (selected ? chat.messages.filter((m) => selected.has(String(m.id))) : []) as ChatMessage[];

  const photoItems = (url: string): MenuItem[] => {
    const saved = (res: 'ok' | 'cancel' | 'fail') => res === 'fail' && app.notify(t('Не удалось сохранить фото'), 'error');
    // Phones only get Save (the system share sheet has "Save image").
    if (touchDevice()) return [{ icon: 'download', label: t('Сохранить фото'), run: () => void savePhoto(url, false).then(saved) }];
    return [
      {
        icon: 'copy',
        label: t('Копировать изображение'),
        run: () => void copyPhoto(url).then((ok) => app.notify(ok ? t('Изображение скопировано') : t('Не удалось скопировать'), ok ? 'success' : 'error')),
      },
      { icon: 'download', label: t('Сохранить как…'), run: () => void savePhoto(url, true).then(saved) },
    ];
  };
  // Pin notes and the pinned list are not selectable: no multi-select there.
  const selectItem = (m: ChatMessage): MenuItem[] =>
    pinnedView || m.sys ? [] : [{ icon: 'check', label: t('Выделить'), run: () => {
            const { row } = selectionRow(m.id);
            selectionAnchor.current = row ? { id: m.id, top: row.getBoundingClientRect().top } : null;
            setSelected(new Set([String(m.id)]));
          } }];
  const menuItems = (m: ChatMessage, photo?: string): MenuItem[] => {
    if (isMembershipMessage(m)) return [];
    if (m.sys) {
      return [
        ...selectItem(m),
        { icon: 'trash', label: t('Удалить'), danger: true, tail: true, page: 'delete', run: () => setDel([m.id]) },
      ];
    }
    const mine = m.user === me;
    const items: MenuItem[] = [{ icon: 'reply', label: t('Ответить'), run: () => startReply(m) }];
    if (mine) items.push({ icon: 'pencil', label: t('Изменить'), tail: true, run: () => startEdit(m) });
    items.push(
      ...(m.content ? [{ icon: 'copy' as IconName, label: t('Копировать текст'), run: () => copy(m.content) }] : []),
      ...(photo ? photoItems(photo) : []),
      { icon: m.pinned ? 'pin-off' : 'pin', label: m.pinned ? t('Открепить') : t('Закрепить'), run: () => chat.pin(m.id, !m.pinned) },
      { icon: 'reply', label: t('Переслать'), flip: true, run: () => setFwd([m.id]) },
      ...selectItem(m),
      { icon: 'trash', label: t('Удалить'), danger: true, tail: true, page: 'delete', run: () => setDel([m.id]) },
    );
    return items;
  };

  const delMine = del ? del.every((id) => byId.get(String(id))?.user === me) : false;
  const doDelete = (scope: 'me' | 'all') => {
    if (!del) return;
    chat.remove(del, scope);
    setDel(null);
    setSelected(null);
  };

  const { open: openDirect } = useDirectChats();
  const doForward = (to: ForwardTarget) => {
    if (!fwd) return;
    const ids = [...fwd].sort((a, b) => Number(a) - Number(b));
    const label = 'peer' in to ? to.peer.displayName : `${to.server.name} · ${to.label}`;
    chat.forward(ids, to.room, (_to, count) => {
      app.notify(count ? t('Переслано: {0} → {1}', { 0: msgs(count), 1: label }) : t('Не удалось переслать'), count ? 'success' : 'error');
      // Forwarded to another chat: navigate through the URL, which both desktop and mobile layouts parse.
      if (!count || to.room === channel.room) return;
      if ('peer' in to) {
        void openDirect(to.peer.username).catch((err: Error) => app.notify(err.message, 'error'));
        return;
      }
      const url = paths.channel(to.server.id, to.channel.id, to.channel.kind === 'voice');
      if (location.pathname === url) return;
      history.pushState({ prev: location.pathname }, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    setFwd(null);
    setSelected(null);
  };

  const replyTarget = reply ?? editing;
  const replyName = useDisplayName(reply?.user ?? '');
  const bar = replyTarget ? (
    <div className="composer-bar">
      <Icon name={editing ? 'pencil' : 'reply'} size={18} />
      {firstPhotoUrl(replyTarget.attachments) && <img className="rq-thumb" src={firstPhotoUrl(replyTarget.attachments)} alt="" draggable={false} />}
      <button type="button" className="cb-text" onClick={() => jump(replyTarget.id)}>
        <b>{editing ? t('Редактирование') : <>{t('Ответ ')}{replyName}</>}</b>
        <span>{previewText(replyTarget)}</span>
      </button>
      <button type="button" className="icon-btn" title={t('Отменить')} onClick={cancelBar}>
        <Icon name="close" size={18} />
      </button>
    </div>
  ) : null;

  const list = pinnedView ? chat.pinned : chat.messages;
  const menuMessage = menu && (byId.get(String(menu.m.id)) ??
    chat.pinned.find((m) => String(m.id) === String(menu.m.id)) ?? menu.m);
  const canReact = (m: ChatMessage) => isMembershipMessage(m) || (!welcome && !m.sys);

  const lastId = chat.messages.length ? chat.messages[chat.messages.length - 1].id : 0;
  // Read up to the newest message that has been on screen, so leaving halfway keeps the rest unread.
  const seen = useRef(0);
  const onSeen = (id: number) => {
    seen.current = Math.max(seen.current, id);
    if (document.visibilityState === 'visible') chat.markRead(seen.current);
  };
  useEffect(() => {
    seen.current = 0;
  }, [channel.room]);
  useEffect(() => {
    const mark = () => document.visibilityState === 'visible' && seen.current && chat.markRead(seen.current);
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [chat.markRead]); // eslint-disable-line react-hooks/exhaustive-deps
  // A mark made while the socket was reconnecting was dropped: send it once the socket is back.
  useEffect(() => {
    if (chat.connected && seen.current && document.visibilityState === 'visible') chat.markRead(seen.current);
  }, [chat.connected]); // eslint-disable-line react-hooks/exhaustive-deps
  const readUpTo = Object.entries(chat.reads).reduce((acc, [u, id]) => (u !== me && id > acc ? id : acc), 0);
  // The "New" divider: what was read when the chat opened, fixed once when history arrives.
  // Computed during render, not in an effect: otherwise the list first rendered without the divider
  // and everything below jumped a frame later.
  // If everything was read and the chat is visible, the mark follows new messages:
  // a message arriving in an open chat is already read and needs no divider.
  const [mark, setMark] = useState<{ room: string; id: number; line: boolean; closingAt?: number } | null>(null);
  const newClosing = !!mark?.line && mark.room === channel.room && mark.closingAt === Number(lastId);
  useEffect(() => {
    if (!mark?.line || mark.room !== channel.room || !lastId || chat.myRead < Number(lastId)) return;
    const timer = window.setTimeout(() => {
      setMark((current) => current !== mark ? current : newClosing
        ? { room: mark.room, id: Number(lastId), line: false }
        : { ...mark, closingAt: Number(lastId) });
    }, newClosing ? 280 : 10_000);
    return () => window.clearTimeout(timer);
  }, [mark, channel.room, lastId, chat.myRead, newClosing]);
  let newAfter = mark?.room === channel.room ? mark.id : 0;
  // Taken from fresh history only: a cached list or stale read mark put the line in the wrong place.
  if (mark?.room !== channel.room && chat.room === channel.room && chat.synced) {
    newAfter = chat.myRead;
    const line = chat.messages.some((m) => isUnreadMessage(m, me) && Number(m.id) > chat.myRead);
    if (line && !newAfter) newAfter = -1;
    setMark({ room: channel.room, id: newAfter, line });
  } else if (mark && mark.room === channel.room && !mark.line && Number(lastId) > mark.id) {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      newAfter = Number(lastId);
      setMark({ ...mark, id: Number(lastId) });
    } else setMark({ ...mark, line: true });
  }

  // Pinned banner: the latest pin not below the current scroll position.
  const rootRef = useRef<HTMLDivElement>(null);
  const [viewPin, setViewPin] = useState(0);
  const pins = chat.pinned;
  let pinIdx = pins.findIndex((p) => Number(p.id) === viewPin);
  if (pinIdx < 0 && pins.length) {
    // No pin row above among the rendered rows: the latest pin older than them (or than loaded history), otherwise the first one.
    const firstLoaded = viewPin < 0 ? -viewPin : chat.messages.length ? Number(chat.messages[0].id) : Infinity;
    pins.forEach((p, i) => {
      if (Number(p.id) < firstLoaded) pinIdx = i;
    });
    if (pinIdx < 0) pinIdx = 0;
  }
  const shownPin = pinIdx >= 0 ? pins[pinIdx] : null;
  const showBanner = !!shownPin && !pinnedView && !selected && !searching;
  const isOnScreen = (id: Id) => {
    const root = rootRef.current;
    const scroll = root?.querySelector<HTMLElement>('.chat-scroll');
    const row = scroll?.querySelector<HTMLElement>(`[data-mid="${CSS.escape(String(id))}"]`);
    if (!scroll || !row) return false;
    const cs = getComputedStyle(scroll);
    const a = scroll.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    return r.bottom > a.top + parseFloat(cs.paddingTop) && r.top < a.bottom - parseFloat(cs.paddingBottom);
  };
  const lastPinJump = useRef<Id | null>(null);
  // Tap: jump to the shown pin; if already there and on screen, jump to the previous one (cyclic).
  const openPin = () => {
    if (!shownPin) return;
    const again = String(lastPinJump.current) === String(shownPin.id) && isOnScreen(shownPin.id);
    const target = again && pins.length > 1 ? pins[(pinIdx - 1 + pins.length) % pins.length] : shownPin;
    lastPinJump.current = target.id;
    setViewPin(Number(target.id));
    jump(target.id);
  };
  // Numbered in order: the oldest pin is #1.
  const pinNo = pinIdx + 1;
  const pinInvite = shownPin?.content ? firstInvitePath(shownPin.content) : null;
  const invitation = usePinnedInvite(showBanner ? pinInvite : null);
  const inviteServer = invitation?.preview?.card;
  const banner = showBanner ? (
    <div className="pin-banner">
      {pins.length > 4 ? (
        <>
          <span className="pb-count" title={t('Закреп {0} из {1}', { 0: pinNo, 1: pins.length })}>{pinNo}</span>
          <span className="pb-bars" aria-hidden="true">
            <i className="on" />
          </span>
        </>
      ) : (
        <span className="pb-bars" aria-hidden="true">
          {pins.map((p, i) => (
            <i key={p.id} className={i === pinIdx ? 'on' : ''} />
          ))}
        </span>
      )}
      {!pinInvite && firstPhotoUrl(shownPin.attachments) && (
        <img className="rq-thumb pb-thumb" src={firstPhotoUrl(shownPin.attachments)} alt="" draggable={false} onClick={openPin} />
      )}
      {inviteServer && (
        <span className="rq-thumb pb-thumb pb-invite-avatar" aria-hidden="true" style={{ background: serverBackground(inviteServer) }} onClick={openPin}>
          {!inviteServer.avatar && inviteServer.short}
          <ServerAvatarPhoto server={inviteServer} />
        </span>
      )}
      <button type="button" className="pb-body" onClick={openPin} title={t('Перейти к сообщению')}>
        <b>{t('Закреплённое сообщение')}</b>
        {pinInvite ? <span>{invitation?.error ?? (inviteServer
          ? t('Приглашение на сервер: {0}', { 0: inviteServer.name })
          : t('Загружаем приглашение…'))}</span> : <span>
          {shownPin.fwd ? (
            <>
              {t('Переслано от ')}
              <span
                className="pb-name"
                role="link"
                onClick={(e) => {
                  e.stopPropagation();
                  openProfile(shownPin.fwd!.user, { inChat: true, direct: !!directPeer });
                }}
              >
                <DisplayName name={shownPin.fwd.user} />
              </span>
              :{' '}
            </>
          ) : null}
          {previewText(shownPin)}
        </span>}
      </button>
      <button type="button" className="icon-btn pb-unpin" title={t('Открепить')} aria-label={t('Открепить сообщение')} onClick={() => chat.pin(shownPin.id, false)}>
        <Icon name="pin-off" size={18} />
      </button>
    </div>
  ) : null;

  return (
    <div ref={rootRef} className={cls + (selected ? ' is-selecting' : '') + (showBanner ? ' with-pin' : '') + (splitHeader ? ' with-direct-chat-head' : '')}>
      {splitHeader && <header className="main-head direct-chat-head">{splitHeader}</header>}
      {banner}
      {showingResults ? (
        <ChatSearchResults room={channel.room} value={search.query} me={me} go={(id) => {
          setSearch(null);
          jump(id);
        }} />
      ) : <MessageList
        key={pinnedView ? 'pinned' : 'all'}
        messages={list}
        direct={!!directPeer}
        historyIntro={pinnedView ? undefined : historyIntro}
        room={channel.room}
        sent={!pinnedView && sent?.room === channel.room ? sent : undefined}
        messageFlights={pinnedView ? undefined : messageFlights}
        me={me}
        more={!pinnedView && chat.hasMore}
        loadingOlder={chat.loadingOlder}
        olderError={!pinnedView && chat.olderError}
        onOlder={pinnedView ? undefined : () => void chat.loadOlder()}
        empty={
          pinnedView ? (
            <>
              <b>{t('Закреплённых пока нет')}</b>
              {t('Закрепите важное сообщение через меню по правой кнопке или долгому нажатию.')}
            </>
          ) : historyIntro ? (
            <>
              <b>{t('Здесь пока нет сообщений')}</b>
              {!messagingBlocked && t('Напишите первым')}
            </>
          ) : (
            <>
              <b>{chat.connected || chat.known ? t('Добро пожаловать в {0}', { 0: title }) : t('Подключаемся к чату…')}</b>
              {(chat.connected || chat.known) && (welcome ? t('Здесь будут появляться новые участники сервера') : t('Сообщений пока нет. Напишите первым'))}
            </>
          )
        }
        onMenu={(m, x, y, row, lift) => {
          if (welcome && !isMembershipMessage(m)) return;
          const img = document.elementFromPoint(x, y)?.closest('img');
          const urls = (m.attachments ?? []).filter((a) => !a.video && !a.file).map((a) => a.url);
          const hit = img ? urls.find((u) => img.src.endsWith(u) || img.src === u) : undefined;
          const photo = hit ?? urls[0];
          if (photo && touchDevice()) prefetchPhoto(photo);
          setMenu({ m, x, y, row, lift, photo });
        }}
        onReply={welcome ? undefined : startReply}
        onReact={(m, e) => canReact(m) && chat.react(m.id, e)}
        selecting={!!selected}
        selected={selected ?? undefined}
        onToggle={toggle}
        onJump={jump}
        focus={focus}
        readUpTo={readUpTo}
        myRead={pinnedView ? undefined : chat.myRead}
        newAfter={pinnedView ? 0 : newAfter}
        newClosing={!pinnedView && newClosing}
        ready={pinnedView || chat.synced || (chat.known && (!!directPeer || !chat.messages.length))}
        onView={setViewPin}
        onSeen={pinnedView ? undefined : onSeen}
        onNewBelow={
          pinnedView
            ? undefined
            : (id) => setMark((m) => (m && m.room === channel.room && !m.line ? { ...m, id: id || -1, line: true } : m))
        }
      />}
      {selected ? (
        <ChatModeBar>
          <button type="button" className="round" title={t('Отменить выделение')} onPointerDown={(e) => springPointerDown(e, e.currentTarget)}
            onClick={(e) => springNavigate(e, () => setSelected(null))}>
            <Icon name="close" />
          </button>
          <div className="field sb-field">
          <span className="sb-count">{selected.size ? t('Выбрано: {0}', { 0: selected.size }) : t('Выберите сообщения')}</span>
          <button className="sb-act" disabled={!selected.size} title={t('Копировать')} onClick={() => {
            copy(selList.map((m) => (selList.length > 1 ? `${m.user}: ${previewText(m)}` : previewText(m))).join('\n'));
            setSelected(null);
          }}>
            <Icon name="copy" />
          </button>
          <button className="sb-act" disabled={!selected.size || selList.some((m) => m.sys)} title={selList.some((m) => m.sys) ? t('Строки о закрепе не пересылаются') : t('Переслать')} onClick={() => setFwd(selList.map((m) => m.id))}>
            <Icon name="reply" className="flip" />
          </button>
          <button className="sb-act danger" disabled={!selected.size} title={t('Удалить')} onClick={() => setDel(selList.map((m) => m.id))}>
            <Icon name="trash" />
          </button>
          </div>
        </ChatModeBar>
      ) : searching ? (
        <ChatModeBar>
          <button type="button" className="round" title={t('К чату')} aria-label={t('К чату')} onPointerDown={(e) => springPointerDown(e, e.currentTarget)}
            onClick={(e) => springNavigate(e, () => setSearch(null))}>
            <Icon name="close" />
          </button>
          <div className="field sb-field chat-search-field" onPointerDown={(e) => {
            if (!(e.target as Element).closest('button')) liftPointerDown(e.nativeEvent, e.currentTarget);
          }}>
            <Icon name="search" className="sb-pin" size={18} />
            <input autoFocus value={search.query} placeholder={t('Поиск по чату')} aria-label={t('Поиск по чату')}
              maxLength={100} enterKeyHint="search" onChange={(e) => setSearch({ room: channel.room, query: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { e.stopPropagation(); setSearch(null); }
                if (e.key === 'Enter') e.preventDefault();
              }} />
            {search.query && <button type="button" className="sb-act" aria-label={t('Очистить поиск')}
              onPointerDown={(e) => e.preventDefault()} onClick={() => setSearch({ room: channel.room, query: '' })}>
              <Icon name="close" size={18} />
            </button>}
          </div>
        </ChatModeBar>
      ) : pinnedView ? (
        <ChatModeBar>
          <button type="button" className="round" title={t('К чату')} aria-label={t('К чату')} onPointerDown={(e) => springPointerDown(e, e.currentTarget)}
            onClick={(e) => springNavigate(e, () => chat.setView('all'))}>
            <Icon name="close" />
          </button>
          <div className="field sb-field">
            <Icon name="pin-fill" className="sb-pin" size={18} />
            <span className="sb-count">{t('Закреплённые · ')}{chat.pinned.length}</span>
          </div>
        </ChatModeBar>
      ) : welcome ? null : (
        <Composer
          animateReturn={returningToComposer}
          placeholder={messagingBlocked ? t('Связь с собеседником недоступна') : compact ? t('Сообщение') : t('Написать в {0}', { 0: title })}
          timeoutUntil={timedOut ? timeoutUntil : undefined}
          bar={bar}
          seed={seed}
          onCancel={replyTarget ? cancelBar : undefined}
          onDraft={(t) => (draft.current = t)}
          allowPhotos={!editing && !messagingBlocked && !timedOut}
          people={mentionPeople}
          onError={(t) => app.notify(t, 'error')}
          onSend={(text, photos, input) => {
            if (editing) {
              const t = text.trim();
              if (!t) return false;
              if (t !== editing.content) chat.edit(editing.id, t);
              setEditing(null);
              if (stash.current) window.setTimeout(() => seedText(stash.current), 0);
              return true;
            }
            const source = input && text.trim() ? captureMessageFlight(input) : undefined;
            const sendId = source ? String(++messageFlightId) : undefined;
            const ok = chat.send(text, reply?.id ?? null, photos, sendId);
            if (ok) {
              if (source && sendId) {
                for (const [id, pending] of messageFlights) {
                  if (source.at - pending.at > MESSAGE_FLIGHT_MAX_AGE) messageFlights.delete(id);
                }
                messageFlights.set(sendId, source);
              }
              setReply(null);
              setSent({ room: channel.room });
            }
            return ok;
          }}
          onTyping={chat.notifyTyping}
          onEmojiPick={(emoji) => rememberEmoji(app.me.id, emoji)}
          disabled={!chat.connected || messagingBlocked || timedOut}
        />
      )}

      {menu && (
        <MessageMenu
          x={menu.x}
          y={menu.y}
          row={menu.row}
          lift={menu.lift}
          del={{
            mine: menu.m.user === me,
            run: (scope) => {
              chat.remove([menu.m.id], scope);
              setSelected(null);
            },
          }}
          directRead={directPeer && !menu.m.sys && menu.m.user === me ? Number(menu.m.id) <= readUpTo : undefined}
          readsOf={directPeer || menu.m.sys ? undefined : {
            room: channel.room, id: menu.m.id,
            reactions: menuMessage?.reactions,
            unread: menu.m.user === me && Number(menu.m.id) > readUpTo,
          }}
          items={menuItems(menu.m, menu.photo)}
          react={
            !canReact(menu.m)
              ? undefined
              : {
                  mine: (menuMessage?.reactions ?? []).filter((r) => r.users.includes(me)).map((r) => r.e),
                  quick: quickReactions(app.me.id),
                  pick: (emoji) => {
                    if (chat.react(menu.m.id, emoji)) rememberEmoji(app.me.id, emoji);
                  },
                }
          }
          onClose={() => setMenu(null)}
        />
      )}

      {del && (
        <ChatModal title={del.length > 1 ? t('Удалить {0}?', { 0: msgs(del.length) }) : t('Удалить сообщение?')} onClose={() => setDel(null)}>
          <p className="chat-modal-text">
            {delMine
              ? t('Можно убрать только у себя или удалить у всех участников чата.')
              : t('Чужие сообщения можно убрать только у себя, у остальных они останутся.')}
          </p>
          <div className="chat-modal-actions">
            {delMine && (
              <button className="btn btn-danger" onClick={() => doDelete('all')}>
                {t('Удалить у всех')}
              </button>
            )}
            <button className={'btn ' + (delMine ? 'btn-ghost' : 'btn-danger')} onClick={() => doDelete('me')}>
              {t('Удалить у меня')}
            </button>
            <button className="btn btn-ghost" onClick={() => setDel(null)}>
              {t('Отмена')}
            </button>
          </div>
        </ChatModal>
      )}

      {fwd && (
        <ChatModal title={t('Переслать {0}', { 0: msgs(fwd.length) })} onClose={() => setFwd(null)}>
          <ForwardTargets app={app} currentRoom={channel.room} onForward={doForward} />
        </ChatModal>
      )}
    </div>
  );
}
