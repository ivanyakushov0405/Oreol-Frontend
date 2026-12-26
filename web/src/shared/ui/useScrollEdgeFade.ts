import { useLayoutEffect, type RefObject } from 'react';

export const SCROLL_EDGE_FADE = 12;

export function useScrollEdgeFade(ref: RefObject<HTMLElement>, itemCount: number, enabled = true) {
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list || !enabled) return;
    const update = () => {
      list.style.setProperty('--fade-top', list.scrollTop > 1 ? `${SCROLL_EDGE_FADE}px` : '0px');
      list.style.setProperty('--fade-bottom', list.scrollHeight - list.clientHeight - list.scrollTop > 1 ? `${SCROLL_EDGE_FADE}px` : '0px');
    };
    update();
    list.addEventListener('scroll', update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(list);
    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', update);
      list.style.removeProperty('--fade-top');
      list.style.removeProperty('--fade-bottom');
    };
  }, [ref, itemCount, enabled]);
}
