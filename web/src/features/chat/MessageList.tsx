import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { haptic } from '../../shared/haptic';
import { Icon } from '../../shared/icons';
import { firstPhotoUrl, handleOf, isCallMessage, isMembershipMessage, isUnreadMessage, type Attachment, type ChatMessage } from '../../shared/model';
import { ServerMembershipMessage, WelcomeMessage } from './WelcomeMessage';
import { Avatar } from '../../shared/ui/Avatar';
import { Nick, ServerNamesContext, useDisplayName } from '../members/Nick';
import { userMenuProps } from '../members/userMenu';
import { unreadCount } from './unread';
import { easing, scrollEase, stopEase, stopNativeMomentum } from '../../shared/scroll';
import { CHAT_VIEWPORT_RESIZE } from '../../shared/ui/keyboardViewport';
import { useEdgeSpring } from '../../shared/ui/edgeSpring';
import { openProfile } from '../profile/profile';
import { LinkPreview } from './LinkPreview';
import { invitePreviewPath } from '../servers/inviteLink';
import { firstLink, LONG_PRESS_MS, mentionsMe, withMentions } from './mentions';
import { FileList, PhotoGrid, PhotoViewer, photosWidth } from './Photos';
import { dateFormat, lang, t } from '../../shared/i18n';
import { flyMessageBubble, MESSAGE_FLIGHT_MAX_AGE, type MessageFlightSource } from './messageFlight';
import { measureGroupAvatars, placeGroupAvatars, type GroupAvatar } from './groupAvatars';

const timeFmt = dateFormat({ hour: '2-digit', minute: '2-digit' });
const dayFmt = dateFormat({ day: 'numeric', month: 'long' });

function CallHistoryMessage({ message, me, date, press }: {
  message: ChatMessage; me: string; date: Date; press?: ComponentPropsWithoutRef<'div'>;
}) {
  const name = useDisplayName(message.user, false);
  const mine = message.user === me;
  const declined = message.sys === 'call-declined';
  const unanswered = message.sys === 'call-unanswered' || message.sys === 'call-missed';
  const missed = unanswered && !mine;
  let label = mine ? t('Вы начали звонок') : t('{name} начал звонок', { name });
  if (missed) label = t('Вы пропустили звонок от {name}', { name });
  if (message.sys === 'call-ended') label = t('Звонок завершён');
  if (message.sys === 'call-finished') {
    const seconds = Number(message.content);
    if (Number.isSafeInteger(seconds) && seconds > 0) {
      const duration = [
        [Math.floor(seconds / 3600), 'hour'],
        [Math.floor(seconds / 60) % 60, 'minute'],
        [seconds % 60, 'second'],
      ] as const;
      const formatted = duration.filter(([value]) => value > 0)
        .map(([value, unit]) => new Intl.NumberFormat(lang, { style: 'unit', unit, unitDisplay: 'short' }).format(value))
        .join(' ');
      label = mine
        ? t('Вы начали звонок, который продлился {duration}', { duration: formatted })
        : t('{name} начал звонок, который продлился {duration}', { name, duration: formatted });
    }
  }
  return <div {...press} className={'sys-row call-result' + (declined ? ' declined' : '') + (message.leaving ? ' msg-out' : '')}
    data-mid={message.id}>
    <span className="date-pill sys-note sn-one">
      <Icon name={declined ? 'phone-declined' : missed ? 'phone-missed' : 'phone'} size={16} />
      <span>{label}</span>
      <time dateTime={date.toISOString()}>{timeFmt.format(date)}</time>
    </span>
  </div>;
}

function fwdTime(orig: Date, msg: Date) {
  const t = timeFmt.format(orig);
  return orig.toDateString() === msg.toDateString() ? t : `${dayFmt.format(orig)}, ${t}`;
}

function dayLabel(d: Date) {
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return t('Сегодня');
  if (d.toDateString() === y.toDateString()) return t('Вчера');
  return dayFmt.format(d);
}

export interface MessageActions {
  onMenu?: (m: ChatMessage, x: number, y: number, row?: HTMLElement, lift?: boolean) => void;
  onReply?: (m: ChatMessage) => void;
  onReact?: (m: ChatMessage, emoji: string) => void;
  selecting?: boolean;
  selected?: Set<string>;
  onToggle?: (m: ChatMessage) => void;
  onJump?: (id: number | string) => void;
  focus?: { id: number | string; n: number } | null;
  /** The pin to show: the one on screen or the latest above; a negative id means no pin row is rendered above, so the latest pin older than that first rendered row. */
  onView?: (pinId: number) => void;
  /** The newest message that has been on screen: the read mark follows it, not the newest loaded one. */
  onSeen?: (id: number) => void;
  /** Messages from others came in while the feed was not at the end: the "New" line goes after my read mark. */
  onNewBelow?: (readId: number) => void;
  readUpTo?: number;
  /** My read mark: messages after it, from others, count on the scroll-down button. */
  myRead?: number;
  newAfter?: number;
  newClosing?: boolean;
  /** The messages are fresh from the server (not a cache or the previous room): only then the first screen is placed. */
  ready?: boolean;
  more?: boolean;
  loadingOlder?: boolean;
  olderError?: boolean;
  onOlder?: () => void;
}

// lang is passed only so the memoized list re-renders on a language switch
type ListProps = { direct?: boolean; preview?: boolean; messages: ChatMessage[]; me: string; empty: ReactNode; historyIntro?: ReactNode; room?: string; lang?: string; sent?: { room: string }; messageFlights?: Map<string, MessageFlightSource>; onResult?: (id: ChatMessage['id']) => void; searchQuery?: string } & MessageActions;

/**
 * Messages rendered at once and added per step when scrolled to the top. The rest of loaded history stays
 * in memory: a long list in the DOM made scrolling and loading stutter on phones.
 */
const WINDOW = 60;
const STEP = 40;
/** Never keep more rows than this in the DOM; rows far from the viewport go back to memory. */
const MAX_ROWS = 140;
/** Where each room was left: the row at the top of the viewport and its offset. A room left at the end has none.
 * Kept across reloads: on a computer the tab is reloaded far more often than a chat is reopened. */
const SPOTS_KEY = 'oreol.spots';
const spots = new Map<string, { id: string; top: number }>(
  (() => {
    try {
      return JSON.parse(localStorage.getItem(SPOTS_KEY) || '[]');
    } catch {
      return [];
    }
  })(),
);
function setSpot(room: string, spot: { id: string; top: number } | null) {
  const had = spots.get(room);
  if (spot ? had?.id === spot.id && Math.abs(had.top - spot.top) < 1 : !had) return;
  spots.delete(room);
  if (spot) spots.set(room, spot);
  try {
    localStorage.setItem(SPOTS_KEY, JSON.stringify([...spots].slice(-100)));
  } catch {
    /* ignore */
  }
}
/** Opened from a notification: the room starts at the "New" line, not where it was left. */
export function dropSpot(room: string) {
  setSpot(room, null);
}
/** How far above the top of the input a message has to come to count as read, px. */
const READ_EDGE_TOLERANCE = 2;

function visibleFeedBounds(el: HTMLElement) {
  const box = el.getBoundingClientRect();
  const { paddingTop, paddingBottom } = getComputedStyle(el);
  const field = el.parentElement?.querySelector<HTMLElement>(':scope > .composer .field');
  const fieldTop = field?.getBoundingClientRect().top;
  const top = box.top + parseFloat(paddingTop);
  const bottom = Math.min(box.bottom - parseFloat(paddingBottom), fieldTop ?? box.bottom);
  return { box, top, bottom, fieldTop };
}
/** Pages of older history loaded at most to find a saved spot after a reload. */
const SEEK_PAGES = 8;
const SKELETON_WIDTHS = [132, 178, 116, 218, 164, 258, 204, 148];

function MessageSkeletons({ direct }: { direct?: boolean }) {
  return SKELETON_WIDTHS.map((width, index) => (
    <div key={index} className="msg skel-row" style={{ '--skel-bubble-width': `${width}px` } as React.CSSProperties} aria-hidden="true">
      {!direct && <span className="skel-avatar" />}
      <span className="skel-msg" />
    </div>
  ));
}
/** A pause longer than this between two messages of one person starts a new group. */
const GROUP_GAP_MS = 10 * 60 * 1000;

/**
 * The list re-renders only when what it shows changes. Previously any app update (someone speaking, typing,
 * presence) rebuilt every message and caused stalls on phones. Handlers, new on each ChatBody render,
 * are replaced with stable ones that call the latest version.
 */
export function MessageList(props: ListProps) {
  const latest = useRef(props);
  latest.current = props;
  const stable = useMemo(
    () => ({
      onMenu: (m: ChatMessage, x: number, y: number, row?: HTMLElement, lift?: boolean) => latest.current.onMenu?.(m, x, y, row, lift),
      onReply: (m: ChatMessage) => latest.current.onReply?.(m),
      onReact: (m: ChatMessage, e: string) => latest.current.onReact?.(m, e),
      onToggle: (m: ChatMessage) => latest.current.onToggle?.(m),
      onJump: (id: number | string) => latest.current.onJump?.(id),
      onView: (id: number) => latest.current.onView?.(id),
      onOlder: () => latest.current.onOlder?.(),
      onSeen: (id: number) => latest.current.onSeen?.(id),
      onNewBelow: (id: number) => latest.current.onNewBelow?.(id),
      onResult: (id: ChatMessage['id']) => latest.current.onResult?.(id),
    }),
    [],
  );
  return (
    <MessageListView
      {...props}
      onMenu={props.onMenu && stable.onMenu}
      onReply={props.onReply && stable.onReply}
      onReact={props.onReact && stable.onReact}
      onToggle={props.onToggle && stable.onToggle}
      onJump={props.onJump && stable.onJump}
      onView={props.onView && stable.onView}
      onOlder={props.onOlder && stable.onOlder}
      onSeen={props.onSeen && stable.onSeen}
      onNewBelow={props.onNewBelow && stable.onNewBelow}
      onResult={props.onResult && stable.onResult}
      lang={lang}
    />
  );
}

const MessageListView = memo(MessageListImpl, (a, b) => {
  for (const k of Object.keys({ ...a, ...b }) as (keyof ListProps)[]) {
    if (k === 'empty') {
      if (b.messages.length === 0) return false;
      continue;
    }
    if (a[k] !== b[k]) return false;
  }
  return true;
});

const HEART = '❤️';
const screenMoving = (el: HTMLElement) => !!el.closest('.m-stage[data-swipe], .m-stage[data-swiped], .m-slide.out, .m-direct-enter, .m-voice-chat[data-swiping]');
/** A double tap on these does their own thing. */
const HEART_SKIP = 'button:not(.msg), a, input, textarea, video, .photos, .msg-files, .msg-reply, .reactions, .msg-ava, .msg-nick, .link-card, [role="button"], [role="link"]';

/** A heart that pops up where the message was tapped and floats away. */
function heartBurst(x: number, y: number) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const el = document.createElement('span');
  el.className = 'heart-burst';
  el.textContent = HEART;
  el.style.left = x + 'px';
  el.style.top = y + 'px';
  el.addEventListener('animationend', () => el.remove());
  document.body.appendChild(el);
}

function MessageListImpl({
  messages: all,
  room = '',
  direct,
  preview,
  me,
  empty,
  historyIntro,
  onMenu,
  onReply,
  onReact,
  selecting,
  selected,
  onToggle,
  onJump,
  focus,
  readUpTo = 0,
  myRead,
  newAfter = 0,
  newClosing = false,
  ready = true,
  onView,
  onSeen,
  onNewBelow,
  lang: shownLang,
  more,
  loadingOlder,
  olderError,
  onOlder,
  sent,
  messageFlights,
  onResult,
  searchQuery,
}: ListProps) {
  const ref = useRef<HTMLDivElement>(null);
  const activeFlights = useRef<{ scrollTop: number; cancel: (() => void)[] }>();
  useLayoutEffect(() => () => activeFlights.current?.cancel.forEach((cancel) => cancel()), [room]);
  const { colors: roleColors } = useContext(ServerNamesContext);
  // Rendered window of loaded history, from id floor to id ceil (null: up to the newest).
  // Every insertion into a long list made the browser restyle the whole page and scrolling stuttered on phones.
  // Ids instead of indexes, so messages loaded above or arriving below do not shift the window.
  const [win, setWin] = useState<{ room: string; floor: number; ceil: number | null } | null>(null);
  const cur = win && win.room === room ? win : null;
  /** Index of the row this room was left at, in what is loaded; -1 when there is none or it is not loaded. */
  const spotAt = useMemo(() => {
    const spot = spots.get(room);
    return spot ? all.findIndex((m) => String(m.id) === spot.id) : -1;
  }, [all, room]);
  // After a reload the saved row may be older than the first page: older pages load until it is there.
  const sought = useRef<{ room: string; pages: number }>({ room: '', pages: 0 });
  if (sought.current.room !== room) sought.current = { room, pages: 0 };
  const firstNew = newAfter !== 0 ? all.findIndex((m) => isUnreadMessage(m, me) && Number(m.id) > newAfter) : -1;
  const spotId = Number(spots.get(room)?.id) || 0;
  const unreadBeforeWindow = !cur && firstNew >= 0 && Number(all[0]?.id) > newAfter;
  const seeking =
    ready && !!more && (unreadBeforeWindow ||
      (firstNew < 0 && spotId > 0 && spotAt < 0 && Number(all[0]?.id) > spotId)) && sought.current.pages < SEEK_PAGES;
  useEffect(() => {
    if (!seeking || loadingOlder || olderError) return;
    sought.current.pages++;
    onOlder?.();
  }, [seeking, loadingOlder, olderError, all.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [firstIdx, endIdx] = useMemo(() => {
    const n = all.length;
    // Before the window is set, it already covers the saved spot (same as the effect below): the default window showed the end first and jumped.
    if (!cur && spotAt >= 0 && spotAt < n - WINDOW) {
      const a = Math.max(0, spotAt - 10);
      return [a, Math.min(n, a + WINDOW)];
    }
    if (!cur) return [Math.max(0, n - WINDOW), n];
    let a = all.findIndex((m) => Number(m.id) >= cur.floor);
    if (a < 0) a = Math.max(0, n - WINDOW);
    let b = n;
    if (cur.ceil !== null) {
      const c = cur.ceil;
      const j = all.findIndex((m) => Number(m.id) > c);
      if (j >= 0) b = j;
    }
    if (b <= a) b = Math.min(n, a + WINDOW);
    return [a, b];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, cur?.floor, cur?.ceil, spotAt]);
  const messages = useMemo(() => (firstIdx === 0 && endIdx === all.length ? all : all.slice(firstIdx, endIdx)), [all, firstIdx, endIdx]);
  const hidden = firstIdx;
  const below = all.length - endIdx;
  const winRef = useRef({ all, firstIdx, endIdx });
  winRef.current = { all, firstIdx, endIdx };
  const idAt = (list: ChatMessage[], i: number) => Number(list[i]?.id) || 0;
  const setRange = (a: number, b: number) => {
    const list = winRef.current.all;
    setWin({ room, floor: idAt(list, a), ceil: b >= list.length ? null : idAt(list, b - 1) });
  };
  // Unread messages older than the default window: start the window a little above the first of them.
  useEffect(() => {
    if (cur || !all.length || !ready || seeking) return;
    const atSpot = firstNew < 0 && spotAt >= 0 && spotAt < all.length - WINDOW;
    const from = atSpot
      ? Math.max(0, spotAt - 10)
      : firstNew >= 0 && firstNew < all.length - WINDOW
        ? Math.max(0, firstNew - 10)
        : Math.max(0, all.length - WINDOW);
    // around a saved spot only the usual window: more rows made the chat screen open slower; the rest comes on scroll
    const size = atSpot ? WINDOW : MAX_ROWS;
    setWin({ room, floor: idAt(all, from), ceil: from + size < all.length ? idAt(all, from + size - 1) : null });
  }, [all, cur, room, ready, seeking]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Room whose first screen is placed: with unread messages it opens at the "New" divider, not at the end. */
  const placed = useRef<string | null>(null);
  /** Room whose "New" line is held in the middle until the user scrolls: rows revealed or loaded above it after
   * the first placement would otherwise push it off screen. */
  const centering = useRef<string | null>(null);
  /** Puts the "New" line in the middle of what is visible; a short unread part stays at the end. */
  const centerNew = (el: HTMLElement) => {
    const line = el.querySelector<HTMLElement>(':scope > .new-line');
    if (!line) return false;
    const box = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const top = box.top + parseFloat(cs.paddingTop || '0');
    const field = el.parentElement?.querySelector<HTMLElement>(':scope > .composer .field');
    const bottom = Math.min(box.bottom, field?.getBoundingClientRect().top ?? box.bottom - parseFloat(cs.paddingBottom || '0'));
    const shift = line.getBoundingClientRect().top + line.offsetHeight / 2 - (top + bottom) / 2;
    const max = rest(el);
    el.scrollTop = Math.min(max, el.scrollTop + shift);
    stick.current = max - el.scrollTop <= 1 && winRef.current.endIdx === winRef.current.all.length;
    if (stick.current) {
      centering.current = null;
      bottomScrollTop.current = el.scrollTop;
    }
    return true;
  };
  /** The row at the top of the viewport and its offset: after the window changes it is put back in place. */
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const keepAnchor = () => {
    const el = ref.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    for (const row of el.querySelectorAll<HTMLElement>(':scope > [data-mid]')) {
      const r = row.getBoundingClientRect();
      if (r.bottom > box.top) {
        anchor.current = { id: row.dataset.mid!, top: r.top - box.top };
        return;
      }
    }
  };
  /** Room held at its saved spot while rows above settle (pin banner, previews), until the user scrolls. */
  const holding = useRef<string | null>(null);
  // read by the resize observer, which is set up once
  const roomRef = useRef(room);
  roomRef.current = room;
  // A new room starts unplaced. An empty room is never placed, so without this coming back from one left the
  // previous room marked as placed: its spot was not restored and the end was saved over it.
  const placedFor = useRef(room);
  if (placedFor.current !== room) {
    placedFor.current = room;
    placed.current = centering.current = holding.current = null;
  }
  /** Puts the saved row of this room back at its offset; false when there is none or it is not rendered. */
  const toSpot = (el: HTMLElement) => {
    const spot = spots.get(roomRef.current);
    const row = spot ? el.querySelector<HTMLElement>(`:scope > [data-mid="${CSS.escape(spot.id)}"]`) : null;
    if (!row) return false;
    el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - spot!.top;
    stick.current = el.scrollTop >= rest(el) - 1;
    return true;
  };
  /** First screen of a room: where it was left, otherwise the end. */
  const placeFirst = (el: HTMLElement) => {
    if (toSpot(el)) return true;
    stick.current = true;
    el.scrollTop = rest(el);
    return false;
  };
  // If the fresh history never comes (offline), the cached rows show anyway.
  useEffect(() => {
    const id = window.setTimeout(() => ref.current?.removeAttribute('data-wait'), 4000);
    return () => window.clearTimeout(id);
  }, [room]);
  /** Remembers where the room is left, a moment after scrolling stops. */
  const spotTimer = useRef(0);
  const saveSpot = () => {
    if (preview || !room) return;
    window.clearTimeout(spotTimer.current);
    spotTimer.current = window.setTimeout(() => {
      const el = ref.current;
      if (!el || placed.current !== room || holding.current === room) return;
      if (stick.current) return void setSpot(room, null);
      const box = el.getBoundingClientRect();
      for (const row of el.querySelectorAll<HTMLElement>(':scope > [data-mid]')) {
        const r = row.getBoundingClientRect();
        if (r.bottom > box.top) return void setSpot(room, { id: row.dataset.mid!, top: r.top - box.top });
      }
    }, 150);
  };
  useEffect(() => () => window.clearTimeout(spotTimer.current), [room]);
  const reveal = () => {
    if (ref.current && screenMoving(ref.current)) return false;
    const { firstIdx: a, endIdx: b } = winRef.current;
    if (a <= 0) return false;
    keepAnchor();
    const na = Math.max(0, a - STEP);
    setRange(na, Math.min(b, na + MAX_ROWS));
    return true;
  };
  const revealDown = () => {
    const { all: list, firstIdx: a, endIdx: b } = winRef.current;
    if (b >= list.length) return false;
    keepAnchor();
    const nb = Math.min(list.length, b + STEP);
    setRange(Math.max(a, nb - MAX_ROWS), nb);
    return true;
  };
  /** Back at the bottom: trim the top of the DOM again after a pause so scrolling does not jump. */
  const trimTimer = useRef(0);
  const trimLater = () => {
    window.clearTimeout(trimTimer.current);
    trimTimer.current = window.setTimeout(() => {
      if (ref.current && screenMoving(ref.current)) return void trimLater();
      const { all: list, firstIdx: i, endIdx: e } = winRef.current;
      if (!stick.current || e < list.length || list.length - i <= WINDOW + STEP) return;
      setRange(list.length - WINDOW, list.length);
    }, 1500);
  };
  useEffect(() => () => window.clearTimeout(trimTimer.current), []);
  const stick = useRef(true);
  // Spacer above the list: at the very start of history you can scroll a bit further and the first message stops
  // closer to the middle of the screen. Only present when the list overflows the viewport.
  const head = useRef<HTMLDivElement>(null);
  const moreRef = useRef(more);
  moreRef.current = !!more || hidden > 0;
  /** First message and list height on the previous render: loading older messages keeps the viewport in place. */
  const prevTop = useRef<{ id: number; h: number } | null>(null);
  /** Scroll speed (px per ms, negative upwards) and whether a finger is on the list: see glide(). */
  const motion = useRef({ top: 0, t: 0, v: 0, touch: false });
  const keyboardScrollTop = useRef<number | null>(null);
  const rest = (el: HTMLElement) => Math.max(0, el.scrollHeight - el.clientHeight);
  const bottomScrollTop = useRef<number | null>(null);
  const pinBottom = (el: HTMLElement) => {
    el.scrollTop = rest(el);
    bottomScrollTop.current = el.scrollTop;
  };
  // Layout offsets ignore the transforms used by message and screen animations.
  const gradient = useRef<{ bubble: HTMLElement; top: number; height: number; by: number }[]>([]);
  const groupAvatars = useRef<{ edge: number; items: GroupAvatar[] }>({ edge: Infinity, items: [] });
  const paintMessageDetails = (el: HTMLElement, measure = false) => {
    if (screenMoving(el)) return;
    const h = el.clientHeight;
    const scroll = el.scrollTop;
    if (measure) {
      gradient.current = Array.from(el.querySelectorAll<HTMLElement>(':scope > .msg.mine > .bubble'), (bubble) => ({
        bubble,
        top: bubble.parentElement!.offsetTop + bubble.offsetTop,
        height: bubble.offsetHeight,
        by: NaN,
      }));
      if (el.style.getPropertyValue('--vh') !== h + 'px') el.style.setProperty('--vh', h + 'px');
      const composer = el.parentElement?.querySelector<HTMLElement>(':scope > form.composer');
      if (composer && !direct && !preview) {
        groupAvatars.current = { edge: composer.offsetTop - el.offsetTop - 4, items: measureGroupAvatars(el) };
      } else if (groupAvatars.current.items.length) {
        placeGroupAvatars(groupAvatars.current.items, Infinity);
        groupAvatars.current = { edge: Infinity, items: [] };
      }
    }
    for (const row of gradient.current) {
      // Outside the viewport keep the nearest stop, including the tail. Only visible bubbles move along the gradient.
      const by = Math.max(-row.height, Math.min(h, Math.round(row.top - scroll)));
      if (by === row.by) continue;
      const style = row.bubble.style;
      if (measure && style.getPropertyValue('--bh') !== String(row.height)) style.setProperty('--bh', String(row.height));
      if (!measure || style.getPropertyValue('--by') !== String(by)) style.setProperty('--by', String(by));
      row.by = by;
    }
    placeGroupAvatars(groupAvatars.current.items, scroll + groupAvatars.current.edge);
  };
  const sizeHead = (el: HTMLElement) => {
    if (preview) return;
    const t = head.current;
    if (!t) return;
    const cur = t.offsetHeight;
    const overflow = el.scrollHeight - cur > el.clientHeight + 1;
    let h = 0;
    if (overflow && !moreRef.current) {
      h = Math.round(el.clientHeight * 0.4);
      if (el.matches('.direct-call-half + .chat .chat-scroll')) {
        const { top, bottom } = visibleFeedBounds(el);
        const first = el.querySelector<HTMLElement>(':scope > [data-mid]');
        // A date divider can sit between the spacer and the first message.
        const beforeFirst = first ? Math.max(0, first.offsetTop - t.offsetTop - cur) : 0;
        h = Math.max(0, Math.round((bottom - top) / 2 - beforeFirst));
      }
    }
    if (h === cur) return;
    t.style.height = h + 'px';
    if (!stick.current) el.scrollTop += h - cur;
  };
  const press = useRef<{ t: number; x: number; y: number; hold: number; row: HTMLElement } | null>(null);
  const swipe = useRef<{ id: number; x: number; y: number; row: HTMLElement; m: ChatMessage; on: boolean; dx: number; ticked: boolean } | null>(null);
  /** Finger down and the last tap, for the double tap that puts a heart on a message. */
  const tap = useRef<{ down: { t: number; x: number; y: number } | null; last: { id: string; t: number; x: number; y: number } | null }>({ down: null, last: null });
  // Safari hands the gesture to scrolling based on the first finger moves (and sends pointercancel), so the reply swipe
  // failed on slightly diagonal moves. While the finger moves more left than vertical, scrolling does not start.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let t0: { x: number; y: number; decided: boolean } | null = null;
    const start = (e: TouchEvent) => {
      const t = e.touches[0];
      t0 = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY, decided: false } : null;
    };
    const move = (e: TouchEvent) => {
      const sw = swipe.current;
      if (!sw || !t0 || e.touches.length !== 1) return;
      if (sw.on) return void (e.cancelable && e.preventDefault());
      if (t0.decided) return;
      const t = e.touches[0];
      const dx = t.clientX - t0.x;
      const dy = t.clientY - t0.y;
      if (Math.hypot(dx, dy) < 5) return;
      t0.decided = true;
      if (dx < 0 && Math.abs(dx) > Math.abs(dy) * 0.9 && e.cancelable) e.preventDefault();
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
    };
  }, []);
  const [viewer, setViewer] = useState<{ photos: Attachment[]; i: number } | null>(null);
  const [away, setAway] = useState(false);
  const [fresh, setUnread] = useState(0);
  // With a read mark, the button counts every unread message below, also the ones there when the chat was opened.
  const unreadBelow = useMemo(() => (myRead === undefined ? 0 : unreadCount(all, myRead, me)), [all, myRead, me]);
  // Shown until the last unread message has crossed the top of the input, also close to the end.
  const unread = preview && !away ? 0 : myRead === undefined ? fresh : unreadBelow;
  const [dock, setDock] = useState<HTMLElement | null>(null);
  const lastSeen = useRef<number>(0);
  useEffect(() => setDock(ref.current?.parentElement ?? null), []);
  const toBottom = async () => {
    const el = ref.current;
    if (!el) return;
    // A jump still holding its message in place must let go, or it pulls the list back up.
    stopEase(el);
    centering.current = holding.current = null;
    const momentum = matchMedia('(pointer: coarse)').matches ? stopNativeMomentum(el) : undefined;
    if (momentum) {
      await momentum;
      if (ref.current !== el || roomRef.current !== room) return;
    }
    // A window change during the jump must not replay the preceding flick.
    motion.current.top = el.scrollTop;
    motion.current.t = motion.current.v = 0;
    if (toFirstUnread(el)) return;
    stick.current = true;
    setUnread(0);
    // More messages below the window: jump straight to the newest instead of scrolling through history.
    const { all: list, endIdx: e } = winRef.current;
    if (e < list.length) {
      anchor.current = null;
      setRange(Math.max(0, list.length - WINDOW), list.length);
      return;
    }
    // The end is read every frame: rows below that grow during the scroll (previews, pictures) must not leave it short.
    scrollEase(el, () => rest(el));
  };

  /** With unread messages below, the button puts the "New" line (or the first unread message) in the middle of the
   * feed; only once that is passed it goes to the end. */
  const toFirstUnread = (el: HTMLElement) => {
    if (myRead === undefined || !unreadBelow) return false;
    const { all: list, firstIdx: a, endIdx: b } = winRef.current;
    const other = (m: ChatMessage) => isUnreadMessage(m, me);
    // Where the "New" line is (the first message after it), else the first unread message.
    let i = newAfter !== 0 ? list.findIndex((m) => Number(m.id) > newAfter && isUnreadMessage(m, me)) : -1;
    if (i < 0) i = list.findIndex((m) => Number(m.id) > myRead && other(m));
    if (i < 0) return false;
    const id = String(list[i].id);
    // The line goes to the middle of what is visible between the header and the input.
    const box = el.getBoundingClientRect();
    const field = el.parentElement?.querySelector<HTMLElement>(':scope > .composer .field');
    const vTop = box.top + parseFloat(getComputedStyle(el).paddingTop || '0');
    const vBottom = field ? field.getBoundingClientRect().top : box.bottom;
    const middle = (vTop + vBottom) / 2 - box.top;
    // Above the rendered part: it is passed, the button goes to the end.
    if (i < a) return false;
    if (i >= b) {
      // Below it: the window moves there and the anchor puts it in place once rendered.
      stick.current = false;
      anchor.current = { id, top: middle };
      setRange(Math.max(0, i - 10), Math.min(list.length, Math.max(0, i - 10) + WINDOW));
      return true;
    }
    const row = el.querySelector<HTMLElement>(`:scope > [data-mid="${CSS.escape(id)}"]`);
    if (!row) return false;
    const prev = row.previousElementSibling;
    const mark = prev?.classList.contains('new-line') ? (prev as HTMLElement) : row;
    const r = mark.getBoundingClientRect();
    const target = Math.min(rest(el), el.scrollTop + r.top + r.height / 2 - box.top - middle);
    // Already in the middle or above it: this tap goes to the end.
    if (target <= el.scrollTop + 4) return false;
    stick.current = false;
    scrollEase(el, target);
    return true;
  };

  // The reading line normally sits right under the pinned banner but moves to the list edges near the ends,
  // so the first pin is chosen at the very top and the last one at the very bottom.
  const onViewRef = useRef(onView);
  onViewRef.current = onView;
  const onSeenRef = useRef(onSeen);
  onSeenRef.current = onSeen;
  /**
   * Date under the header (or the pinned banner), like a sticky section header: it shows the day at the top of the
   * feed. A real divider coming up pushes it out and stays in its place; scrolling back, the divider leaves its place
   * and the previous day slides back in above it. Dividers at or above the spot are hidden: the floating one is them.
   */
  const [dayFloat, setDayFloat] = useState<{ label: string; top: number; shift: number } | null>(null);
  // The floating date shows while the list moves and steps away once it has been still for a moment.
  const [dayIdle, setDayIdle] = useState(false);
  const dayTimer = useRef(0);
  const dayAwake = () => {
    setDayIdle(false);
    window.clearTimeout(dayTimer.current);
    dayTimer.current = window.setTimeout(() => setDayIdle(true), 1400);
  };
  useEffect(() => () => window.clearTimeout(dayTimer.current), []);
  useEffect(() => {
    if (dayFloat) dayAwake();
  }, [!!dayFloat]); // eslint-disable-line react-hooks/exhaustive-deps
  const floatDay = (el: HTMLElement, box: DOMRect, top: number) => {
    const spot = top + 6;
    const GAP = 32;
    let label = '';
    let shift = 0;
    let next: DOMRect | null = null;
    for (const pill of el.querySelectorAll<HTMLElement>(':scope > .day-pill')) {
      const r = pill.getBoundingClientRect();
      const stuck = r.top <= spot;
      pill.classList.toggle('stuck', stuck && el.scrollTop > 8);
      if (stuck) label = pill.textContent || '';
      else if (!next) next = r;
    }
    const firstRow = el.querySelector<HTMLElement>(':scope > [data-mid]');
    if (!label && firstRow && firstRow.getBoundingClientRect().top < spot) {
      // no divider above the spot in the rendered window, but the feed goes on above it: the day of the message there.
      // A short feed sitting at the bottom leaves the spot empty and gets no floating date.
      for (const row of el.querySelectorAll<HTMLElement>(':scope > [data-mid]')) {
        if (row.getBoundingClientRect().bottom <= spot) continue;
        const m = winRef.current.all.find((x) => String(x.id) === row.dataset.mid);
        label = m ? dayLabel(m.ts ? new Date(m.ts) : new Date()) : '';
        break;
      }
    }
    if (next) shift = Math.min(0, next.top - spot - GAP);
    const nextFloat = label && el.scrollTop > 8 && shift > -GAP ? { label, top: spot - box.top + el.offsetTop, shift: Math.round(shift) } : null;
    setDayFloat((cur) => (cur?.label === nextFloat?.label && cur?.top === nextFloat?.top && cur?.shift === nextFloat?.shift ? cur : nextFloat));
  };
  const raf = useRef(0);
  const report = () => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      const el = ref.current;
      if (!el || screenMoving(el)) return;
      const { box, top, bottom, fieldTop } = visibleFeedBounds(el);
      floatDay(el, box, top);
      // not before the first screen is placed: it may flash at the end and would mark everything read
      if (onSeenRef.current && placed.current === room && box.height > 0) {
        // Read visible rows up to the composer edge, allowing fractional layout and scroll rounding.
        const cut = Math.min(fieldTop ?? bottom, box.bottom);
        const rows = el.querySelectorAll<HTMLElement>(':scope > [data-mid]');
        for (let i = rows.length - 1; i >= 0; i--) {
          const r = rows[i].getBoundingClientRect();
          const id = Number(rows[i].dataset.mid);
          if (!Number.isFinite(id) || r.top >= cut || r.bottom <= top) continue;
          if (r.bottom > cut + READ_EDGE_TOLERANCE && (r.top > top + READ_EDGE_TOLERANCE || r.height <= cut - top)) continue;
          onSeenRef.current(id);
          break;
        }
      }
      if (!onViewRef.current) return;
      const max = rest(el);
      const h = Math.max(bottom - top, 1);
      let limit = top;
      if (max <= 1) limit = bottom;
      else {
        const toEnd = max - el.scrollTop;
        const toStart = el.scrollTop;
        if (toEnd < h) limit = top + (bottom - top) * Math.pow(1 - toEnd / h, 3);
        else if (toStart < h) limit = top - (top - box.top) * Math.pow(1 - toStart / h, 3);
      }
      const pinned = el.querySelectorAll<HTMLElement>('[data-pin]');
      let visible = 0;
      let above = 0;
      for (const row of pinned) {
        const r = row.getBoundingClientRect();
        if (r.bottom <= limit) above = Number(row.dataset.mid) || 0;
        else {
          if (r.top < bottom) visible = Number(row.dataset.mid) || 0;
          break;
        }
      }
      const first = Number(el.querySelector<HTMLElement>(':scope > [data-mid]')?.dataset.mid) || 0;
      onViewRef.current(visible || above || -first);
    });
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  // the floating day label holds text: read it again in the new language
  useEffect(() => report(), [shownLang]); // eslint-disable-line react-hooks/exhaustive-deps
  // The badge counts what came in below in this room only.
  const lastSent = useRef(sent);
  useLayoutEffect(() => {
    setUnread(0);
    lastSeen.current = 0;
  }, [room]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (sent && sent !== lastSent.current) {
      lastSent.current = sent;
      if (el) stopEase(el);
      motion.current.v = 0;
      anchor.current = centering.current = holding.current = null;
      dropSpot(room);
      stick.current = true;
      setAway(false);
      if (endIdx < all.length) setRange(Math.max(0, all.length - WINDOW), all.length);
    }
    // A deleted message collapses from its real height (see @keyframes msg-out).
    el?.querySelectorAll<HTMLElement>('.msg-out:not([style*="--h"])').forEach((n) => n.style.setProperty('--h', `${n.offsetHeight}px`));
    const last = all.length ? Number(all[all.length - 1].id) || 0 : 0;
    if (!stick.current && lastSeen.current && last > lastSeen.current) {
      const fresh = all.filter((m) => Number(m.id) > lastSeen.current && isUnreadMessage(m, me)).length;
      if (fresh) setUnread((n) => n + fresh);
      if (fresh && myRead !== undefined) onNewBelow?.(myRead);
    }
    const prevLast = lastSeen.current;
    const wasStuck = stick.current;
    lastSeen.current = Math.max(lastSeen.current, last);
    const first = messages.length ? Number(messages[0].id) || 0 : 0;
    const was = prevTop.current;
    if (el) sizeHead(el);
    const an = anchor.current;
    anchor.current = null;
    const row = an && el && !stick.current ? el.querySelector<HTMLElement>(`:scope > [data-mid="${CSS.escape(an.id)}"]`) : null;
    // Until the room is placed, and while it is held at its restored spot or at the "New" line, the user has not
    // scrolled: the jumps that put it there read as a fast move up, and a glide on them fought the hold (the chat shook
    // after a reload).
    const fling = (el: HTMLElement) => {
      if (placed.current !== room || holding.current === room || centering.current === room) motion.current.v = 0;
      else glide(el, motion.current);
    };
    if (el && row) {
      el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - an!.top;
      fling(el);
    } else if (el && was && first && first < was.id && !stick.current && placed.current === room) {
      el.scrollTop += el.scrollHeight - was.h;
      fling(el);
    }
    if (el && placed.current !== room && messages.length) {
      // Cached rows, before the fresh ones arrive, sit at the same spot too: left at the top, the start of the chat flashed.
      const centered = !!cur && firstNew >= 0 && centerNew(el);
      const at = !centered && placeFirst(el);
      // shown once it stands where it was left, or for good once placed
      if (at || cur) el.removeAttribute('data-wait');
      if (cur) {
        placed.current = room;
        holding.current = at ? room : null;
        centering.current = centered && !stick.current ? room : null;
      }
    } else if (el && centering.current === room) centerNew(el);
    else if (el && holding.current === room) toSpot(el);
    if (el && stick.current) pinBottom(el);
    if (el) paintMessageDetails(el, true);
    const flyingRows = new Set<HTMLElement>();
    if (el && last > prevLast) {
      activeFlights.current?.cancel.forEach((cancel) => cancel());
      activeFlights.current = undefined;
      if (messageFlights?.size && !screenMoving(el)) {
        const cancel: (() => void)[] = [];
        for (const message of messages) {
          if (!message.clientSendId) continue;
          const source = messageFlights.get(message.clientSendId);
          if (!source) continue;
          messageFlights.delete(message.clientSendId);
          if (performance.now() - source.at > MESSAGE_FLIGHT_MAX_AGE) continue;
          const row = el.querySelector<HTMLElement>(`:scope > [data-mid="${CSS.escape(String(message.id))}"]`);
          const text = row?.querySelector<HTMLElement>(':scope > .bubble > .text');
          if (!row || !text) continue;
          const stop = flyMessageBubble(source, text);
          if (stop) {
            flyingRows.add(row);
            cancel.push(stop);
          }
        }
        if (cancel.length) activeFlights.current = { scrollTop: el.scrollTop, cancel };
      }
    }
    if (el && wasStuck && was && prevLast && last > prevLast && placed.current === room && riseNew(el, el.scrollHeight - was.h, prevLast, flyingRows)) {
      // rows measured mid-flight sit below the edge: check what is read once they land
      window.setTimeout(report, 450);
    }
    if (el) prevTop.current = { id: first, h: el.scrollHeight };
    report();
    // Also once the row window is ready: a list mounted with messages already loaded (a chat reopened on the phone)
    // gets it a render later, and without this its first screen was never placed and nothing was marked read.
  }, [messages, !!cur, sent, room, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  // Keep a server page ahead of the rendered window, even before the first scroll.
  useEffect(() => {
    if (!preview && ready && more && hidden <= STEP * 2 && !loadingOlder && !olderError) onOlder?.();
  }, [preview, ready, more, hidden, loadingOlder, olderError, onOlder]);

  useEffect(() => {
    const el = ref.current;
    const marker = head.current;
    if (!el || !marker || !ready || !hidden) return;
    // Recheck the marker after each prepend, including when a restored viewport is already at the top.
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) reveal();
    }, { root: el, rootMargin: '100% 0px 0px' });
    observer.observe(marker);
    return () => observer.disconnect();
  }, [room, hidden, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  // Keep the bottom of the message list aligned with the composer before the next paint.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let settle = 0;
    let frame = 0;
    const full = () => {
      if (screenMoving(el)) return;
      sizeHead(el);
      if (holding.current === roomRef.current) toSpot(el);
      else if (centering.current === roomRef.current) centerNew(el);
      if (stick.current) pinBottom(el);
      report();
      paintMessageDetails(el, true);
      if (prevTop.current) prevTop.current.h = el.scrollHeight;
    };
    const pin = () => {
      if (screenMoving(el)) return;
      // While the call widget animates, the padding changes every frame: only keep the bottom pinned (cheap)
      // and do the full re-measure once the padding settles.
      if (el.closest('.call-anim')) {
        if (stick.current) pinBottom(el);
        window.clearTimeout(settle);
        settle = window.setTimeout(full, 120);
        return;
      }
      full();
    };
    // History insertion and row resize can report the same layout in one frame.
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        pin();
      });
    };
    const composerHeight = () => {
      full();
    };
    const keyboardResize = (event: Event) => {
      if (placed.current !== roomRef.current || screenMoving(el)) return;
      const gap = (event as CustomEvent<number>).detail;
      stopEase(el);
      centering.current = holding.current = null;
      const end = rest(el);
      const top = Math.max(0, end - gap);
      stick.current = end - top <= 1 && winRef.current.endIdx === winRef.current.all.length;
      if (Math.abs(el.scrollTop - top) > 0.5) {
        el.scrollTop = top;
        keyboardScrollTop.current = el.scrollTop;
      }
      if (stick.current) bottomScrollTop.current = el.scrollTop;
      motion.current.top = el.scrollTop;
      motion.current.t = motion.current.v = 0;
    };
    const chat = el.parentElement;
    chat?.addEventListener('oreol:composer-height', composerHeight);
    el.addEventListener(CHAT_VIEWPORT_RESIZE, keyboardResize);
    const ro = new ResizeObserver(() => {
      if (screenMoving(el)) return;
      if (holding.current === roomRef.current) toSpot(el);
      else if (stick.current) pinBottom(el);
      if (el.matches('.direct-call-half[data-resizing] + .chat .chat-scroll')) {
        window.clearTimeout(settle);
        settle = window.setTimeout(full, 120);
        return;
      }
      schedule();
    });
    ro.observe(el);
    let composer: Element | null = null;
    const observeComposer = () => {
      const next = el.parentElement?.querySelector(':scope > .composer') ?? null;
      if (next === composer) return;
      if (composer) ro.unobserve(composer);
      composer = next;
      if (composer) ro.observe(composer);
    };
    observeComposer();
    Array.from(el.children).forEach((c) => ro.observe(c));
    const mo = new MutationObserver((list) => {
      list.forEach((m) => {
        m.removedNodes.forEach((n) => n instanceof Element && ro.unobserve(n));
        m.addedNodes.forEach((n) => n instanceof Element && ro.observe(n));
      });
      schedule();
    });
    mo.observe(el, { childList: true });
    const composerObserver = new MutationObserver(observeComposer);
    if (el.parentElement) composerObserver.observe(el.parentElement, { childList: true });
    const surface = el.closest('.m-slide, .main, .side-chat');
    const surfaceAnimationEnd = (event: Event) => { if (event.target === surface) schedule(); };
    surface?.addEventListener('animationend', surfaceAnimationEnd);
    const stage = el.closest('.m-stage');
    const motionObserver = new MutationObserver(() => {
      if (screenMoving(el)) {
        stopEase(el);
        return;
      }
      schedule();
    });
    if (stage) motionObserver.observe(stage, { attributes: true, attributeFilter: ['data-swipe', 'data-swiped'] });
    if (stage && surface) motionObserver.observe(surface, { attributes: true, attributeFilter: ['class', 'data-swiping'] });
    document.addEventListener('visibilitychange', schedule);
    return () => {
      window.clearTimeout(settle);
      cancelAnimationFrame(frame);
      ro.disconnect();
      mo.disconnect();
      composerObserver.disconnect();
      motionObserver.disconnect();
      chat?.removeEventListener('oreol:composer-height', composerHeight);
      el.removeEventListener(CHAT_VIEWPORT_RESIZE, keyboardResize);
      surface?.removeEventListener('animationend', surfaceAnimationEnd);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, []);

  const flashed = useRef<number | null>(null);
  /** The jump being carried out: once taken it runs to the end however long the window takes to reach its message. */
  const jumping = useRef<number | null>(null);
  useLayoutEffect(() => {
    // The effect reruns while the window moves (also when "Down" is pressed right after): a jump that is done must not
    // move the window back to its message or scroll to it again, or "Down" stopped halfway or the list came back.
    if (!focus || flashed.current === focus.n) return;
    // Only a fresh request is taken (a list mounted later must not replay an old one), but one already taken is not
    // dropped by the clock: a slow render of a long window let it expire halfway and the list stayed where it was.
    if (jumping.current !== focus.n) {
      if (Date.now() - focus.n > 1500) return;
      jumping.current = focus.n;
    }
    // A jump is the user moving: the restored spot (after a reload) and the centering on new messages let go of the
    // list, or they pulled it back while it flew to the message (the pin bar is outside the list, so no wheel or touch
    // on it released them).
    holding.current = centering.current = null;
    // The message is loaded but outside the window: widen the window to it, the jump happens on the next render.
    const at = all.findIndex((m) => String(m.id) === String(focus.id));
    if (at >= 0 && (at < firstIdx || at >= endIdx)) {
      const a = Math.max(0, at - 20);
      setRange(a, Math.min(all.length, a + WINDOW + 20));
      return;
    }
    const row = ref.current?.querySelector<HTMLElement>(`[data-mid="${CSS.escape(String(focus.id))}"]`);
    if (!row) return;
    flashed.current = focus.n;
    stick.current = false;
    const highlight = row.querySelector<HTMLElement>(':scope > .bubble > .bubble-jump-ring, :scope > .sys-note');
    if (highlight) {
      row.classList.remove('flash');
      void highlight.offsetWidth;
      row.classList.add('flash');
      const off = (e: AnimationEvent) => {
        if (e.target !== highlight || !['hl-fade', 'sys-flash'].includes(e.animationName)) return;
        row.classList.remove('flash');
        highlight.removeEventListener('animationend', off);
      };
      highlight.addEventListener('animationend', off);
    }
    // Only the list scrolls: scrollIntoView also moved the phone stage sideways and broke the swipes.
    const el = ref.current!;
    const belowCall = el.parentElement?.previousElementSibling?.classList.contains('direct-call-half');
    const sel = `:scope > [data-mid="${CSS.escape(String(focus.id))}"]`;
    // Measured every frame: link previews and pictures above the message load during the scroll and push it down.
    scrollEase(el, () => {
      const cur = row.isConnected ? row : el.querySelector<HTMLElement>(sel);
      if (!cur) return el.scrollTop;
      const box = el.getBoundingClientRect();
      const r = cur.getBoundingClientRect();
      let middle = box.top + box.height / 2;
      if (belowCall) {
        // The list extends under the call; its padding starts the unobstructed message area.
        const { paddingTop, paddingBottom } = getComputedStyle(el);
        const bottom = box.bottom - parseFloat(paddingBottom);
        const top = Math.min(bottom, box.top + parseFloat(paddingTop));
        middle = (top + bottom) / 2;
      }
      return el.scrollTop + r.top + r.height / 2 - middle;
    });
  }, [focus, firstIdx, endIdx]); // eslint-disable-line react-hooks/exhaustive-deps

  const cancelPress = () => {
    const p = press.current;
    if (p) {
      window.clearTimeout(p.t);
      window.clearTimeout(p.hold);
      delete p.row.dataset.pressing;
    }
    press.current = null;
  };
  useEdgeSpring(ref, cancelPress);
  const SWIPE_REPLY = 56;
  const endSwipe = () => {
    const sw = swipe.current;
    swipe.current = null;
    if (!sw || !sw.on) return;
    const row = sw.row;
    row.style.transition = 'transform .26s cubic-bezier(.2, .8, .2, 1)';
    row.style.transform = '';
    row.style.removeProperty('--swp');
    window.setTimeout(() => {
      row.style.transition = '';
      delete row.dataset.swiping;
    }, 260);
    if (-sw.dx >= SWIPE_REPLY) onReply?.(sw.m);
  };

  const myTag = handleOf(me);
  // Thumbnail for reply quotes when the server did not send one (old replies).
  const firstPhoto = new Map<string, string>();
  all.forEach((x) => {
    const u = firstPhotoUrl(x.attachments);
    if (u) firstPhoto.set(String(x.id), u);
  });
  const items: ReactNode[] = [];
  let lastDay = '';
  let newPlaced = false;
  const canHeart = (m: ChatMessage) => !!onReact && !selecting && !m.sys && !m.leaving;
  const heart = (m: ChatMessage, x: number, y: number) => {
    const adds = !m.reactions?.some((r) => r.e === HEART && r.users.includes(me));
    onReact?.(m, HEART);
    haptic();
    if (adds) heartBurst(x, y);
  };
  const pressProps = (m: ChatMessage) => ({
    onMouseDown: (e: React.MouseEvent) => {
      // A double click is the heart, not a word selection.
      if (e.detail > 1 && canHeart(m) && !(e.target as Element).closest(HEART_SKIP)) e.preventDefault();
    },
    onDoubleClick: (e: React.MouseEvent) => {
      if (!canHeart(m) || (e.target as Element).closest(HEART_SKIP)) return;
      // Touch has its own double tap below; some phones also send dblclick for it.
      if (matchMedia('(hover: none)').matches) return;
      heart(m, e.clientX, e.clientY);
    },
    onContextMenu: (e: React.MouseEvent) => {
      if (!onMenu) return;
      e.preventDefault();
      // On touch screens our own long press opens the menu (with the lifted message), the system one is not needed.
      if (matchMedia('(hover: none)').matches) return;
      cancelPress();
      if (!selecting) onMenu(m, e.clientX, e.clientY, e.currentTarget as HTMLElement, false);
    },
    onPointerDown: (e: React.PointerEvent) => {
      if (selecting) return;
      const mouse = e.pointerType === 'mouse';
      if (mouse && e.button !== 0) return;
      const row = e.currentTarget as HTMLElement;
      const x = e.clientX;
      const y = e.clientY;
      if (!mouse) tap.current.down = { t: e.timeStamp, x, y };
      if (onReply && !m.sys && !m.leaving && !mouse) swipe.current = { id: e.pointerId, x, y, row, m, on: false, dx: 0, ticked: false };
      if (mouse || !onMenu) return;
      press.current = {
        x,
        y,
        row,
        hold: window.setTimeout(() => (row.dataset.pressing = ''), 140),
        t: window.setTimeout(() => {
          press.current = null;
          delete row.dataset.pressing;
          swipe.current = null;
          haptic();
          onMenu(m, x, y, row, true);
        }, LONG_PRESS_MS),
      };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const p = press.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) cancelPress();
      const sw = swipe.current;
      if (!sw || e.pointerId !== sw.id) return;
      const dx = e.clientX - sw.x;
      const dy = e.clientY - sw.y;
      if (!sw.on) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx) * 1.2) return void (swipe.current = null);
        if (dx > -10 || Math.abs(dx) <= Math.abs(dy) * 0.9) return;
        sw.on = true;
        sw.x = e.clientX;
        sw.row.dataset.swiping = '';
        window.getSelection()?.removeAllRanges();
        try {
          sw.row.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
      }
      const raw = Math.min(0, e.clientX - sw.x);
      const d = raw < -SWIPE_REPLY ? -SWIPE_REPLY - 20 * (1 - Math.exp((raw + SWIPE_REPLY) / 40)) : raw;
      sw.dx = raw;
      sw.row.style.transform = `translateX(${d}px)`;
      sw.row.style.setProperty('--swp', String(Math.min(1, -raw / SWIPE_REPLY)));
      if (!sw.ticked && -raw >= SWIPE_REPLY) {
        sw.ticked = true;
        haptic();
      } else if (sw.ticked && -raw < SWIPE_REPLY) sw.ticked = false;
    },
    onPointerUp: (e: React.PointerEvent) => {
      const swiped = !!swipe.current?.on;
      cancelPress();
      endSwipe();
      const tp = tap.current;
      const down = tp.down;
      tp.down = null;
      if (e.pointerType === 'mouse' || !down || swiped || !canHeart(m)) return;
      // Only a short tap in place counts: a long press opens the menu, a move scrolls.
      if (e.timeStamp - down.t > 300 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) return void (tp.last = null);
      if ((e.target as Element).closest(HEART_SKIP)) return void (tp.last = null);
      const id = String(m.id);
      const last = tp.last;
      if (last && last.id === id && e.timeStamp - last.t < 320 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30) {
        tp.last = null;
        heart(m, e.clientX, e.clientY);
      } else tp.last = { id, t: e.timeStamp, x: e.clientX, y: e.clientY };
    },
    onPointerCancel: () => (cancelPress(), endSwipe(), (tap.current.down = null)),
  });
  const renderReactions = (m: ChatMessage) => m.reactions?.length ? (
    <div className="reactions">
      {m.reactions.map((r) => (
        <button
          key={r.e}
          type="button"
          className={'reaction' + (r.users.includes(me) ? ' on' : '')}
          title={r.users.join(', ')}
          aria-label={`${r.e} ${r.users.length}, ${r.users.join(', ')}`}
          aria-pressed={r.users.includes(me)}
          disabled={!onReact}
          onPointerDown={(e) => !selecting && e.stopPropagation()}
          onClick={(e) => {
            if (selecting) return;
            e.stopPropagation();
            onReact?.(m, r.e);
          }}
        >
          <span className="re-e">{r.e}</span>
          {r.users.length <= 3 ? (
            <span className="re-avatars">
              {r.users.map((name) => <Avatar key={name} name={name} size={20} />)}
            </span>
          ) : <span className="re-n">{r.users.length}</span>}
        </button>
      ))}
    </div>
  ) : null;
  // Messages one person sends in a row form a group: the name only on the first, avatar and tail only on the
  // last. A new day, the "new" line or a long pause starts a new group.
  const groupBreak =
    newAfter !== 0 ? messages.findIndex((m) => isUnreadMessage(m, me) && Number(m.id) > newAfter) : -1;
  const joins = (i: number, acrossDivider = false) => {
    const a = messages[i - 1];
    const b = messages[i];
    if (!a || !b || a.sys || b.sys || a.user !== b.user || (!acrossDivider && i === groupBreak)) return false;
    const ta = a.ts ? new Date(a.ts) : null;
    const tb = b.ts ? new Date(b.ts) : null;
    if (!ta || !tb || ta.toDateString() !== tb.toDateString()) return false;
    return tb.getTime() - ta.getTime() < GROUP_GAP_MS;
  };
  messages.forEach((m, i) => {
    const d = m.ts ? new Date(m.ts) : new Date();
    const day = d.toDateString();
    if (day !== lastDay) {
      lastDay = day;
      items.push(
        <div className="date-pill day-pill" key={'d' + day}>
          {dayLabel(d)}
        </div>,
      );
    }
    if (newAfter !== 0 && !newPlaced && isUnreadMessage(m, me) && Number(m.id) > newAfter) {
      newPlaced = true;
      items.push(
        <div className={'new-line' + (newClosing ? ' closing' + (joins(i, true) ? ' joining' : '') : '')} key="new-line" role="separator" aria-label={t('Новые сообщения')}>
          <span>{t('Новое')}</span>
        </div>,
      );
    }
    const reply = m.reply;
    const media = (m.attachments ?? []).filter((a) => !a.file);
    const docs = (m.attachments ?? []).filter((a) => a.file);
    const replyPhoto = reply && !reply.deleted ? reply.photo || firstPhoto.get(String(reply.id)) : undefined;
    if (isCallMessage(m)) {
      items.push(<CallHistoryMessage key={m.id} message={m} me={me} date={d}
        press={m.leaving ? undefined : pressProps(m)} />);
      return;
    }
    if (isMembershipMessage(m)) {
      items.push(<ServerMembershipMessage key={m.id} message={m}
        press={m.leaving ? undefined : pressProps(m)} reactions={renderReactions(m)} />);
      return;
    }
    if (m.sys === 'server-welcome' && m.serverAuthor) {
      items.push(<WelcomeMessage key={m.id} message={m} time={timeFmt.format(d)} myTag={myTag} />);
      return;
    }
    if (m.sys === 'pin' || m.sys === 'unpin') {
      const gone = !reply || reply.deleted;
      const sel = !!selected?.has(String(m.id));
      items.push(
        <button
          type="button"
          className={'sys-row' + (gone ? ' gone' : '') + (selecting ? ' selecting' : '') + (m.leaving ? ' msg-out' : '') + (sel ? ' selected' : '')}
          key={m.id}
          data-mid={m.id}
          aria-disabled={selecting || gone || undefined}
          onClick={() => {
            if (!selecting && !gone) onJump?.(reply.id);
          }}
          {...pressProps(m)}
        >
          <span className="date-pill sys-note sn-one">
            <Icon name={m.sys === 'pin' ? 'pin-fill' : 'pin-off'} size={16} />
            <span
              className="sn-nick"
              role="link"
              {...userMenuProps(m.user, direct)}
              onClick={(e) => {
                if (selecting) return;
                e.stopPropagation();
                openProfile(m.user, { inChat: true, direct });
              }}
            >
              <Nick name={m.user} />
            </span>
            <span className="sn-text">
              {m.sys === 'pin' ? t('закрепил(а)') : t('открепил(а)')} {gone ? t('сообщение') : <>«{reply.content}»</>}
            </span>
          </span>
        </button>,
      );
      return;
    }
    const mine = m.user === me;
    const continues = joins(i + 1);
    const replyRoleColor = !mine && !reply?.deleted && reply?.user ? roleColors.get(reply.user) : undefined;
    const link = m.content ? firstLink(m.content) : null;
    const isSel = !!selected?.has(String(m.id));
    const read = mine && Number(m.id) <= readUpTo;
    const edited = m.edited ? (
      <span className="msg-edited" title={t('Изменено')}>
        {t('изм. ')}
      </span>
    ) : null;
    const pinMark = m.pinned ? <Icon name="pin-fill" size={15} className="msg-pin" /> : null;
    const replyCount = m.replies ? (
      <span className="msg-replies" title={t('Ответов: {0}', { 0: m.replies })}>
        <Icon name="reply-fill" size={16} />
        {m.replies}
      </span>
    ) : null;
    items.push(
      <div
        className={'msg' + (joins(i) ? ' g-cont' : '') + (continues ? ' g-more' : '') + (m.leaving ? ' msg-out' : '') + (mine ? ' mine' : '') + (selecting ? ' selecting' : '') + (isSel ? ' selected' : '') + (!direct && !mine && mentionsMe(m.content, myTag) ? ' mention-me' : '')}
        key={m.id}
        data-mid={m.id}
        data-pin={m.pinned ? '' : undefined}
        data-search-result={onResult ? '' : undefined}
        tabIndex={onResult ? 0 : undefined}
        onKeyDown={onResult ? (e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onResult(m.id); }
        } : undefined}
        {...pressProps(m)}
        onClick={(e) => {
          if (selecting) onToggle?.(m);
          else if (!(e.target as Element).closest('a, button, video')) onResult?.(m.id);
        }}
      >
        {selecting && <span className={'msg-check' + (isSel ? ' on' : '')}>{isSel && <Icon name="check" size={14} />}</span>}
        {onReply && (
          <span className="msg-swipe-ico" aria-hidden="true">
            <Icon name="reply" size={20} />
          </span>
        )}
        {!mine && !direct && (continues ? <span className="msg-ava-space" aria-hidden="true" /> : (
          <span className="msg-ava" data-group-avatar {...userMenuProps(m.user, direct)} onClick={(e) => (e.stopPropagation(), !selecting && openProfile(m.user, { inChat: true, direct }))}>
            <Avatar name={m.user} size={34} />
          </span>
        ))}
        <div
          className={'bubble' + (media.length ? ' has-photos' : '')}
          style={media.length ? { width: photosWidth(media) + 10 } : undefined}
        >
          <span className="bubble-jump-ring" aria-hidden="true" />
          <div className="meta">
            {!mine && !direct && (
              <span className="msg-nick" role="button" tabIndex={0} {...userMenuProps(m.user, direct)} onClick={(e) => (e.stopPropagation(), !selecting && openProfile(m.user, { inChat: true, direct }))}>
                <Nick name={m.user} />
              </span>
            )}
            {/* Own: replies, edited, pin, time, ticks. Others: time, pin, edited, replies (mirrored around the time). */}
            {mine && replyCount}
            {mine && edited}
            {mine && pinMark}
            <time>{timeFmt.format(d)}</time>
            {!mine && pinMark}
            {!mine && edited}
            {!mine && replyCount}
            {mine && (
              <span className={'msg-ticks' + (read ? ' read' : '')} title={read ? t('Прочитано') : t('Отправлено')}>
                <Icon name={read ? 'check-double' : 'check'} size={15} />
              </span>
            )}
          </div>
          {m.fwd && (
            <div className="msg-fwd">
              <div className="fwd-title">
                <Icon name="reply" size={14} className="flip" />
                <span>{t('Переслано от')}</span>
              </div>
              <div className="fwd-from">
                <Avatar name={m.fwd.user} size={18} />
                <Nick name={m.fwd.user} />
                {m.fwd.ts && <time>{fwdTime(new Date(m.fwd.ts), d)}</time>}
              </div>
            </div>
          )}
          {reply && (
            <button
              type="button"
              className={'msg-reply' + (reply.deleted ? ' gone' : '') + (replyPhoto ? ' has-thumb' : '')}
              style={replyRoleColor ? { '--reply-role-color': replyRoleColor } as CSSProperties : undefined}
              onClick={(e) => {
                e.stopPropagation();
                if (!selecting && !reply.deleted) onJump?.(reply.id);
              }}
            >
              {reply.deleted ? (
                <span className="rt">{t('Сообщение удалено')}</span>
              ) : replyPhoto ? (
                <>
                  <img className="rq-thumb" src={replyPhoto} alt="" loading="lazy" draggable={false} />
                  <span className="rq-body">
                    <Nick name={reply.user ?? ''} />
                    <span className="rt">{reply.content}</span>
                  </span>
                </>
              ) : (
                <>
                  <Nick name={reply.user ?? ''} />
                  <span className="rt">{reply.content}</span>
                </>
              )}
            </button>
          )}
          {!!media.length && <PhotoGrid photos={media} onOpen={selecting ? undefined : (i) => setViewer({ photos: media, i })} />}
          {!!docs.length && <FileList files={docs} selecting={!!selecting} />}
          {!!m.content && <div className="text">{withMentions(m.content, direct ? null : myTag, searchQuery)}</div>}
          {link && (!m.attachments?.length || invitePreviewPath(link)) && <LinkPreview url={link} />}
          {renderReactions(m)}
        </div>
      </div>,
    );
  });

  const intro = ready && !more && !hidden ? historyIntro : undefined;
  return (
    <div
      className="chat-scroll"
      ref={ref}
      data-placeholder={!messages.length && !intro ? '' : undefined}
      // hidden while the saved spot is not loaded yet, instead of showing another part of the chat first
      data-wait={placed.current !== room && spots.has(room) ? '' : undefined}
      onTouchStart={() => void ((motion.current.touch = true), (centering.current = holding.current = null))}
      onWheel={() => void (centering.current = holding.current = null)}
      onKeyDown={() => void (centering.current = holding.current = null)}
      onPointerDown={() => void (centering.current = holding.current = null)}
      onTouchEnd={(e) => void (motion.current.touch = e.touches.length > 0)}
      onTouchCancel={() => void (motion.current.touch = false)}
      onScroll={(e) => {
        const el = e.currentTarget;
        if (activeFlights.current && Math.abs(el.scrollTop - activeFlights.current.scrollTop) > 1) {
          activeFlights.current.cancel.forEach((cancel) => cancel());
          activeFlights.current = undefined;
        }
        if (screenMoving(el) || el.matches('.direct-call-half[data-resizing] + .chat .chat-scroll')) return;
        dayAwake();
        const mo = motion.current;
        const now = performance.now();
        if (now - mo.t < 100) mo.v = mo.v * 0.5 + ((el.scrollTop - mo.top) / Math.max(1, now - mo.t)) * 0.5;
        else mo.v = 0;
        mo.top = el.scrollTop;
        mo.t = now;
        const end = rest(el);
        const previousEnd = bottomScrollTop.current;
        const fromKeyboard = keyboardScrollTop.current !== null && Math.abs(el.scrollTop - keyboardScrollTop.current) <= 1;
        // A scroll event can arrive before ResizeObserver when media grows after we scroll to the old end.
        // Keep following that end unless the reader has actually scrolled up.
        if (stick.current && below === 0 && !fromKeyboard && !easing(el) && previousEnd !== null &&
          end > previousEnd + 1 && el.scrollTop >= previousEnd - 1) {
          pinBottom(el);
        }
        const gap = end - el.scrollTop;
        keyboardScrollTop.current = null;
        if (!fromKeyboard) stick.current = centering.current !== room && gap < 80 && below === 0;
        bottomScrollTop.current = stick.current ? end : null;
        setAway(gap > 240 || below > 0);
        if (stick.current) {
          setUnread(0);
          if (all.length - hidden > WINDOW + STEP) trimLater();
        }
        // Near the top: reveal what is already loaded first, and ask the server early while memory still has a buffer.
        if (el.scrollTop < el.clientHeight * 2.5) {
          if (!reveal() && preview && more && !loadingOlder && !olderError) onOlder?.();
        }
        else if (below > 0 && gap < el.clientHeight * 1.5) revealDown();
        if (prevTop.current) prevTop.current.h = el.scrollHeight;
        cancelPress();
        report();
        paintMessageDetails(el);
        saveSpot();
      }}
    >
      <div className="chat-head-room" ref={head} aria-hidden />
      {intro}
      {!hidden && (loadingOlder || olderError) && messages.length > 0 && (
        <div className="chat-older" aria-live="polite">
          {olderError ? <button type="button" className="btn-chip" onClick={onOlder}>{t('Повторить')}</button> : preview ? <i className="conn-spin" /> : <MessageSkeletons direct={direct} />}
          {loadingOlder && <span className="sr-only" role="status">{t('Загружаем более старые сообщения')}</span>}
        </div>
      )}
      {messages.length ? (
        items
      ) : ready ? (
        <div className={'empty-state' + (intro ? ' direct-chat-empty' : '')}>{empty}</div>
      ) : (
        // Until the history arrives: a welcome or "connecting" text flashed here before the first messages.
        <div className="chat-older chat-wait" aria-hidden>
          <MessageSkeletons direct={direct} />
        </div>
      )}
      {viewer && <PhotoViewer photos={viewer.photos} start={viewer.i} onClose={() => setViewer(null)} />}
      {dock &&
        createPortal(
          <button
            type="button"
            className={'to-bottom glass' + (away || unread ? ' on' : '')}
            aria-label={unread ? t('Новых сообщений: {0}. Прокрутить вниз', { 0: unread }) : t('Прокрутить вниз')}
            title={t('Вниз')}
            tabIndex={away || unread ? 0 : -1}
            onClick={toBottom}
          >
            <Icon name="chevron-down" size={22} />
            {unread > 0 && <span className="tb-count">{unread > 99 ? '99+' : unread}</span>}
          </button>,
          dock,
        )}
      {dock &&
        dayFloat &&
        createPortal(
          <div className={'date-pill day-float' + (dayIdle ? ' idle' : '')} style={{ top: dayFloat.top, transform: `translateY(${dayFloat.shift}px)` }} aria-hidden>
            {dayFloat.label}
          </div>,
          dock,
        )}
    </div>
  );
}

/**
 * A message arrived while the feed sits at the bottom: the rows on screen slide up by the added height instead of
 * jumping, and the new ones rise from under the composer. Transform only, so glass bubbles keep their blur.
 */
function riseNew(el: HTMLElement, grow: number, after: number, flyingRows: ReadonlySet<HTMLElement>) {
  if (grow <= 0 || grow > el.clientHeight) return false;
  const box = el.getBoundingClientRect();
  for (const row of el.children as HTMLCollectionOf<HTMLElement>) {
    if (flyingRows.has(row)) continue;
    const r = row.getBoundingClientRect();
    if (r.bottom < box.top - grow || r.top > box.bottom || !r.height) continue;
    const fresh = Number(row.dataset.mid) > after;
    row.animate(
      fresh
        ? [
            { transform: `translateY(${grow}px) scale(.94)`, transformOrigin: row.classList.contains('mine') ? 'right bottom' : 'left bottom' },
            { transform: 'none', transformOrigin: row.classList.contains('mine') ? 'right bottom' : 'left bottom' },
          ]
        : [{ transform: `translateY(${grow}px)` }, { transform: 'none' }],
      { duration: fresh ? 420 : 340, easing: 'cubic-bezier(.2, .9, .25, 1)' },
    );
  }
  return true;
}

/**
 * Older rows were inserted above and scrollTop was shifted to keep the view in place. Safari cancels the momentum on
 * that write and the feed stopped dead; instead it coasts on smoothly, a capped distance, so it neither halts nor races.
 */
function glide(el: HTMLElement, mo: { t: number; v: number; touch: boolean; top: number }) {
  mo.top = el.scrollTop;
  // A scroll already under way (a jump to a message, "Down") is not a fling: the rows put back above it read as a
  // fast move up, and the glide cut the jump short.
  if (easing(el)) return void (mo.v = 0);
  if (mo.touch || mo.v > -0.4 || performance.now() - mo.t > 80) return;
  const dist = Math.min(-mo.v * 160, el.clientHeight * 0.7);
  mo.v = 0;
  scrollEase(el, el.scrollTop - dist);
}
