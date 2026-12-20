import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { AppState } from '../../app/useAppState';
import { api, ApiError } from '../../shared/api';
import { Icon } from '../../shared/icons';
import { t } from '../../shared/i18n';
import { localizeServer, SERVER_UPDATED, type Category, type Channel, type Server } from '../../shared/model';
import { Dialog } from '../../shared/ui/Dialog';
import { HoldButton } from '../../shared/ui/HoldButton';
import { channelGroups } from '../servers/ChannelList';
import { CreateChannelDialog, DeleteChannelDialog, RenameChannelDialog } from '../servers/CreateChannel';

type Item = { type: 'cat'; cat: Category } | { type: 'ch'; ch: Channel };
const keyOf = (it: Item) => (it.type === 'cat' ? `cat:${it.cat.id}` : `ch:${it.ch.room}`);

const categoryOf = (item?: Item) => item?.type === 'cat' ? item.cat.id : item?.ch.category ?? null;
const isRoot = (item: Item) => item.type === 'cat' || item.ch.category == null;
const rootKey = (item: Item) => item.type === 'cat' ? `cat:${item.cat.id}` : `ch:${item.ch.id}`;

function itemsOf(server: Server): Item[] {
  return channelGroups(server).flatMap(({ cat, channels }): Item[] => [
    ...(cat ? [{ type: 'cat' as const, cat }] : []),
    ...channels.map((ch): Item => ({ type: 'ch', ch })),
  ]);
}

function serverFrom(server: Server, items: Item[]): Server {
  const channels: Channel[] = [];
  const categories: Category[] = [];
  for (const item of items) {
    if (item.type === 'cat') categories.push(item.cat);
    else channels.push(item.ch);
  }
  return { ...server, categories, channels, rootOrder: items.filter(isRoot).map(rootKey) };
}

const HOLD_MS = 260;
const SLOP = 6;

function DragHandle({ onPointerDown }: { onPointerDown: (event: React.PointerEvent<HTMLSpanElement>) => void }) {
  return (
    <span className="ch-drag-handle" title={t('Перетащить')} onPointerDown={onPointerDown}>
      <Icon name="grip" size={16} />
    </span>
  );
}

function drawCategoryLines(layer: HTMLDivElement, items: Item[], bottoms: number[], carried?: Item) {
  const lines: HTMLDivElement[] = [];
  let line: HTMLDivElement | undefined;
  let carriedLine: HTMLDivElement | undefined;
  let top = 0;
  items.forEach((item, i) => {
    if (item.type === 'cat') {
      line = document.createElement('div');
      if (item === carried) {
        carriedLine = line;
        line.className = 'ch-carried-line';
      }
      lines.push(line);
      top = bottoms[i];
      line.style.top = `${top}px`;
    } else if (item.ch.category == null) {
      line = undefined;
    } else if (line) {
      line.style.height = `${bottoms[i] - top + 5}px`;
    }
  });
  layer.replaceChildren(...lines);
  return carriedLine;
}

/**
 * Drag a row: a mouse picks it up as soon as it moves, a finger after a hold (a quick swipe is a scroll). The row
 * follows the pointer while the other rows part where it lands; the order changes on release. A category takes its
 * channels along and lands only between categories.
 */
function useHoldDrag(items: Item[], onDrop: (next: Item[]) => void) {
  const listRef = useRef<HTMLDivElement>(null);
  const linesRef = useRef<HTMLDivElement>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const cleanup = useRef<() => void>(() => {});
  useEffect(() => () => cleanup.current(), []);
  useLayoutEffect(() => {
    if (dragKey) return;
    const list = listRef.current;
    const layer = linesRef.current;
    if (!list || !layer) return;
    const measure = () => {
      const top = list.getBoundingClientRect().top;
      const bottoms = Array.from(list.querySelectorAll('[data-drag-row]'), (row) => row.getBoundingClientRect().bottom - top);
      drawCategoryLines(layer, items, bottoms);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [items, dragKey]);

  const onPointerDown = (e: React.PointerEvent<HTMLElement>, index: number) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    const mouse = e.pointerType === 'mouse';
    // Keeps the browser from starting a text selection or its own drag, which would take the pointer away.
    if (mouse) e.preventDefault();
    const id = e.pointerId;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const handle = e.currentTarget;
    let x = x0;
    let y = y0;
    let grabY = y0;
    let started = false;
    let target = -1;
    const item = items[index];
    let end = index + 1;
    if (item.type === 'cat') {
      while (end < items.length && !isRoot(items[end])) end++;
    }
    let dropCategory = item.type === 'ch' ? item.ch.category ?? null : null;
    const atSlot = (slot: number) => slot > index ? slot - (end - index) : slot;
    const remaining = [...items.slice(0, index), ...items.slice(end)];
    const landed = () => item.type === 'ch' ? { ...item, ch: { ...item.ch, category: dropCategory } } : item;
    let rows: HTMLElement[] = [];
    let rects: DOMRect[] = [];
    let listTop = 0;
    let carriedLine: HTMLDivElement | undefined;
    let carriedBackground: HTMLDivElement | undefined;

    const place = () => {
      const moving = rows.slice(index, end);
      const minShift = rects[0].top - rects[index].top;
      const maxShift = rects[rects.length - 1].bottom - rects[end - 1].bottom;
      const movingShift = Math.min(maxShift, Math.max(minShift, y - grabY));
      moving.forEach((r) => (r.style.transform = movingShift ? `translateY(${movingShift}px)` : ''));
      if (carriedBackground) carriedBackground.style.transform = `translateY(${movingShift}px)`;
      // Slots: before item i (for categories only before another category) or at the very end.
      const slots: { at: number; y: number }[] = [];
      for (let i = 0; i <= items.length; i++) {
        if (i > index && i < end) continue;
        if (item.type === 'cat' && remaining[atSlot(i)] && !isRoot(remaining[atSlot(i)])) continue;
        const yy = i === items.length ? rects[items.length - 1].bottom + 4 : rects[i].top - 4;
        slots.push({ at: i, y: yy });
      }
      let best = slots[0];
      for (const s of slots) if (Math.abs(s.y - y) < Math.abs(best.y - y)) best = s;
      const at = atSlot(best.at);
      const next = remaining[at];
      const previous = remaining[at - 1];
      const category = next && !isRoot(next) ? categoryOf(next) :
        x - x0 > 12 || (item.type === 'ch' && item.ch.category != null && x - x0 >= -12 && at === index)
          ? categoryOf(previous) : null;
      if (target === best.at && (item.type === 'cat' || dropCategory === category)) {
        if (carriedLine) carriedLine.style.transform = `translateY(${movingShift}px)`;
        return;
      }
      target = best.at;
      if (item.type === 'ch') {
        dropCategory = category;
        rows[index].dataset.dropIndent = category == null ? 'flat' : 'nested';
      }
      // The landing spot is shown by the other rows parting by the carried block's height, margin included.
      const count = end - index;
      const last = rows[end - 1];
      const span = rects[end - 1].bottom - rects[index].top + (parseFloat(getComputedStyle(last).marginBottom) || 0);
      const gapTop = at <= index ? rects[at].top : (rects[target]?.top ??
        rects[rows.length - 1].bottom + (parseFloat(getComputedStyle(rows[rows.length - 1]).marginBottom) || 0)) - span;
      const order = rows.map((_, j) => j);
      order.splice(at, 0, ...order.splice(index, count));
      const bottoms = rects.map((rect) => rect.bottom - listTop);
      rows.forEach((r, j) => {
        if (j >= index && j < end) {
          if (item.type === 'ch') bottoms[j] += gapTop - rects[index].top;
          return;
        }
        const rest = j < index ? j : j - count;
        let shift = 0;
        if (j < index && rest >= at) shift = span;
        else if (j >= end && rest < at) shift = -span;
        r.style.transform = shift ? `translateY(${shift}px)` : '';
        bottoms[j] += shift;
      });
      if (linesRef.current) {
        carriedLine = drawCategoryLines(linesRef.current, order.map((j) => j === index ? landed() : items[j]), order.map((j) => bottoms[j]), item);
        if (carriedLine) carriedLine.style.transform = `translateY(${movingShift}px)`;
      }
    };
    const trackTouch = (ev: TouchEvent) => {
      const touch = ev.touches[0];
      if (ev.touches.length !== 1 || !(touch.target instanceof Node) || !handle.contains(touch.target)) {
        finish(false);
        return;
      }
      if (started) {
        if (ev.cancelable) ev.preventDefault();
      } else if (Math.hypot(touch.clientX - x0, touch.clientY - y0) > SLOP) {
        finish(false);
      }
    };
    const start = () => {
      if (listRef.current?.closest('[data-swiping]')) return finish(false);
      started = true;
      grabY = y;
      const list = listRef.current!;
      rows = Array.from(list.querySelectorAll<HTMLElement>('[data-drag-row]'));
      rects = rows.map((r) => r.getBoundingClientRect());
      listTop = list.getBoundingClientRect().top;
      rows.slice(index, end).forEach((r) => r.classList.add('ch-dragging'));
      if (item.type === 'cat') {
        carriedBackground = document.createElement('div');
        carriedBackground.className = 'ch-carried-background';
        carriedBackground.setAttribute('aria-hidden', 'true');
        carriedBackground.style.top = `${rects[index].top - listTop}px`;
        const bottomInset = end > index + 1 ? 10 : 0;
        carriedBackground.style.height = `${rects[end - 1].bottom - rects[index].top + bottomInset}px`;
        list.prepend(carriedBackground);
        rows.slice(index, end).forEach((row) => row.classList.add('ch-dragging-group'));
        if (linesRef.current) {
          carriedLine = drawCategoryLines(linesRef.current, items, rects.map((rect) => rect.bottom - listTop), item);
        }
      }
      document.documentElement.classList.add('ch-grabbing');
      setDragKey(keyOf(item));
      navigator.vibrate?.(8);
    };
    const timer = mouse ? 0 : window.setTimeout(start, HOLD_MS);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      x = ev.clientX;
      y = ev.clientY;
      if (!started) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) <= SLOP) return;
        // A finger that moved before the hold finished is scrolling, not reordering.
        if (!mouse) return finish(false);
        start();
        return;
      }
      if (target < 0 && y === grabY) return;
      place();
    };
    const finish = (drop: boolean) => {
      window.clearTimeout(timer);
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', cancel);
      document.removeEventListener('touchmove', trackTouch, true);
      const categoryChanged = item.type === 'ch' && (item.ch.category ?? null) !== dropCategory;
      const commit = drop && started && target >= 0 && (atSlot(target) !== index || categoryChanged);
      const positions = commit ? rows.map((row) => row.getBoundingClientRect()) : [];
      // Drop the parting transition before the rows return, otherwise they would slide back under the new order.
      listRef.current?.classList.remove('is-dragging');
      carriedBackground?.remove();
      rows.forEach((r) => {
        r.style.transform = '';
        delete r.dataset.dropIndent;
        r.classList.remove('ch-dragging', 'ch-dragging-group');
      });
      document.documentElement.classList.remove('ch-grabbing');
      cleanup.current = () => {};
      if (!commit) {
        setDragKey(null);
        return;
      }
      const moving = [landed(), ...items.slice(index + 1, end)];
      const at = atSlot(target);
      flushSync(() => {
        setDragKey(null);
        onDrop([...remaining.slice(0, at), ...moving, ...remaining.slice(at)]);
      });
      const settled = rows.map((row) => row.getBoundingClientRect());
      rows.forEach((row, i) => {
        if (!row.isConnected) return;
        const x = positions[i].left - settled[i].left;
        const y = positions[i].top - settled[i].top;
        if (x || y) row.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }],
          { duration: 160, easing: 'cubic-bezier(.2, .8, .2, 1)' });
      });
    };
    const up = (ev: PointerEvent) => ev.pointerId === id && finish(true);
    const cancel = (ev: PointerEvent) => ev.pointerId === id && finish(false);
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', cancel);
    if (!mouse) document.addEventListener('touchmove', trackTouch, { capture: true, passive: false });
    cleanup.current = () => finish(false);
  };
  return { listRef, linesRef, dragKey, onPointerDown };
}

function CategoryDialog({ app, cat, onClose }: { app: AppState; cat?: Category; onClose: () => void }) {
  const [name, setName] = useState(cat?.name ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const clean = name.trim();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clean || busy) return;
    if (cat && clean === cat.name) return onClose();
    setBusy(true);
    setError('');
    const base = `/api/servers/${encodeURIComponent(app.server.id)}/categories`;
    try {
      const r = await api<{ server: Server }>(cat ? `${base}/${cat.id}` : base, { method: cat ? 'PATCH' : 'POST', body: { name: clean } });
      window.dispatchEvent(new CustomEvent<Server>(SERVER_UPDATED, { detail: r.server }));
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.fields.name || err.message : t('Не удалось сохранить категорию'));
      setBusy(false);
    }
  };
  return (
    <Dialog title={cat ? t('Настройки категории') : t('Создать категорию')} onClose={onClose}>
      <form className="dialog-form" onSubmit={submit}>
        <label className="acc-input">
          <span className="field-label">{t('Название категории')}</span>
          <input className="input ch-category-name" autoFocus value={name} maxLength={32} placeholder={t('Новая категория')} onChange={(e) => (setName(e.target.value), setError(''))} />
          {error && <span className="field-hint error">{error}</span>}
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {t('Отмена')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !clean}>
            {cat ? t('Сохранить') : t('Создать')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function DeleteCategoryDialog({ app, cat, onClose }: { app: AppState; cat: Category; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const remove = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api<{ server: Server }>(`/api/servers/${encodeURIComponent(app.server.id)}/categories/${cat.id}`, { method: 'DELETE' });
      window.dispatchEvent(new CustomEvent<Server>(SERVER_UPDATED, { detail: r.server }));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Не удалось удалить категорию'));
      setBusy(false);
    }
  };
  return (
    <Dialog title={t('Удалить категорию «{0}»?', { 0: cat.name })} onClose={onClose}>
      <div className="dialog-form">
        <p className="hint" style={{ margin: 0 }}>
          {t('Каналы из неё останутся и переедут в начало списка, без категории.')}
        </p>
        {error && <p className="field-hint error">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {t('Отмена')}
          </button>
          <HoldButton onDone={remove} disabled={busy}>
            <Icon name="trash" size={20} />
            {t('Удалить категорию')}
          </HoldButton>
        </div>
      </div>
    </Dialog>
  );
}

type DialogState =
  | { kind: 'create-channel' }
  | { kind: 'create-category' }
  | { kind: 'rename' | 'delete'; channel: Channel }
  | { kind: 'rename-category' | 'delete-category'; cat: Category }
  | null;

export function ChannelsSettings({ app }: { app: AppState }) {
  const [dialog, setDialog] = useState<DialogState>(null);
  const close = () => setDialog(null);
  const server = app.server;
  const items = itemsOf(server);
  const save = async (next: Item[]) => {
    const local = serverFrom(server, next);
    // Shown at once; the server's answer (or a fresh list if someone changed the channels meanwhile) replaces it.
    window.dispatchEvent(new CustomEvent<Server>(SERVER_UPDATED, { detail: local }));
    try {
      const r = await api<{ server: Server }>(`/api/servers/${encodeURIComponent(server.id)}/layout`, {
        method: 'PUT',
        body: { rootOrder: local.rootOrder, categories: local.categories.map((g) => g.id), channels: local.channels.map((c) => ({ id: c.id, category: c.category ?? null })) },
      });
      window.dispatchEvent(new CustomEvent<Server>(SERVER_UPDATED, { detail: r.server }));
    } catch (err) {
      app.notify(err instanceof Error ? err.message : t('Не удалось сохранить порядок'), 'error');
      const r = await api<{ servers: Server[] }>('/api/servers').catch(() => null);
      const fresh = r?.servers.find((s) => s.id === server.id);
      if (fresh) window.dispatchEvent(new CustomEvent<Server>(SERVER_UPDATED, { detail: localizeServer(fresh) }));
    }
  };
  const drag = useHoldDrag(items, (next) => void save(next));
  return (
    <div className="card ch-settings-card">
      <div className="row-between ch-set-head">
        <div>
          <h3>{t('Каналы: ')}{server.channels.length}</h3>
          <p className="hint" style={{ margin: 0 }}>
            {t('Зажмите канал или категорию и перетащите, чтобы поменять порядок')}
          </p>
        </div>
        <div className="row ch-set-actions">
          <button type="button" className="btn btn-secondary" onClick={() => setDialog({ kind: 'create-category' })}>
            <Icon name="plus" size={20} />
            {t('Категория')}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setDialog({ kind: 'create-channel' })}>
            <Icon name="plus" size={20} />
            {t('Создать канал')}
          </button>
        </div>
      </div>
      <div className={'ch-set-list' + (drag.dragKey ? ' is-dragging' : '')} ref={drag.listRef}>
        <div className="ch-category-lines" ref={drag.linesRef} aria-hidden="true" />
        {items.map((it, i) =>
          it.type === 'cat' ? (
            <div key={keyOf(it)} className="ch-cat-row" data-drag-row>
              <DragHandle onPointerDown={(e) => drag.onPointerDown(e, i)} />
              <span className="grow ch-row-name">{it.cat.name}</span>
              <button type="button" className="icon-btn" title={t('Настроить')} aria-label={t('Настроить')} onClick={() => setDialog({ kind: 'rename-category', cat: it.cat })}>
                <Icon name="gear" size={18} />
              </button>
              <button type="button" className="icon-btn danger" title={t('Удалить')} aria-label={t('Удалить')} onClick={() => setDialog({ kind: 'delete-category', cat: it.cat })}>
                <Icon name="trash" size={18} />
              </button>
            </div>
          ) : (
            <div key={keyOf(it)} className={'list-row ch-row' + (it.ch.category != null ? ' in-cat' : '')} data-drag-row>
              <DragHandle onPointerDown={(e) => drag.onPointerDown(e, i)} />
              <Icon name={it.ch.welcome ? 'user-plus' : it.ch.kind === 'voice' ? 'voice' : 'chats'} size={18} />
              <span className="grow ch-row-name">{it.ch.name}</span>
              <span className="ch-row-kind">{it.ch.welcome ? t('Вступления') : it.ch.base ? t('Основной') : it.ch.kind === 'voice' ? t('Голосовой') : t('Текстовый')}</span>
              <button type="button" className="icon-btn" title={t('Настроить')} aria-label={t('Настроить')} onClick={() => setDialog({ kind: 'rename', channel: it.ch })}>
                <Icon name="gear" size={18} />
              </button>
              <button
                type="button"
                className="icon-btn danger"
                title={it.ch.base ? t('Основной канал нельзя удалить') : t('Удалить')}
                aria-label={t('Удалить')}
                disabled={it.ch.base}
                onClick={() => setDialog({ kind: 'delete', channel: it.ch })}
              >
                <Icon name="trash" size={18} />
              </button>
            </div>
          ),
        )}
      </div>
      {dialog?.kind === 'create-channel' && <CreateChannelDialog server={server} onClose={close} />}
      {dialog?.kind === 'create-category' && <CategoryDialog app={app} onClose={close} />}
      {dialog?.kind === 'rename' && <RenameChannelDialog server={server} channel={dialog.channel} onClose={close} />}
      {dialog?.kind === 'delete' && <DeleteChannelDialog server={server} channel={dialog.channel} onClose={close} />}
      {dialog?.kind === 'rename-category' && <CategoryDialog app={app} cat={dialog.cat} onClose={close} />}
      {dialog?.kind === 'delete-category' && <DeleteCategoryDialog app={app} cat={dialog.cat} onClose={close} />}
    </div>
  );
}
