import { useLayoutEffect, useRef, type PointerEvent } from 'react';
import type { ServerRole } from '../../shared/model';

type Drag = {
  pointer: number;
  startY: number;
  from: number;
  to: number;
  rows: HTMLElement[];
  tops: number[];
  centers: number[];
};

export function useRoleDrag(roles: ServerRole[], onDrop: (from: number, to: number) => void) {
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);

  const reset = () => {
    if (!drag.current) return;
    for (const row of drag.current.rows) {
      row.style.transform = '';
      row.classList.remove('role-carried');
    }
    list.current?.classList.remove('role-dragging');
    drag.current = null;
  };
  useLayoutEffect(() => reset, [roles]);

  const start = (event: PointerEvent<HTMLButtonElement>, index: number) => {
    if (event.button !== 0 || !event.isPrimary || drag.current || !list.current) return;
    const rows = Array.from(list.current.querySelectorAll<HTMLElement>('[data-role-row]'));
    const rects = rows.map((row) => row.getBoundingClientRect());
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointer: event.pointerId,
      startY: event.clientY,
      from: index,
      to: index,
      rows,
      tops: rects.map((rect) => rect.top),
      centers: rects.map((rect) => (rect.top + rect.bottom) / 2),
    };
    list.current.classList.add('role-dragging');
    rows[index].classList.add('role-carried');
  };

  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const state = drag.current;
    if (!state || state.pointer !== event.pointerId) return;
    const { rows, from, tops, centers, startY } = state;
    const delta = Math.min(tops[rows.length - 1] - tops[from], Math.max(tops[0] - tops[from], event.clientY - startY));
    const center = centers[from] + delta;
    let to = from;
    while (to > 0 && center < (centers[to] + centers[to - 1]) / 2) to--;
    while (to < rows.length - 1 && center > (centers[to] + centers[to + 1]) / 2) to++;

    rows[from].style.transform = `translateY(${delta}px)`;
    if (to === state.to) return;
    state.to = to;
    rows.forEach((row, i) => {
      if (i === from) return;
      const slot = from < i && i <= to ? i - 1 : to <= i && i < from ? i + 1 : i;
      row.style.transform = slot === i ? '' : `translateY(${tops[slot] - tops[i]}px)`;
    });
  };

  const finish = (event: PointerEvent<HTMLButtonElement>, drop: boolean) => {
    const state = drag.current;
    if (!state || state.pointer !== event.pointerId) return;
    reset();
    if (drop && state.from !== state.to) onDrop(state.from, state.to);
  };

  return { list, start, move, finish };
}
