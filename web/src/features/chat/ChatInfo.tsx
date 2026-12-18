import { ProfileDetails } from '../profile/profile';
import { Banner } from '../../shared/ui/Avatar';
import { ChatMoreItems } from './ChatMore';
import { springNavigate, springPointerDown } from '../../shared/ui/press';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { AppState } from '../../app/useAppState';
import { api } from '../../shared/api';
import { lang, dateFormat, plural, t } from '../../shared/i18n';
import { Icon, StrikeIcon, type IconName } from '../../shared/icons';
import { fileSize, type Attachment, type Channel, type ChatMessage } from '../../shared/model';
import { DisplayName } from '../members/Nick';
import { setMuted, useMuted } from '../notifications/mute';
import { MessageList } from './MessageList';
import { PhotoViewer } from './Photos';
import { galleryImageSource, LoadingMedia, VideoPreview } from './LoadingMedia';
import { SlidingSelection } from '../../shared/ui/SlidingSelection';
import { invitePreviewPath, openInviteLink } from '../servers/inviteLink';
import { linksInText } from './mentions';

type Chat = AppState['general'];
type Kind = 'photo' | 'video' | 'gif' | 'file' | 'link' | 'invite';
type Meta = { msg: number; user: string; ts: string | null };
type MediaItem = Attachment & Meta;
type LinkItem = Meta & { url: string };
type CachedPage = { items: unknown[]; next: number | null; stored: number };
const mediaPages = new Map<string, CachedPage>();
const MEDIA_CACHE_MS = 120_000;

function mediaFromMessages(messages: ChatMessage[], kind: Kind): MediaItem[] | LinkItem[] {
  const attachments: MediaItem[] = [];
  const links: LinkItem[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    const msg = Number(message.id);
    if (msg <= 0 || !Number.isFinite(msg) || message.leaving) continue;
    const meta = { msg, user: message.user, ts: message.ts ?? null };
    if (kind === 'link' || kind === 'invite') {
      for (const url of linksInText(message.content ?? '')) {
        if (Boolean(invitePreviewPath(url)) === (kind === 'invite')) links.push({ ...meta, url });
      }
    } else {
      for (const attachment of message.attachments ?? []) {
        const type = attachment.file ? 'file' : attachment.video ? 'video' : /\.gif(?:[?#]|$)/i.test(attachment.url) ? 'gif' : 'photo';
        if (type === kind) attachments.push({ ...attachment, ...meta });
      }
    }
  }
  return kind === 'link' || kind === 'invite' ? links : attachments.sort((a, b) => b.id - a.id);
}

// Russian uses the same word for one item and for the tab; English tabs are plural.
const TABS: { id: Kind; label: string }[] = [
  { id: 'photo', get label() { return lang === 'en' ? 'Photos' : 'Фото'; } },
  { id: 'video', get label() { return lang === 'en' ? 'Videos' : 'Видео'; } },
  { id: 'gif', get label() { return t('GIF'); } },
  { id: 'file', get label() { return t('Файлы'); } },
  { id: 'link', get label() { return t('Ссылки'); } },
  { id: 'invite', get label() { return t('Приглашения'); } },
];

const dayFmt = dateFormat({ day: 'numeric', month: 'short' });
const yearFmt = dateFormat({ day: 'numeric', month: 'short', year: 'numeric' });
function when(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  return (d.getFullYear() === new Date().getFullYear() ? dayFmt : yearFmt).format(d);
}

const groupDayFmt = dateFormat({ day: 'numeric', month: 'long' });
const groupYearFmt = dateFormat({ day: 'numeric', month: 'long', year: 'numeric' });

function groupByDay(items: MediaItem[]) {
  const groups = new Map<number, { item: MediaItem; index: number }[]>();
  items.forEach((item, index) => {
    const date = item.ts ? new Date(item.ts) : null;
    const day = date && Number.isFinite(date.getTime()) ? date.setHours(0, 0, 0, 0) : -Infinity;
    const group = groups.get(day);
    if (group) group.push({ item, index });
    else groups.set(day, [{ item, index }]);
  });
  return [...groups].sort(([a], [b]) => b - a).map(([day, entries]) => {
    const date = new Date(day);
    const label = Number.isFinite(day)
      ? (date.getFullYear() === new Date().getFullYear() ? groupDayFmt : groupYearFmt).format(date)
      : t('Дата неизвестна');
    return { day, label, entries };
  });
}

/** Cursor-paged list. `base` already has its query string; changing it starts over. */
function usePaged<T>(base: string | null, field: 'items' | 'messages', cacheKey?: string) {
  const key = cacheKey ?? base;
  const cached = base && cacheKey ? mediaPages.get(cacheKey) : undefined;
  const valid = cached && Date.now() - cached.stored < MEDIA_CACHE_MS ? cached : undefined;
  const initial = { key, items: (cached?.items ?? []) as T[], next: cached?.next ?? null, loading: !!base && !valid, error: false };
  const [page, setPage] = useState(initial);
  const state = useRef({ base, items: initial.items, next: initial.next, busy: false, done: !!valid && initial.next === null });
  const load = useCallback(
    async (fresh: boolean) => {
      const s = state.current;
      if (!s.base || s.busy || (!fresh && s.done)) return;
      const at = s.base;
      s.busy = true;
      setPage((p) => ({ ...p, loading: true, error: false }));
      try {
        const d = await api<Record<string, unknown> & { next: number | null }>(at + (!fresh && s.next ? `&before=${s.next}` : ''));
        if (state.current !== s) return;
        const got = (d[field] as T[]) ?? [];
        s.next = d.next;
        s.done = d.next == null;
        const items = fresh ? got : [...s.items, ...got];
        s.items = items;
        if (cacheKey) {
          mediaPages.delete(cacheKey);
          mediaPages.set(cacheKey, { items, next: d.next, stored: Date.now() });
          if (mediaPages.size > 48) mediaPages.delete(mediaPages.keys().next().value!);
        }
        setPage({ key, items, next: d.next, loading: false, error: false });
      } catch {
        if (state.current === s) setPage((p) => ({ ...p, loading: false, error: true }));
      } finally {
        s.busy = false;
      }
    },
    [field, cacheKey, key],
  );
  useEffect(() => {
    state.current = { base, items: initial.items, next: initial.next, busy: false, done: !!valid && initial.next === null };
    setPage(initial);
    if (!valid) void load(true);
    return () => { state.current = { base: null, items: [], next: null, busy: false, done: true }; };
  }, [base, load]);
  // The reset runs after the render with the new base: until then the old list (another tab's kind of items) must not
  // be shown, links drawn as GIF tiles came out as broken images.
  const shown = page.key === key ? page : initial;
  return { ...shown, more: () => void load(false), retry: () => void load(shown.items.length === 0) };
}

/** Calls onMore when the sentinel scrolls into view of root. */
function useSentinel(root: React.RefObject<HTMLElement>, onMore: () => void, active: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const cb = useRef(onMore);
  cb.current = onMore;
  useEffect(() => {
    const el = ref.current;
    if (!el || !active) return;
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && cb.current(), { root: root.current, rootMargin: '300px' });
    io.observe(el);
    return () => io.disconnect();
  }, [root, active]);
  return ref;
}

function Status({ page, empty }: { page: { loading: boolean; error: boolean; items: unknown[]; retry: () => void }; empty: string }) {
  if (page.error)
    return (
      <div className="ci-note">
        {t('Не удалось загрузить')}
        <button type="button" className="btn-chip" onClick={page.retry}>
          {t('Повторить')}
        </button>
      </div>
    );
  if (page.loading) return <div className="ci-note"><i className="conn-spin" /></div>;
  if (!page.items.length) return <div className="ci-note">{empty}</div>;
  return null;
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

const MORPH_MS = 460;
const CLOSE_MS = 340;
const MORPH_EASE = 'cubic-bezier(.32, .72, 0, 1)';
/** Header parts hidden while the panel is open: the panel draws its own copy of the header in the same place. */
const HEAD_PARTS = '.pill-btn, .title-pill, .group';
// the swipe header motion from styles.css: head-bump-a, sw-in, sw-out, head-pop-in, head-pop-out
const BUMP: Keyframe[] = [{ transform: 'none' }, { transform: 'scale(.97)', offset: 0.45 }, { transform: 'none' }];
const SW_IN: Keyframe[] = [{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }];
const SW_OUT: Keyframe[] = [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-5px)' }];
/** Keyframes played backwards with their offsets mirrored, so closing keeps its own (forward) easing. */
const flip = (frames: Keyframe[]): Keyframe[] => [...frames].reverse().map((f) => ({ ...f, offset: 1 - (f.offset as number) }));
const POP_IN: Keyframe[] = [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }];
const POP_OUT: Keyframe[] = [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-4px)' }];

/** Static copy of a header part laid over `into` at the same spot, so the panel can animate it away or back. */
function ghost(of: HTMLElement, into: HTMLElement): HTMLElement {
  const a = of.getBoundingClientRect();
  const b = into.getBoundingClientRect();
  const g = of.cloneNode(true) as HTMLElement;
  g.setAttribute('aria-hidden', 'true');
  g.inert = true;
  Object.assign(g.style, {
    position: 'absolute', left: `${a.left - b.left}px`, top: `${a.top - b.top}px`, width: `${a.width}px`, height: `${a.height}px`,
    margin: '0', visibility: 'visible', pointerEvents: 'none',
  });
  into.appendChild(g);
  return g;
}

/**
 * The panel unrolls from the chat header, whose copy it draws in the same place, and the header changes the way
 * it does on a swipe: the back button and the title bump, the title text swaps, and the title and the button group
 * stretch toward each other and merge into one plate.
 * The rest pops in one by one. Only transform, clip-path and opacity animate.
 */
function morph(panel: HTMLElement, open: boolean): Promise<void> {
  const head = panel.closest('.m-full')?.querySelector<HTMLElement>(':scope > .m-head');
  const own = panel.querySelector<HTMLElement>(':scope > .ci-head');
  if (!head || !own) return Promise.resolve();
  // closing runs its own keyframes: a reversed open would also reverse the easing and start sluggishly
  const opts: KeyframeAnimationOptions = { duration: open ? MORPH_MS : CLOSE_MS, easing: MORPH_EASE, fill: 'both' };
  const swap = { duration: 380, easing: 'ease', fill: 'both' } as const;
  const anims: Animation[] = [];
  const ghosts: HTMLElement[] = [];
  const play = (el: HTMLElement, from: Keyframe, to: Keyframe) => anims.push(el.animate(open ? [from, to] : [to, from], opts));

  const headBottom = head.getBoundingClientRect().bottom;
  play(panel, { clipPath: `inset(0 0 ${Math.max(0, panel.clientHeight - headBottom)}px 0)` }, { clipPath: 'inset(0 0 0 0)' });

  const srcPill = head.querySelector<HTMLElement>('.title-pill');
  const dstPill = own.querySelector<HTMLElement>('.title-pill');
  const group = head.querySelector<HTMLElement>('.group');
  if (srcPill && dstPill) {
    const r = getComputedStyle(dstPill).borderRadius;
    const pill = dstPill.getBoundingClientRect();
    const from = srcPill.getBoundingClientRect().right;
    const g = group?.getBoundingClientRect();
    // The title's right edge and the button group's left edge run toward each other, meet halfway and
    // fuse into one plate: the title takes over at the meeting point while the group's plate fades under it.
    const meet = g ? (from + g.left) / 2 : pill.right;
    const cut = (x: number) => `inset(0 ${Math.max(0, pill.right - x)}px 0 0 round ${r})`;
    const pillFrames: Keyframe[] = [
      { clipPath: cut(from), offset: 0 },
      { clipPath: cut(meet), offset: 0.62 },
      { clipPath: cut(pill.right), offset: 0.66 },
      { clipPath: cut(pill.right), offset: 1 },
    ];
    anims.push(dstPill.animate(open ? pillFrames : flip(pillFrames), opts));
    if (group && g) {
      const plate = ghost(group, own);
      ghosts.push(plate);
      const box = own.getBoundingClientRect();
      Object.assign(plate.style, { left: `${meet - box.left}px`, width: `${g.right - meet}px`, justifyContent: 'flex-end' });
      const gr = getComputedStyle(group).borderRadius;
      const plateFrames: Keyframe[] = [
        { clipPath: `inset(0 0 0 ${g.left - meet}px round ${gr})`, opacity: 1, offset: 0 },
        { clipPath: `inset(0 0 0 0 round ${gr})`, opacity: 1, offset: 0.62 },
        { clipPath: `inset(0 0 0 0 round ${gr})`, opacity: 1, offset: 0.68 },
        { clipPath: `inset(0 0 0 0 round ${gr})`, opacity: 0, offset: 0.86 },
        { clipPath: `inset(0 0 0 0 round ${gr})`, opacity: 0, offset: 1 },
      ];
      anims.push(plate.animate(open ? plateFrames : flip(plateFrames), opts));
      const icons: Keyframe[] = [{ opacity: 1, offset: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 0, offset: 1 }];
      for (const b of plate.children) anims.push((b as HTMLElement).animate(open ? icons : flip(icons), opts));
    }
    // like the swipe header, only lines whose text changes swap; an unchanged name stays still
    for (const sel of ['.t', '.s']) {
      const oldLine = srcPill.querySelector<HTMLElement>(sel);
      const newLine = dstPill.querySelector<HTMLElement>(sel);
      if (!oldLine || !newLine || oldLine.textContent === newLine.textContent) continue;
      const g = ghost(oldLine, dstPill);
      ghosts.push(g);
      anims.push(g.animate(open ? SW_OUT : SW_IN, swap), newLine.animate(open ? SW_IN : SW_OUT, swap));
    }
  }
  for (const el of own.querySelectorAll<HTMLElement>(':scope > :is(.pill-btn, .title-pill)')) el.animate(BUMP, { duration: 380, easing: 'ease-in-out' });

  const items = [...panel.querySelectorAll<HTMLElement>('.ci-action, :scope > .ci-body')];
  items.forEach((el, i) =>
    anims.push(
      open
        ? el.animate(POP_IN, { duration: 360, easing: MORPH_EASE, delay: 140 + i * 55, fill: 'backwards' })
        : el.animate(POP_OUT, { duration: 220, easing: 'ease-out', fill: 'forwards' }),
    ),
  );

  const parts = [...head.querySelectorAll<HTMLElement>(HEAD_PARTS)];
  parts.forEach((el) => (el.style.visibility = 'hidden'));
  return Promise.all(anims.map((x) => x.finished.catch(() => undefined))).then(() => {
    // the panel's own header stays in the real header's place, so swapping back is seamless
    if (!open) parts.forEach((el) => (el.style.visibility = ''));
    ghosts.forEach((g) => g.remove());
  });
}

export const CHAT_SEARCH = 'oreol:chat-search';
const activeSearchRooms = new Set<string>();
const searchListeners = new Set<() => void>();
const subscribeSearch = (listener: () => void) => {
  searchListeners.add(listener);
  return () => { searchListeners.delete(listener); };
};

export function useChatSearchActive(room?: string) {
  return useSyncExternalStore(subscribeSearch, () => !!room && activeSearchRooms.has(room));
}

export function setChatSearchActive(room: string, active: boolean) {
  if (active === activeSearchRooms.has(room)) return;
  if (active) activeSearchRooms.add(room);
  else activeSearchRooms.delete(room);
  searchListeners.forEach((listener) => listener());
}

export function openChatSearch(room: string) {
  window.dispatchEvent(new CustomEvent(CHAT_SEARCH, { detail: room }));
}

export function ChatSearchResults({ room, value, me, go }: {
  room: string; value: string; me: string; go: (id: ChatMessage['id']) => void;
}) {
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(value.trim().toLowerCase()), 300);
    return () => window.clearTimeout(timer);
  }, [value]);
  const found = usePaged<ChatMessage>(query ? `/api/chat/${encodeURIComponent(room)}/search?q=${encodeURIComponent(query)}&limit=30` : null, 'messages');
  const messages = useMemo(() => [...found.items].reverse(), [found.items]);
  return (
    <MessageList direct={room.startsWith('dm-')} key={query} messages={messages} me={me} onResult={go} searchQuery={query}
      more={found.next != null} loadingOlder={found.loading} onOlder={found.more}
      empty={query ? <Status page={found} empty={t('Ничего не найдено')} /> : null} />
  );
}

export function ChatInfo({
  app,
  chat,
  channel,
  directPeer,
  hideProfileActions,
  friendAction,
  full,
  screen,
  onClose,
}: {
  app: AppState;
  chat: Chat;
  channel: Channel;
  directPeer?: string;
  hideProfileActions?: boolean;
  friendAction?: (close: () => void) => React.ReactNode;
  /** Phone: a full screen page instead of a dropdown under the title. */
  full?: boolean;
  /** Phone: a screen of its own on the stage that slides in and closes with the back swipe; the classes of its slide state. */
  screen?: string;
  onClose: () => void;
}) {
  const room = channel.room;
  const searchActive = useChatSearchActive(room);
  const [tab, setTab] = useState<Kind>('photo');
  /** Side the new tab's content comes from, for the slide-in. */
  const [dir, setDir] = useState<'l' | 'r' | ''>('');
  const pick = (next: Kind) => {
    const a = TABS.findIndex((x) => x.id === tab);
    const b = TABS.findIndex((x) => x.id === next);
    if (a === b) return;
    setDir(b > a ? 'r' : 'l');
    setTab(next);
  };
  // horizontal swipe (finger or mouse drag) over the content switches to the neighbouring tab
  const swipe = useRef<{ id: number; x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const onPointerDown = (e: React.PointerEvent) => {
    if (!e.isPrimary || e.button !== 0) return;
    swipe.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    swiped.current = false;
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const s0 = swipe.current;
    swipe.current = null;
    if (!s0 || s0.id !== e.pointerId) return;
    const dx = e.clientX - s0.x;
    if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(e.clientY - s0.y) * 1.5) return;
    const i = TABS.findIndex((x) => x.id === tab) + (dx < 0 ? 1 : -1);
    if (i < 0 || i >= TABS.length) return;
    // a mouse drag ends with a click on whatever is under it; that click must not open a photo
    swiped.current = true;
    pick(TABS[i].id);
  };
  const onClickCapture = (e: React.MouseEvent) => {
    if (!swiped.current) return;
    swiped.current = false;
    e.stopPropagation();
    e.preventDefault();
  };
  const [more, setMore] = useState(false);
  const [attachmentMenu, setAttachmentMenu] = useState<{ msg: number; left: number; top: number } | null>(null);
  const [viewer, setViewer] = useState<number | null>(null);
  const muted = useMuted(room);
  const body = useRef<HTMLDivElement>(null);
  const profileScroll = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const closing = useRef(false);

  useLayoutEffect(() => {
    const el = root.current;
    if (!full || !el || screen != null) return;
    void morph(el, true);
    const head = el.closest('.m-full')?.querySelector(':scope > .m-head');
    // unmounted without the closing animation (room change, navigation): give the header back
    return () => head?.querySelectorAll<HTMLElement>(HEAD_PARTS).forEach((x) => (x.style.visibility = ''));
  }, [full, screen != null]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = useCallback(() => {
    const el = root.current;
    if (!full || !el || screen != null) return onClose();
    if (closing.current) return;
    closing.current = true;
    void morph(el, false).then(onClose);
  }, [full, screen, onClose]);

  useEffect(() => {
    if (!more) return;
    const off = (e: PointerEvent) => !(e.target as Element).closest?.('.ci-more, .ci-action, .pm-actions .mc-btn') && setMore(false);
    document.addEventListener('pointerdown', off);
    return () => document.removeEventListener('pointerdown', off);
  }, [more]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || viewer != null) return;
      if (attachmentMenu) setAttachmentMenu(null);
      else if (more) setMore(false);
      else close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [attachmentMenu, close, more, viewer]);

  const enc = encodeURIComponent(room);
  const hasHistory = chat.room === room && chat.known;
  const complete = hasHistory && !chat.hasMore;
  const localItems = useMemo(
    () => hasHistory ? mediaFromMessages(chat.messages, tab) as MediaItem[] : [],
    [hasHistory, chat.messages, tab],
  );
  const oldest = hasHistory ? chat.messages.find((m) => Number(m.id) > 0)?.id : null;
  const mediaPath = `/api/chat/${enc}/media?kind=${tab}&limit=60` + (oldest ? `&before_message=${oldest}` : '');
  const mediaKey = JSON.stringify([app.me.id, mediaPath]);
  const remote = usePaged<MediaItem>(channel.welcome || complete ? null : mediaPath, 'items', mediaKey);
  const combined = useMemo(() => {
    if (complete || !remote.items.length) return localItems;
    const items = [...localItems, ...remote.items];
    return tab === 'link' || tab === 'invite' ? items : items.sort((a, b) => b.id - a.id);
  }, [complete, localItems, remote.items, tab]);
  const media = complete
    ? { ...remote, items: localItems, next: null, loading: false, error: false }
    : { ...remote, items: combined };
  const list = media;
  const sentinel = useSentinel(directPeer ? profileScroll : body, list.more, list.next != null && !list.loading);

  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
    setAttachmentMenu(null);
  }, [tab]);

  const go = (id: number | string) => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    close();
    void chat.reveal(id).then((ok) => !ok && app.notify(t('Сообщение не найдено, возможно его удалили')));
  };
  const toggleMute = () => {
    setMuted(room, !muted);
    app.notify(muted ? t('Уведомления включены') : directPeer ? t('Уведомления выключены') : t('Уведомления выключены, кроме упоминаний'), 'success');
  };
  const actions: { icon: IconName; label: string; on?: boolean; run: () => void }[] = [
    { icon: 'search', label: t('Поиск'), on: searchActive, run: () => { openChatSearch(room); close(); } },
    { icon: 'bell', label: muted && !directPeer ? t('Без звука') : t('Уведомления'), on: muted, run: toggleMute },
    { icon: 'more', label: t('Ещё'), on: more, run: () => setMore((m) => !m) },
  ];
  const items = media.items;
  const groups = useMemo(() => groupByDay(items), [items]);
  const visual = tab === 'photo' || tab === 'video' || tab === 'gif';
  const openAttachmentMenu = (msg: number, x: number, y: number) => {
    setMore(false);
    setAttachmentMenu({ msg, left: Math.max(8, Math.min(x, window.innerWidth - 248)), top: Math.max(8, Math.min(y, window.innerHeight - 70)) });
  };
  const attachmentContext = (e: React.MouseEvent, msg: number) => {
    e.preventDefault();
    openAttachmentMenu(msg, e.clientX, e.clientY);
  };
  const attachmentActions = (msg: number) => (
    <button type="button" className="icon-btn ci-attachment-more" title={t('Ещё')} aria-label={t('Ещё')} aria-haspopup="menu"
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        openAttachmentMenu(msg, rect.right - 240, rect.bottom + 4);
      }}>
      <Icon name="more" size={18} />
    </button>
  );

  const attachments = <>
        <div className="ci-tabs" role="tablist">
          <SlidingSelection value={tab} />
          {TABS.map((x) => (
            <button key={x.id} role="tab" type="button" aria-selected={tab === x.id} className={tab === x.id ? 'on' : ''} onClick={() => pick(x.id)}>
              {x.label}
            </button>
          ))}
        </div>

      <div
        className="ci-body"
        ref={body}
        // tabs switch by swipe and slide in only on the phone
        {...(full ? { onPointerDown, onPointerUp, onPointerCancel: () => (swipe.current = null), onClickCapture } : {})}
        onDragStart={(e) => e.preventDefault()}
      >
          <div key={tab} className={'ci-pane' + (full && dir ? ' from-' + dir : '')}>
            {groups.map(({ day, label, entries }) => (
              <section className="ci-day" key={day}>
                <h3 className="ci-day-title">{label}</h3>
                {visual && (
                  <div className="ci-grid">
                    {entries.map(({ item: a, index: i }) => (
                      <div key={a.id} className="ci-media-card" onContextMenu={(e) => attachmentContext(e, a.msg)}>
                      <button type="button" className="ci-tile" onClick={() => setViewer(i)} aria-label={TABS.find((item) => item.id === tab)?.label} title={when(a.ts)}>
                        {a.video ? (
                          <>
                            <VideoPreview key={a.url} src={a.url} />
                            <span className="ci-play">
                              <Icon name="play" size={16} />
                            </span>
                          </>
                        ) : (
                          <LoadingMedia kind="image" src={galleryImageSource(a.url, a.thumb)} placeholderColor={a.color} alt="" loading="lazy" decoding="async" draggable={false} />
                        )}
                      </button>
                      </div>
                    ))}
                  </div>
                )}
                {tab === 'file' &&
                  entries.map(({ item: f }) => (
                    <div key={f.id} className="ci-row" onContextMenu={(e) => attachmentContext(e, f.msg)}>
                      <a className="ci-row-main" href={f.url} download={f.name || true}>
                        <span className="mf-icon">
                          <Icon name="file" size={20} />
                        </span>
                        <span className="ci-row-text">
                          <span className="ci-row-name">{f.name || 'file'}</span>
                          <span className="ci-row-sub">
                            {fileSize(f.size)} · <DisplayName name={f.user} /> · {when(f.ts)}
                          </span>
                        </span>
                      </a>
                      {attachmentActions(f.msg)}
                    </div>
                  ))}
                {(tab === 'link' || tab === 'invite') &&
                  entries.map(({ item: l, index: i }) => (
                    <div key={l.msg + ':' + i} className="ci-row" onContextMenu={(e) => attachmentContext(e, l.msg)}>
                      <a className="ci-row-main" href={l.url} target="_blank" rel="noopener noreferrer nofollow" onClick={(e) => openInviteLink(e, invitePreviewPath(l.url))}>
                        <span className="mf-icon">
                          <Icon name="link" size={20} />
                        </span>
                        <span className="ci-row-text">
                          <span className="ci-row-name">{hostOf(l.url)}</span>
                          <span className="ci-row-sub ci-url">{l.url}</span>
                        </span>
                      </a>
                      {attachmentActions(l.msg)}
                    </div>
                  ))}
              </section>
            ))}
            <Status page={media} empty={t('Здесь пока пусто')} />
          </div>
        {list.next != null && list.items.length > 0 && <div ref={sentinel} className="ci-sentinel" />}
      </div>
  </>;

  const actionItems = <>
        {actions.map((a) => (
          <button key={a.icon} type="button" className={(directPeer ? 'mc-btn' : 'ci-action') + (a.on ? ' on' : '')} aria-pressed={a.on} aria-haspopup={a.icon === 'more' ? 'menu' : undefined} onClick={a.run}>
            {a.icon === 'bell' ? <StrikeIcon name="bell" off={muted} size={24} /> : <Icon name={a.icon} size={24} />}
            <span>{a.label}</span>
          </button>
        ))}
        {more && (
          <div className="ci-more glass" role="menu">
            <ChatMoreItems app={app} chat={chat} channel={channel} mobile close={() => setMore(false)} onPinned={close} />
            {friendAction?.(() => setMore(false))}
          </div>
        )}
  </>;

  const panel = (
    <div
      ref={root}
      className={'ci' + (full ? ' ci-full' : ' ci-pop glass') + (screen != null ? ' m-full m-full-info' + screen : '') + (directPeer && screen != null ? ' direct-profile-screen' : '')}
      // The back swipe closes the screen only where it does not switch tabs: on the first tab.
      data-edge={tab === TABS[0].id ? '' : undefined}
      role="dialog"
      aria-label={t('Информация о чате')}
    >
      {full ? (
        <div className={'m-head ci-head' + (screen != null ? ' pop' : '')}>
          <button type="button" className="pill-btn glass ci-back" title={t('Назад')} aria-label={t('Назад')} onPointerDown={(e) => springPointerDown(e, e.currentTarget)} onClick={(e) => springNavigate(e, close)}>
            <Icon name="back" size={24} />
          </button>
          <div className="title-pill glass ci-titlecard">
            {!directPeer && <Icon name={channel.welcome ? 'user-plus' : channel.kind === 'voice' ? 'voice' : 'chats'} size={24} className="title-ico" />}
            <div style={{ minWidth: 0 }}>
              <div className="t">{directPeer ? t('Профиль') : channel.name}</div>
              {!directPeer && <div className="s">
                {app.server.name}
                {app.membersReady && ` · ${plural(app.members.length, 'участник', 'участника', 'участников')}`}
              </div>}
            </div>
          </div>
        </div>
      ) : null}

      {full && !directPeer && <div className="ci-actions">
        {actionItems}
      </div>}

      {directPeer ? <div className="ci-profile-scroll" ref={profileScroll}>
        <Banner name={directPeer} />
        <ProfileDetails app={app} name={directPeer} direct chatActions={actionItems} hideActions={hideProfileActions} onClose={close} />
        {attachments}
      </div> : channel.welcome ? null : attachments}
    </div>
  );

  return (
    <>
      {!full && <div className="popover-backdrop" onClick={onClose} />}
      {panel}
      {attachmentMenu && createPortal(
        <>
          <div className="msg-menu-backdrop" onClick={() => setAttachmentMenu(null)} onContextMenu={(e) => { e.preventDefault(); setAttachmentMenu(null); }} />
          <div className="msg-menu ci-attachment-menu" role="menu" style={{ left: attachmentMenu.left, top: attachmentMenu.top }}>
            <button type="button" className="msg-menu-item" role="menuitem" autoFocus onClick={() => {
              setAttachmentMenu(null);
              go(attachmentMenu.msg);
            }}>
              <Icon name="chats" size={18} />
              <span>{t('Перейти к сообщению')}</span>
            </button>
          </div>
        </>, document.body,
      )}
      {viewer != null && visual && (
        <PhotoViewer photos={items} start={viewer} onClose={() => setViewer(null)} onGoToMessage={(index) => {
          setViewer(null);
          go(items[index].msg);
        }} />
      )}
    </>
  );
}
