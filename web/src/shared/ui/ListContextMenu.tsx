import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export function ListContextMenu({ x, y, anchor, label, close, children }: {
  x: number;
  y: number;
  anchor?: DOMRect;
  label?: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const armed = useRef(!anchor);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const position = () => {
      const { offsetWidth: width, offsetHeight: height } = element;
      const left = anchor ? anchor.right - width : x;
      const top = anchor ? (anchor.bottom + height + 14 <= innerHeight ? anchor.bottom + 8 : anchor.top - height - 8) : y;
      setPos({ left: Math.max(6, Math.min(left, innerWidth - width - 6)), top: Math.max(6, Math.min(top, innerHeight - height - 6)) });
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    window.addEventListener('resize', position);
    return () => { observer.disconnect(); window.removeEventListener('resize', position); };
  }, [x, y, anchor]);

  return createPortal(<>
    <div className={'msg-menu-backdrop' + (anchor ? ' msg-focus' : '')} onPointerDown={() => (armed.current = true)}
      onClick={() => armed.current && close()} onContextMenu={(e) => { e.preventDefault(); if (!anchor) close(); }} />
    <div className={'msg-menu' + (anchor ? ' focus' : '')} role="menu" aria-label={label} ref={ref} style={pos}
      onPointerDownCapture={() => (armed.current = true)} onClickCapture={(e) => {
        if (e.detail && !armed.current) { e.preventDefault(); e.stopPropagation(); }
      }}>{children}</div>
  </>, document.body);
}
