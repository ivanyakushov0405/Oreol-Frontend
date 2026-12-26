import { useEffect, type RefObject } from 'react';

const EDGE = 44;

export function directRowOwnsSwipe(target: Element, x: number) {
  const row = target.closest<HTMLElement>('.direct-swipe-row');
  if (!row) return false;
  if (row.hasAttribute('data-row-open') || target.closest('.direct-swipe-actions')) return true;
  const right = row.getBoundingClientRect().right;
  return x >= right - EDGE && x <= right;
}

export function useDirectRowSwipe(list: RefObject<HTMLElement>, mobile: boolean) {
  useEffect(() => {
    const element = list.current;
    if (!element || !mobile) return;
    let open: HTMLElement | null = null;
    let gesture: { row: HTMLElement; serverRow: Element | null; id: number; x: number; y: number; initial: number; width: number; radius: number; distance: number; active: boolean } | null = null;
    let swallow = false;
    let lastTouch: { x: number; y: number } | null = null;
    const closing = new Map<HTMLElement, number>();

    const paint = (row: HTMLElement, distance: number, width: number, radius: number) => {
      row.style.setProperty('--direct-swipe-distance', `${distance}px`);
      row.style.setProperty('--direct-swipe-radius', `${Math.min(radius, radius * distance / width)}px`);
      row.style.setProperty('--direct-swipe-progress', String(distance / width));
    };

    const settle = (row: HTMLElement, shown: boolean) => {
      window.clearTimeout(closing.get(row));
      closing.delete(row);
      delete row.dataset.rowDragging;
      const width = row.querySelector<HTMLElement>('.direct-swipe-actions')?.offsetWidth ?? 0;
      if (shown && width) {
        if (open && open !== row) settle(open, false);
        open = row;
        row.dataset.rowOpen = '';
        row.dataset.rowMoving = '';
        paint(row, width, width, row.offsetHeight / 2);
      } else {
        if (open === row) open = null;
        delete row.dataset.rowOpen;
        paint(row, 0, width || 1, row.offsetHeight / 2);
        closing.set(row, window.setTimeout(() => {
          delete row.dataset.rowMoving;
          row.style.removeProperty('--direct-swipe-distance');
          row.style.removeProperty('--direct-swipe-radius');
          row.style.removeProperty('--direct-swipe-progress');
          closing.delete(row);
        }, 280));
      }
    };

    const down = (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0) return;
      swallow = false;
      const target = e.target as Element;
      const row = target.closest<HTMLElement>('.direct-swipe-row');
      if (!row || target.closest('.direct-swipe-actions') || !directRowOwnsSwipe(target, e.clientX)) return;
      const width = row.querySelector<HTMLElement>('.direct-swipe-actions')?.offsetWidth ?? 0;
      if (!width) return;
      const initial = parseFloat(row.style.getPropertyValue('--direct-swipe-distance')) || 0;
      gesture = { row, serverRow: target.closest('.server-list-row'), id: e.pointerId, x: e.clientX, y: e.clientY, initial, width, radius: row.offsetHeight / 2, distance: initial, active: false };
    };

    const move = (e: PointerEvent) => {
      const g = gesture;
      if (!g || g.id !== e.pointerId) return;
      if (!g.active && (g.serverRow?.hasAttribute('data-server-lifted') || g.row.parentElement?.hasAttribute('data-server-folding'))) {
        gesture = null;
        return;
      }
      const dx = e.clientX - g.x;
      const dy = e.clientY - g.y;
      if (!g.active) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
          gesture = null;
          if (open === g.row) settle(g.row, false);
          return;
        }
        if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.25 || (dx > 0 && g.initial === 0)) return;
        g.active = true;
        if (open && open !== g.row) settle(open, false);
        window.clearTimeout(closing.get(g.row));
        closing.delete(g.row);
        g.row.dataset.rowDragging = '';
        g.row.dataset.rowMoving = '';
        try { g.row.setPointerCapture(e.pointerId); } catch { /* The pointer may have already ended. */ }
      }
      if (e.cancelable) e.preventDefault();
      g.distance = Math.max(0, Math.min(g.width, g.initial - dx));
      paint(g.row, g.distance, g.width, g.radius);
    };

    const finish = (cancelled: boolean) => {
      const g = gesture;
      gesture = null;
      if (!g?.active) return;
      swallow = true;
      settle(g.row, !cancelled && (g.initial > 0 ? g.distance > g.width * .7 : g.distance > g.width * .25));
    };
    const up = (e: PointerEvent) => { if (gesture?.id === e.pointerId) finish(false); };
    const cancel = (e: PointerEvent) => { if (gesture?.id === e.pointerId) finish(true); };
    const click = (e: MouseEvent) => {
      const target = e.target as Element;
      if (swallow || (open?.contains(target) && !target.closest('.direct-swipe-actions'))) {
        e.preventDefault();
        e.stopPropagation();
        if (!swallow && open) settle(open, false);
        swallow = false;
      } else if (open && target.closest('.direct-swipe-actions')) settle(open, false);
    };
    const outside = (e: PointerEvent) => { if (open && !open.contains(e.target as Node)) settle(open, false); };
    const scroll = () => { if (open && !gesture?.active) settle(open, false); };
    const tstart = (e: TouchEvent) => {
      const t = e.touches[0];
      lastTouch = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY } : null;
    };
    const tmove = (e: TouchEvent) => {
      if (!gesture || !lastTouch || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - lastTouch.x;
      const dy = e.touches[0].clientY - lastTouch.y;
      if ((gesture.active || (Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy) * 1.3 && (dx < 0 || gesture.initial > 0))) && e.cancelable) e.preventDefault();
    };
    const tend = (e: TouchEvent) => { if (!e.touches.length) finish(e.type === 'touchcancel'); };

    element.addEventListener('pointerdown', down);
    element.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    element.addEventListener('click', click, true);
    element.addEventListener('touchstart', tstart, { passive: true });
    element.addEventListener('touchmove', tmove, { passive: false });
    element.addEventListener('scroll', scroll, { passive: true });
    window.addEventListener('touchend', tend, { passive: true });
    window.addEventListener('touchcancel', tend, { passive: true });
    document.addEventListener('pointerdown', outside, true);
    return () => {
      element.removeEventListener('pointerdown', down);
      element.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      element.removeEventListener('click', click, true);
      element.removeEventListener('touchstart', tstart);
      element.removeEventListener('touchmove', tmove);
      element.removeEventListener('scroll', scroll);
      window.removeEventListener('touchend', tend);
      window.removeEventListener('touchcancel', tend);
      document.removeEventListener('pointerdown', outside, true);
      for (const timer of closing.values()) window.clearTimeout(timer);
      for (const row of element.querySelectorAll<HTMLElement>('.direct-swipe-row')) {
        delete row.dataset.rowOpen;
        delete row.dataset.rowDragging;
        delete row.dataset.rowMoving;
        row.style.removeProperty('--direct-swipe-distance');
        row.style.removeProperty('--direct-swipe-radius');
        row.style.removeProperty('--direct-swipe-progress');
      }
    };
  }, [list, mobile]);
}
