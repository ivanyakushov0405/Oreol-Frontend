import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '../../shared/api';
import { Icon } from '../../shared/icons';
import { fileSize, handleOf, MENTION_ALL, MAX_FILE_MB, MAX_PHOTO_MB, MAX_PHOTOS, MAX_VIDEO_MB, PHOTO_TYPES, VIDEO_TYPES, type Attachment } from '../../shared/model';
import { Avatar } from '../../shared/ui/Avatar';
import { DisplayName } from '../members/Nick';
import { MENTION_EVENT } from './mentions';
import { MessageTimeoutClock } from './messageTimeout';
import { t } from '../../shared/i18n';
import { liftPointerDown, springPointerDown, springPress } from '../../shared/ui/press';
import { EmojiPicker } from './EmojiPicker';

const EMOJI_HOVER_MARGIN = 10;
const EMOJI_HOVER_OPEN_MS = 350;
const EMOJI_HOVER_CLOSE_MS = 250;

function inEmojiHoverArea(x: number, y: number, button: DOMRect, panel: DOMRect) {
  const left = panel.left - EMOJI_HOVER_MARGIN;
  const right = panel.right + EMOJI_HOVER_MARGIN;
  const bottom = panel.bottom + EMOJI_HOVER_MARGIN;
  if (y >= panel.top - EMOJI_HOVER_MARGIN && y <= bottom) return x >= left && x <= right;
  if (y <= bottom || y > button.bottom) return false;

  // Connect the lower corners so a straight path from any point on the button stays inside.
  const depth = (y - bottom) / (button.bottom - bottom);
  return x >= left + (button.left - left) * depth
    && x <= right + (button.right - right) * depth;
}

export function syncComposerHeight(el: HTMLElement) {
  const box = el.parentElement;
  if (!box) return;
  const height = `${el.offsetHeight}px`;
  if (box.style.getPropertyValue('--composer-h') === height) return;
  box.style.setProperty('--composer-h', height);
  box.dispatchEvent(new Event('oreol:composer-height'));
}

export function Composer({
  placeholder,
  onSend,
  onTyping,
  onEmojiPick,
  disabled,
  timeoutUntil,
  bar,
  seed,
  onCancel,
  onDraft,
  allowPhotos = true,
  onError,
  people,
  animateReturn = false,
}: {
  animateReturn?: boolean;
  people?: string[];
  placeholder: string;
  onSend: (text: string, photos: number[], input?: HTMLTextAreaElement) => boolean;
  allowPhotos?: boolean;
  onError?: (text: string) => void;
  onTyping?: () => void;
  onEmojiPick?: (emoji: string) => void;
  disabled?: boolean;
  timeoutUntil?: number;
  bar?: ReactNode;
  seed?: { key: number; text: string | null } | null;
  onCancel?: () => void;
  onDraft?: (text: string) => void;
}) {
  const [returning] = useState(animateReturn);
  const [text, setText] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const emojiButton = useRef<HTMLButtonElement>(null);
  const emojiPanel = useRef<HTMLDivElement>(null);
  const pendingEmojiHover = useRef<{ x: number; y: number; timer: number } | null>(null);
  const emojiCaret = useRef<number | null>(null);
  const emojiTouch = useRef(false);
  const emojiPanelId = useId();
  const [emojiMode, setEmojiMode] = useState<'hover' | 'keyboard' | 'touch' | null>(null);
  const emojiOpen = emojiMode !== null && !disabled;
  const cancelEmojiHover = () => {
    window.clearTimeout(pendingEmojiHover.current?.timer);
    pendingEmojiHover.current = null;
  };
  useEffect(() => () => window.clearTimeout(pendingEmojiHover.current?.timer), []);
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [mentionOff, setMentionOff] = useState<string | null>(null);
  const before = text.slice(0, caret);
  const at = /(^|\s)@([\p{L}\p{N}._]*)$/u.exec(before);
  const query = at ? at[2].toLowerCase() : null;
  const hits =
    emojiOpen || !people || query === null || mentionOff === before
      ? []
      : [
          ...people
            .filter((n) => {
              const h = handleOf(n).slice(1).toLowerCase();
              return h.startsWith(query) || n.toLowerCase().startsWith(query) || (query.length > 0 && h.includes(query));
            })
            .slice(0, 6),
          // @everyone / @here go last so nobody pings everyone instead of a person by accident.
          ...MENTION_ALL.filter((t) => t.slice(1).startsWith(query)),
        ];
  const sel = Math.min(pick, Math.max(0, hits.length - 1));
  const insertMention = (n: string) => {
    if (!at) return;
    const start = caret - at[2].length - 1;
    const tag = (n.startsWith('@') ? n : handleOf(n)) + ' ';
    const next = text.slice(0, start) + tag + text.slice(caret).replace(/^\s+/, '');
    setText(next);
    const pos = start + tag.length;
    setCaret(pos);
    setPick(0);
    const el = inputRef.current;
    if (el) {
      el.focus();
      requestAnimationFrame(() => el.setSelectionRange(pos, pos));
    }
  };
  const fileRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const pos = emojiCaret.current;
    if (pos === null) return;
    emojiCaret.current = null;
    inputRef.current?.setSelectionRange(pos, pos);
  });
  useEffect(() => {
    if (!emojiOpen) return;
    if (emojiMode === 'keyboard') emojiPanel.current?.querySelector('button')?.focus({ preventScroll: true });

    const inPicker = (target: EventTarget | null) =>
      target instanceof Node && (emojiButton.current?.contains(target) || emojiPanel.current?.contains(target));
    let closeTimer: number | undefined;
    const cancelClose = () => {
      window.clearTimeout(closeTimer);
      closeTimer = undefined;
    };
    const scheduleClose = () => {
      closeTimer ??= window.setTimeout(() => setEmojiMode(null), EMOJI_HOVER_CLOSE_MS);
    };
    const trackMouse = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      if (inPicker(e.target)) {
        cancelClose();
        return;
      }
      const button = emojiButton.current?.getBoundingClientRect();
      const panel = emojiPanel.current?.getBoundingClientRect();
      if (button && panel && inEmojiHoverArea(e.clientX, e.clientY, button, panel)) cancelClose();
      else scheduleClose();
    };
    const leaveWindow = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.relatedTarget === null) scheduleClose();
    };
    const onOutside = (e: Event) => {
      if (!inPicker(e.target)) setEmojiMode(null);
    };
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      if (emojiPanel.current?.contains(document.activeElement)) emojiButton.current?.focus({ preventScroll: true });
      setEmojiMode(null);
    };
    document.addEventListener('pointerdown', onOutside, true);
    if (emojiMode === 'hover') {
      window.addEventListener('pointermove', trackMouse, true);
      window.addEventListener('pointerout', leaveWindow, true);
    } else {
      document.addEventListener('focusin', onOutside);
    }
    window.addEventListener('keydown', onEscape, true);
    return () => {
      cancelClose();
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('focusin', onOutside);
      window.removeEventListener('pointermove', trackMouse, true);
      window.removeEventListener('pointerout', leaveWindow, true);
      window.removeEventListener('keydown', onEscape, true);
    };
  }, [emojiOpen, emojiMode]);
  const insertEmoji = (emoji: string) => {
    const el = inputRef.current;
    if (!el || el.disabled) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const prefix = text.slice(0, start);
    const suffix = text.slice(end);
    let inserted = emoji;
    if (/^\p{Regional_Indicator}/u.test(emoji)) {
      // Separate unpaired regional indicators so consecutive letters do not form a flag.
      const preceding = prefix.match(/\p{Regional_Indicator}+$/u)?.[0].length ?? 0;
      if (preceding % 4 === 2) inserted = '\u200b' + inserted;
      if (emoji.length === 2 && /^\p{Regional_Indicator}/u.test(suffix)) inserted += '\u200b';
    }
    const next = prefix + inserted + suffix;
    if (next.length > el.maxLength) return;
    const pos = start + inserted.length;
    emojiCaret.current = pos;
    setText(next);
    setCaret(pos);
    setPick(0);
    if (emojiMode !== 'hover') setEmojiMode(null);
    el.focus({ preventScroll: true });
    onEmojiPick?.(emoji);
    onTyping?.();
  };
  const [photos, setPhotos] = useState<Pending[]>([]);
  const photosRef = useRef(photos);
  photosRef.current = photos;
  // Chat closed: release previews and delete unsent uploads from the server.
  useEffect(
    () => () => {
      photosRef.current.forEach((p) => {
        URL.revokeObjectURL(p.preview);
        if (p.att) void api(`/api/attachments/${p.att.id}`, { method: 'DELETE' }).catch(() => undefined);
      });
    },
    [],
  );
  const addFiles = (files: File[]) => {
    if (!allowPhotos || !files.length) return;
    const room = MAX_PHOTOS - photosRef.current.length;
    const fresh: Pending[] = [];
    for (const file of files) {
      const video = VIDEO_TYPES.includes(file.type);
      // anything that is not a supported photo or video goes as a document
      const doc = !video && !PHOTO_TYPES.includes(file.type);
      const limit = doc ? MAX_FILE_MB : video ? MAX_VIDEO_MB : MAX_PHOTO_MB;
      if (file.size > limit * 1024 * 1024) {
        onError?.(t('«{0}» больше {1} МБ', { 0: file.name, 1: limit }));
        continue;
      }
      if (fresh.length >= room) {
        onError?.(t('В одном сообщении не больше {0} вложений', { 0: MAX_PHOTOS }));
        break;
      }
      const preview = doc ? '' : URL.createObjectURL(file);
      fresh.push({ key: `${Date.now()}-${Math.random()}`, preview, video, doc: doc ? { name: file.name, size: file.size } : undefined });
      const key = fresh[fresh.length - 1].key;
      // The browser reports video dimensions; the server uses them only if it cannot read the file header.
      (doc
        ? Promise.resolve(`/api/attachments?name=${encodeURIComponent(file.name)}`)
        : video
          ? videoSize(preview).then(([w, h]) => `/api/attachments?w=${w}&h=${h}`)
          : Promise.resolve('/api/attachments'))
        .then((url) => api<Attachment>(url, { body: file }))
        .then(
        (att) => {
          // The photo was removed from the composer while uploading: delete it on the server too.
          if (!photosRef.current.some((p) => p.key === key)) {
            void api(`/api/attachments/${att.id}`, { method: 'DELETE' }).catch(() => undefined);
            return;
          }
          setPhotos((list) => list.map((p) => (p.key === key ? { ...p, att } : p)));
        },
        (e: unknown) => {
          onError?.(e instanceof ApiError ? e.message : doc ? t('Не удалось загрузить файл') : video ? t('Не удалось загрузить видео') : t('Не удалось загрузить фото'));
          setPhotos((list) => {
            const gone = list.find((p) => p.key === key);
            if (gone) URL.revokeObjectURL(gone.preview);
            return list.filter((p) => p.key !== key);
          });
        },
      );
    }
    if (fresh.length) setPhotos((list) => [...list, ...fresh]);
    inputRef.current?.focus();
  };
  const removePhoto = (key: string) => {
    const p = photosRef.current.find((x) => x.key === key);
    if (!p) return;
    URL.revokeObjectURL(p.preview);
    if (p.att) void api(`/api/attachments/${p.att.id}`, { method: 'DELETE' }).catch(() => undefined);
    setPhotos((list) => list.filter((x) => x.key !== key));
  };
  const shownPhotos = allowPhotos ? photos : [];
  const uploading = shownPhotos.some((p) => !p.att);
  const showSend = !!text.trim() || shownPhotos.length > 0;
  const canSend = !uploading && showSend;
  useEffect(() => {
    onDraft?.(text);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!seed) return;
    // null keeps the text (replying does not erase the draft) and only focuses the field.
    if (seed.text !== null) setText(seed.text);
    const el = inputRef.current;
    if (el) {
      el.focus();
      requestAnimationFrame(() => el.setSelectionRange(el.value.length, el.value.length));
    }
  }, [seed?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = () => {
    if (disabled || !canSend) return;
    const ids = shownPhotos.map((p) => p.att!.id);
    if (!onSend(text, ids, inputRef.current ?? undefined)) return;
    cancelEmojiHover();
    setText('');
    setEmojiMode(null);
    if (ids.length) {
      shownPhotos.forEach((p) => URL.revokeObjectURL(p.preview));
      setPhotos([]);
    }
  };
  useEffect(() => {
    if (!people) return;
    const onMention = (e: Event) => {
      const tag = handleOf((e as CustomEvent<string>).detail) + ' ';
      setText((t) => (t && !/\s$/.test(t) ? t + ' ' : t) + tag);
      const el = inputRef.current;
      if (el) {
        el.focus();
        requestAnimationFrame(() => el.setSelectionRange(el.value.length, el.value.length));
      }
    };
    window.addEventListener(MENTION_EVENT, onMention);
    return () => window.removeEventListener(MENTION_EVENT, onMention);
  }, [people]);
  // Keep the list and floating controls in sync with the composer height.
  const formRef = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    if (formRef.current) syncComposerHeight(formRef.current);
  });
  useLayoutEffect(() => {
    const el = formRef.current;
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
  // The attachment strip scrolls sideways by wheel and mouse drag too (touch scrolls natively);
  // its edges fade only on the side where more is hidden.
  const strip = useRef<HTMLDivElement>(null);
  const hasStrip = shownPhotos.length > 0;
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const edges = () => {
      const max = el.scrollWidth - el.clientWidth;
      el.style.setProperty('--fade-l', el.scrollLeft > 1 ? '28px' : '0px');
      el.style.setProperty('--fade-r', el.scrollLeft < max - 1 ? '28px' : '0px');
    };
    const wheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    let drag: { id: number; x: number; left: number; moved: boolean } | null = null;
    let swallow = false;
    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      drag = { id: e.pointerId, x: e.clientX, left: el.scrollLeft, moved: false };
    };
    const move = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) < 4) return;
      if (!drag.moved) {
        drag.moved = true;
        el.setPointerCapture(e.pointerId);
        el.dataset.drag = '';
      }
      el.scrollLeft = drag.left - dx;
    };
    const up = () => {
      if (drag?.moved) {
        swallow = true;
        window.setTimeout(() => (swallow = false), 0);
      }
      drag = null;
      delete el.dataset.drag;
    };
    // a drag ends with a click on whatever is under it; that click must not remove an attachment
    const click = (e: MouseEvent) => swallow && (e.stopPropagation(), e.preventDefault());
    // previews are not dragged out: dropped back on the chat they would attach again
    const nodrag = (e: DragEvent) => e.preventDefault();
    const ro = new ResizeObserver(edges);
    ro.observe(el);
    for (const c of el.children) ro.observe(c);
    const mo = new MutationObserver(() => {
      for (const c of el.children) ro.observe(c);
      edges();
    });
    mo.observe(el, { childList: true });
    edges();
    el.addEventListener('scroll', edges, { passive: true });
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('click', click, true);
    el.addEventListener('dragstart', nodrag);
    return () => {
      ro.disconnect();
      mo.disconnect();
      el.removeEventListener('scroll', edges);
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('click', click, true);
      el.removeEventListener('dragstart', nodrag);
    };
  }, [hasStrip]);
  // Files dropped anywhere on the chat attach like the paperclip.
  const addLatest = useRef(addFiles);
  addLatest.current = addFiles;
  useEffect(() => {
    const area = formRef.current?.closest<HTMLElement>('.chat');
    if (!area || !allowPhotos) return;
    const files = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!files(e)) return;
      depth++;
      area.dataset.drop = '';
    };
    const leave = (e: DragEvent) => {
      if (!files(e)) return;
      if (--depth <= 0) (depth = 0, delete area.dataset.drop);
    };
    const over = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
    };
    const drop = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      depth = 0;
      delete area.dataset.drop;
      addLatest.current(Array.from(e.dataTransfer!.files));
      inputRef.current?.focus({ preventScroll: true });
    };
    area.addEventListener('dragenter', enter);
    area.addEventListener('dragleave', leave);
    area.addEventListener('dragover', over);
    area.addEventListener('drop', drop);
    return () => {
      area.removeEventListener('dragenter', enter);
      area.removeEventListener('dragleave', leave);
      area.removeEventListener('dragover', over);
      area.removeEventListener('drop', drop);
      delete area.dataset.drop;
    };
  }, [allowPhotos]);
  return (
    <form
      ref={formRef}
      className={returning ? 'composer composer-return' : 'composer'}
      data-emoji-open={emojiOpen ? '' : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <button
        type="button"
        className="round"
        title={allowPhotos ? t('Прикрепить фото, видео или файл') : disabled ? undefined : t('Вложения нельзя добавить при правке')}
        disabled={!allowPhotos || photos.length >= MAX_PHOTOS}
        onPointerDown={(e) => springPointerDown(e, e.currentTarget)}
        onClick={(e) => {
          if (e.detail === 0) springPress(e.currentTarget);
          fileRef.current?.click();
        }}
      >
        <Icon name="attach" />
      </button>
      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        disabled={!allowPhotos}
        onChange={(e) => {
          addFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      {!disabled && hits.length > 0 && (
        <div className="mention-pop" role="listbox" aria-label={t('Кого упомянуть')}>
          {hits.map((n, i) => (
            <button
              key={n}
              type="button"
              role="option"
              aria-selected={i === sel}
              className={'mention-opt' + (i === sel ? ' on' : '')}
              // Keep focus in the field so the phone keyboard stays open.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => insertMention(n)}
            >
              {n.startsWith('@') ? (
                <>
                  <span className="mo-all">
                    <Icon name="users" size={16} />
                  </span>
                  <span className="mo-name">{n === '@here' ? t('Все, кто в сети') : t('Все в чате')}</span>
                  <span className="mo-tag">{n}</span>
                </>
              ) : (
                <>
                  <Avatar name={n} size={28} />
                  <span className="mo-name">
                    <DisplayName name={n} />
                  </span>
                  <span className="mo-tag">{handleOf(n)}</span>
                </>
              )}
            </button>
          ))}
        </div>
      )}
      <div className={'field' + (bar || shownPhotos.length ? ' has-bar' : '')}
        onPointerDown={(e) => {
          if (disabled || (e.target as Element).closest('button, .composer-bar, .composer-photos')) return;
          liftPointerDown(e.nativeEvent, e.currentTarget);
        }}
        onClick={(e) => {
          if ((e.target as Element).closest('textarea, button, .composer-bar, .composer-photos')) return;
          const el = inputRef.current;
          if (!el || el.disabled) return;
          const end = el.value.length;
          el.focus({ preventScroll: true });
          el.setSelectionRange(end, end);
          setCaret(end);
        }}>
        {bar}
        {shownPhotos.length > 0 && (
          <div className="composer-photos" ref={strip}>
            {shownPhotos.map((p) => (
              <div className={'cp-item' + (p.att ? '' : ' loading') + (p.doc ? ' cp-doc' : '')} key={p.key} title={p.doc?.name}>
                {p.doc ? (
                  <span className="cp-doc-body">
                    <Icon name="file" size={20} />
                    <span className="cp-doc-name">{p.doc.name}</span>
                    <span className="cp-doc-size">{fileSize(p.doc.size)}</span>
                  </span>
                ) : p.video ? (
                  <video src={p.preview} muted playsInline preload="metadata" />
                ) : (
                  <img src={p.preview} alt="" />
                )}
                {p.video && <span className="cp-video"><Icon name="play" size={12} /></span>}
                {!p.att && <span className="cp-spin" aria-label={t('Загружается')} />}
                <button type="button" className="cp-remove" title={t('Убрать вложение')} onClick={() => removePhoto(p.key)}>
                  <Icon name="close" size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="composer-text">
          {timeoutUntil ? <MessageTimeoutClock key={timeoutUntil} until={timeoutUntil} />
            : <div className="composer-text-measure" aria-hidden="true">{text}{(!text || text.endsWith('\n')) && '\u200b'}</div>}
          <textarea
            hidden={!!timeoutUntil}
            rows={1}
            ref={inputRef}
            value={text}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (hits.length) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  setPick((sel + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length);
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  insertMention(hits[sel]);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setMentionOff(before);
                  return;
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
              if (e.key === 'Escape' && onCancel) {
                e.preventDefault();
                onCancel();
                setText('');
              }
            }}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'));
              if (files.length && allowPhotos) {
                e.preventDefault();
                addFiles(files);
              }
            }}
            placeholder={shownPhotos.length ? t('Подпись') : placeholder}
            disabled={disabled}
            maxLength={2000}
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart ?? e.target.value.length);
              setPick(0);
              onTyping?.();
            }}
          />
        </div>
        <button
          ref={emojiButton}
          type="button"
          className="icon-btn composer-emoji"
          title={t('Смайлик')}
          aria-label={t('Смайлик')}
          aria-expanded={emojiOpen}
          aria-controls={emojiOpen ? emojiPanelId : undefined}
          disabled={disabled}
          onPointerMove={(e) => {
            if (e.pointerType !== 'mouse' || e.buttons || disabled || emojiMode) return;
            const { clientX: x, clientY: y, currentTarget: button } = e;
            const pending = pendingEmojiHover.current;
            if (pending) {
              pending.x = x;
              pending.y = y;
              return;
            }
            // Layout shifts can move the button under a stationary mouse after sending.
            const timer = window.setTimeout(() => {
              const pointer = pendingEmojiHover.current;
              pendingEmojiHover.current = null;
              if (pointer && !button.disabled && button.contains(document.elementFromPoint(pointer.x, pointer.y))) {
                setEmojiMode((mode) => mode ?? 'hover');
              }
            }, EMOJI_HOVER_OPEN_MS);
            pendingEmojiHover.current = { x, y, timer };
          }}
          onPointerLeave={cancelEmojiHover}
          onPointerCancel={cancelEmojiHover}
          onPointerDown={(e) => {
            cancelEmojiHover();
            emojiTouch.current = e.pointerType === 'touch';
            e.preventDefault();
          }}
          onClick={(e) => {
            cancelEmojiHover();
            if (e.detail === 0) setEmojiMode((mode) => mode === 'keyboard' ? null : 'keyboard');
            else if (emojiTouch.current) setEmojiMode((mode) => mode === 'touch' ? null : 'touch');
            else setEmojiMode((mode) => mode ?? 'hover');
          }}
        >
          <Icon name="smile" />
        </button>
        <button
          type="submit"
          className={'send-btn' + (showSend ? ' show' : '')}
          onPointerDown={(e) => { if (document.activeElement === inputRef.current) e.preventDefault(); }}
          title={uploading ? t('Фото ещё загружаются') : t('Отправить')}
          disabled={disabled || !canSend}
          tabIndex={canSend ? 0 : -1}
        >
          <Icon name="send" size={18} />
        </button>
      </div>
      {emojiOpen && (
        <div ref={emojiPanel} id={emojiPanelId} className="composer-emoji-zone" role="group" aria-label={t('Выбор смайлика')}>
          <div className="composer-emoji-pop">
            <EmojiPicker onPick={insertEmoji} preserveFocus />
          </div>
        </div>
      )}
    </form>
  );
}

interface Pending {
  key: string;
  preview: string;
  att?: Attachment;
  video?: boolean;
  doc?: { name: string; size: number };
}

function videoSize(src: string): Promise<[number, number]> {
  return new Promise((done) => {
    const v = document.createElement('video');
    const fin = (r: [number, number]) => {
      window.clearTimeout(t);
      v.removeAttribute('src');
      v.load();
      done(r);
    };
    const t = window.setTimeout(() => fin([16, 9]), 4000);
    v.preload = 'metadata';
    v.muted = true;
    v.onloadedmetadata = () => fin(v.videoWidth && v.videoHeight ? [v.videoWidth, v.videoHeight] : [16, 9]);
    v.onerror = () => fin([16, 9]);
    v.src = src;
  });
}
