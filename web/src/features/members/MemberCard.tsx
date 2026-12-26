import { ServerAvatarPhoto } from '../servers/ServerImages';
import { CopyUsername } from './userMenu';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useUser } from '../../shared/api';
import { Icon } from '../../shared/icons';
import { EVERYONE_ROLE_NAME, nameColor, serverBackground, type Server, type Status } from '../../shared/model';
import { Avatar, Banner } from '../../shared/ui/Avatar';
import { Modal } from '../../shared/ui/Modal';
import { ZoomAvatar } from '../chat/Photos';
import { dateFormat, t } from '../../shared/i18n';
import type { AppState } from '../../app/useAppState';
import { useDisplayName, useServerNameColor } from './Nick';
import { MemberRoles } from './MemberRoles';
import { ServerNicknameForm } from './ServerNickname';

const sinceFmt = dateFormat({ day: 'numeric', month: 'long', year: 'numeric' });

export type SheetNickname = {
  editor: ReactNode;
  color: string;
  expandedName?: string;
};

/** Parts of the phone sheet that do not drag it: controls and the content panels. Only the sheet's own background drags. */
const SHEET_NO_DRAG = 'button:not(.sheet-handle), a, input, textarea, select, [role="button"]:not(.sheet-handle), [role="tab"], .mc-avatar, .pm-avatar, .mc-info';

/** Whether a press at (x, y) on the sheet drags it: free space only, not controls, text or scrolling content. */
function grabbable(target: HTMLElement, card: HTMLElement, x: number, y: number, mouse: boolean) {
  if (target.closest(SHEET_NO_DRAG)) return false;
  // A finger on scrolling content scrolls it; a mouse scrolls with the wheel, so it can drag there too.
  for (let el: HTMLElement | null = target; !mouse && el && el !== card; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return false;
  }
  return !overText(target, x, y);
}

/** Whether the point lies on a line of text inside the element (its box is often wider than the text). */
function overText(el: HTMLElement, x: number, y: number) {
  const range = document.createRange();
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!n.textContent?.trim()) continue;
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true;
  }
  return false;
}

export function MemberCard({
  app,
  name,
  me,
  at,
  since,
  serverName,
  serverOwner,
  onClose,
  onProfile,
  sheet,
  serverIcon,
  onCall,
  full,
  status = 'online',
}: {
  app: AppState;
  name: string;
  me: boolean;
  status?: Status;
  sheet?: boolean;
  serverIcon?: Pick<Server, 'short' | 'gradient' | 'avatar'>;
  onCall?: () => void;
  full?: (nickname: SheetNickname) => ReactNode;
  at: { x: number; y: number };
  since: Date;
  serverName: string;
  serverOwner?: boolean;
  onClose: () => void;
  onProfile: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const profile = useUser(name);
  const display = useDisplayName(name);
  const nicknameColor = useServerNameColor(name) ?? nameColor(name);
  const canEditNickname = me && app.servers.length > 0;
  const [editingNickname, setEditingNickname] = useState(false);
  const [pos, setPos] = useState({ left: at.x, top: at.y });
  // Sheet: drag the top up to expand, down to collapse or close.
  const [expanded, setExpandedState] = useState(false);
  // Extra blocks appear immediately on expand and are removed only after the sheet has collapsed.
  const [extras, setExtras] = useState(false);
  // Collapsed sheet height, measured once so the animation runs between two numbers.
  const [h0, setH0] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (sheet && ref.current) setH0(ref.current.offsetHeight);
  }, [sheet]);
  const expRef = useRef(false);
  const [back, setBack] = useState(false);
  const setExpanded = (v: boolean | ((x: boolean) => boolean)) => {
    setExpandedState((x) => {
      const next = typeof v === 'function' ? v(x) : v;
      if (next) {
        setExtras(true);
        setBack(false);
      } else if (x) {
        setExtras(false);
        setBack(true);
      }
      expRef.current = next;
      return next;
    });
  };
  // The drag writes the sheet position straight to the element: a React render per pointer move lagged a frame behind the finger.
  const [dragging, setDragging] = useState(false);
  const [entering, setEntering] = useState(!!sheet && !!full);
  const [dismissal, setDismissal] = useState<'swipe' | 'tap' | null>(null);
  const dismissTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (dismissTimer.current !== null) window.clearTimeout(dismissTimer.current);
  }, []);
  const finishDismissal = () => {
    if (dismissTimer.current !== null) window.clearTimeout(dismissTimer.current);
    dismissTimer.current = null;
    onClose();
  };
  const dismiss = (how: 'swipe' | 'tap') => {
    if (!sheet || h0 === null) return onClose();
    if (dismissTimer.current !== null) return;
    setEntering(false);
    setDismissal(how);
    dismissTimer.current = window.setTimeout(finishDismissal, how === 'swipe' ? 350 : 230);
  };
  const drag = useRef(0);
  const dragFrom = useRef<number | null>(null);
  /** Travel between the collapsed and the expanded sheet, px; measured when a drag starts. */
  const range = useRef(1);
  const lastMotion = useRef({ y: 0, at: 0, velocity: 0 });
  const staged = !!sheet && !!full;
  const noteKey = `oreol.note.${name}`;
  const [note, setNote] = useState(() => {
    try {
      return localStorage.getItem(noteKey) ?? '';
    } catch {
      return '';
    }
  });
  const saveNote = (v: string) => {
    setNote(v);
    try {
      localStorage.setItem(noteKey, v);
    } catch {
      /* ignore */
    }
  };
  /** A tap toggles the sheet only on the handle and the banner; elsewhere it would fire on every stray touch. */
  const tapToggles = useRef(false);
  const grab = {
    onPointerDown: (e: React.PointerEvent) => {
      const target = e.target as HTMLElement;
      if (!grabbable(target, e.currentTarget as HTMLElement, e.clientX, e.clientY, e.pointerType === 'mouse')) return;
      tapToggles.current = !!target.closest('.sheet-handle, .banner');
      // A mouse press on free space would otherwise start a text selection.
      if (e.pointerType === 'mouse') e.preventDefault();
      dragFrom.current = e.clientY;
      lastMotion.current = { y: e.clientY, at: e.timeStamp, velocity: 0 };
      if (ref.current && h0 !== null) range.current = Math.max(1, ref.current.offsetHeight - h0);
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (dragFrom.current === null) {
        // The grab cursor shows only over free space, so text keeps its text cursor.
        if (e.pointerType === 'mouse' && !e.buttons) {
          const card = e.currentTarget as HTMLElement;
          card.classList.toggle('grab-free', grabbable(e.target as HTMLElement, card, e.clientX, e.clientY, true));
        }
        return;
      }
      drag.current = e.clientY - dragFrom.current;
      const sample = lastMotion.current;
      const delta = e.clientY - sample.y;
      if (Math.abs(delta) >= 4) {
        lastMotion.current = { y: e.clientY, at: e.timeStamp, velocity: delta / Math.max(1, e.timeStamp - sample.at) };
      }
      if (drag.current && !dragging) setDragging(true);
      place(drag.current);
    },
    onPointerUp: (e: React.PointerEvent) => {
      if (dragFrom.current === null) return;
      const dy = drag.current;
      const { at, velocity } = lastMotion.current;
      dragFrom.current = null;
      drag.current = 0;
      setDragging(false);
      if (Math.abs(dy) < 6) {
        if (tapToggles.current) setExpanded((x) => !x);
        return;
      }
      if (!expanded && dy > 60 && velocity >= 0) return dismiss('swipe');
      const progress = sheetProgress(dy);
      const threshold = .5 + .12 * Math.sign(velocity);
      const flick = e.timeStamp - at < 100 && Math.abs(velocity) > .5 && Math.abs(dy) > 30;
      setExpanded(flick ? velocity < 0 : progress >= threshold);
    },
    onPointerCancel: () => {
      dragFrom.current = null;
      drag.current = 0;
      setDragging(false);
    },
  };
  function sheetProgress(dy: number) {
    return expRef.current ? Math.max(0, 1 - Math.max(0, dy) / range.current) : Math.min(1, Math.max(0, -dy / range.current));
  }

  // Rest position for the current state; a drag moves the sheet by dy from it.
  function place(dy: number) {
    const el = ref.current;
    if (!el || !sheet) return;
    if (dismissal) {
      // The collapsed scale also scales translateY, so a 100% offset leaves its top edge visible.
      el.style.setProperty('--sheet-y', 'calc(100% / .96 + 14px)');
      return;
    }
    if (h0 === null) {
      el.style.transform = dy > 0 ? `translateY(${dy}px)` : '';
      return;
    }
    const open = expRef.current;
    el.style.setProperty('--sheet-y', open ? `${Math.max(0, dy)}px` : `max(0px, calc(100% - ${h0}px + ${dy}px))`);
    const progress = sheetProgress(dy);
    el.style.setProperty('--sheet-p', String(progress));
    const label = progress < .5 ? 'compact' : 'expanded';
    if (el.dataset.sheetLabel !== label) {
      el.dataset.sheetLabel = label;
      el.style.setProperty('--sheet-label', label === 'compact' ? '0' : '1');
    }
  }
  useLayoutEffect(() => place(drag.current), [sheet, h0, expanded, dragging, dismissal]);
  useLayoutEffect(() => {
    const h = ref.current?.offsetHeight ?? 409;
    setPos({
      left: Math.max(8, Math.min(at.x, window.innerWidth - 308)),
      top: Math.max(8, Math.min(at.y, window.innerHeight - h - 8)),
    });
  }, [at.x, at.y]);
  const sinceText = sinceFmt.format(since).replace(t(' г.'), '');
  const NickHeading = sheet ? 'h2' : 'h3';
  const profileName = profile?.displayName || name;
  const editing = canEditNickname && editingNickname;
  const nicknameEditor = editing ? (
    <ServerNicknameForm key={app.serverId} app={app} serverId={app.serverId} inline
      initial={app.serverNicknames.get(name)}
      onClose={() => setEditingNickname(false)} />
  ) : (
    <div className="mc-nickname-label">
      <NickHeading>{display}</NickHeading>
      {canEditNickname && !expanded && (
        <button type="button" className="icon-btn mc-nickname-edit"
          title={t('Изменить ник на сервере')} aria-label={t('Изменить ник на сервере')} onClick={() => setEditingNickname(true)}>
          <Icon name="pencil" size={15} />
        </button>
      )}
    </div>
  );
  const nicknameRow = <div className="mc-nickname-row" style={staged ? undefined : { color: nicknameColor }}>{nicknameEditor}</div>;
  const sheetNickname = {
    editor: nicknameRow,
    color: nicknameColor,
    expandedName: editing || display !== profileName ? profileName : undefined,
  };
  const body = (
    <div className={'body' + (back && !staged ? ' from-full' : '')}>
      <ZoomAvatar className="mc-avatar" url={profile?.avatar}>
        <Avatar name={name} size={72} status={status} />
      </ZoomAvatar>
      <div className="mc-identity">
        {nicknameRow}
        <span className="mc-handle mc-handle-row">
          <span className="mc-handle-name">{profile?.displayName || name}</span>
          <span aria-hidden="true">·</span>
          <CopyUsername name={name} notify={app.notify} />
        </span>
      </div>
      {sheet && extras && !full && !me && (
        <div className="mc-actions">
          <button type="button" className="mc-btn" onClick={onCall}>
            <Icon name="voice" size={20} />
            {t('Позвонить')}
          </button>
        </div>
      )}
      <div className="mc-info">
        <section>
          <div className="mc-over">{t('Роли')}</div>
          <MemberRoles name={name} roles={app.server.roles} owner={serverOwner} />
        </section>
        <section>
          <div className="mc-over">{t('На сервере с')}</div>
          <div className="mc-value muted">{sinceText}</div>
        </section>
      </div>
      {sheet && extras && !full && (
        <>
          <div className="mc-info">
            <section>
              <div className="mc-over">{t('Общие серверы: 1')}</div>
              <div className="mc-server">
                <span className="mc-server-ico" style={{ background: serverIcon && serverBackground(serverIcon) }}>
                  {!serverIcon?.avatar && serverIcon?.short}
                  <ServerAvatarPhoto server={serverIcon} />
                </span>
                <span>
                  <b>{serverName}</b>
                  <small>
                    {display} · {EVERYONE_ROLE_NAME}
                  </small>
                </span>
              </div>
            </section>
          </div>
          <div className="mc-info">
            <section>
              <div className="mc-over">{t('Заметка')}</div>
              <textarea
                className="mc-note"
                rows={2}
                value={note}
                placeholder={t('Нажмите, чтобы добавить заметку. Её видите только вы')}
                onChange={(e) => saveNote(e.target.value)}
              />
            </section>
          </div>
        </>
      )}
      {!sheet && (
        <div className="mc-actions">
          <button type="button" className="mc-btn" onClick={onProfile}>
            {t('Профиль')}
          </button>
        </div>
      )}
    </div>
  );
  return (
    <Modal onClose={() => dismiss('tap')}>
      <div
        className={'popover-backdrop' + (sheet ? ' member-sheet-backdrop' : '') + (staged && entering ? ' entering' : '') + (dismissal ? ` dismiss-${dismissal}` : '')}
        onClick={() => dismiss('tap')}
        onContextMenu={(e) => {
          // Right click outside the card: close it and pass the click to whatever is under the cursor (e.g. the user menu).
          e.preventDefault();
          const { clientX, clientY } = e;
          const self = e.currentTarget;
          const under = document.elementsFromPoint(clientX, clientY).find((el) => el !== self && !el.closest('.member-card'));
          onClose();
          if (under) under.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY }));
        }}
      />
      <div
        className={'member-card' + (sheet ? ' sheet' : '') + (staged ? ' staged' : '') + (staged && entering ? ' entering' : '') + (staged && expanded ? ' open' : '') + (sheet && expanded ? ' expanded' : '') + (dragging ? ' dragging' : '') + (dismissal ? ` dismiss-${dismissal}` : '')}
        ref={ref}
        style={
          sheet
            ? // The sheet is always full height; collapsed it is shifted down so only the card shows.
              // Expanding moves it with transform, not height: animating height relaid the whole sheet every frame.
              // --sheet-y and --sheet-p are written by place().
              h0 === null
              ? undefined
              : { height: 'calc(100% - env(safe-area-inset-top) - 54px)', maxHeight: 'none' }
            : pos
        }
        onTransitionEnd={(e) => {
          if (dismissal && e.target === e.currentTarget && e.propertyName === 'transform') return finishDismissal();
          if (sheet && e.target === e.currentTarget && (e.propertyName === 'transform' || e.propertyName === 'height') && !expanded) setExtras(false);
        }}
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget && e.animationName === 'sheet-enter') setEntering(false);
        }}
        role="dialog"
        aria-label={t('Профиль {0}', { 0: name })}
        {...(sheet ? grab : {})}
      >
        {sheet && (
          <div className="sheet-handle" aria-label={expanded ? t('Свернуть') : t('Развернуть')} role="button">
            <span className="sheet-grab" aria-hidden="true" />
          </div>
        )}
        {sheet && me && (
          <button type="button" className="pm-close pm-edit" aria-label={t('Редактировать профиль')} title={t('Редактировать профиль')} onClick={onProfile}>
            <Icon name="pencil" size={18} />
          </button>
        )}
        <Banner name={name} />
        {staged ? (
          <div className="mc-full">{full?.(sheetNickname)}</div>
        ) : sheet && extras && full ? (
          <div className="mc-full">{full(sheetNickname)}</div>
        ) : (
          body
        )}
      </div>
    </Modal>
  );
}
