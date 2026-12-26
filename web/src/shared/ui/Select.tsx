import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../icons';

export type SelectOption = { id: string; label: ReactNode };

/** A dropdown drawn by the app (glass list), not the native select the OS draws. */
export function Select({ value, options: opts, onChange, triggerLabel, minMenuWidth }: {
  value: string; options: SelectOption[]; onChange: (id: string) => void; triggerLabel?: string; minMenuWidth?: number;
}) {
  const cur = opts.find((o) => o.id === value) ?? opts[0];
  const btn = useRef<HTMLButtonElement>(null);
  const tap = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; w: number; up: boolean } | null>(null);
  const open = () => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const h = Math.min(opts.length * 44 + 12, 320);
    const up = r.bottom + 6 + h > innerHeight - 12 && r.top - 6 - h > 12;
    const w = minMenuWidth === undefined ? r.width : Math.min(innerWidth - 16, Math.max(r.width, minMenuWidth));
    const x = minMenuWidth === undefined ? r.left : Math.max(8, Math.min(r.left, innerWidth - w - 8));
    setMenu({ x, y: up ? r.top - 6 - h : r.bottom + 6, w, up });
  };
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    // Scrolling the list itself does not close it, only scrolling the page behind it.
    const onScroll = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('.select-menu')) return;
      close();
    };
    // Escape closes only the list, not the whole settings screen (caught before the global handler).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      close();
    };
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [menu]);
  return (
    <div className="select">
      {/* A custom list instead of the native select: the OS draws that one and it cannot be glass. */}
      <button
        ref={btn}
        type="button"
        className={'input select-btn' + (menu ? ' open' : '')}
        aria-haspopup="listbox"
        aria-expanded={!!menu}
        onClick={() => (menu ? setMenu(null) : open())}
      >
        <span>{triggerLabel ?? cur.label}</span>
      </button>
      <Icon name="chevron-down" size={18} />
      {menu &&
        createPortal(
          <>
            <div className="popover-backdrop select-backdrop" data-labeled-trigger={triggerLabel ? '' : undefined} onClick={() => setMenu(null)} />
            <div
              className={'select-menu' + (menu.up ? ' up' : '')}
              data-labeled-trigger={triggerLabel ? '' : undefined}
              role="listbox"
              aria-label={triggerLabel}
              style={{ left: menu.x, top: menu.y, width: menu.w }}
              // A finger that scrolled the list instead of tapping selects nothing.
              onPointerDown={(e) => (tap.current = { x: e.clientX, y: e.clientY, moved: false })}
              onPointerMove={(e) => {
                const t = tap.current;
                if (t && Math.hypot(e.clientX - t.x, e.clientY - t.y) > 8) t.moved = true;
              }}
              onScroll={() => tap.current && (tap.current.moved = true)}
            >
              {opts.map((o) => (
                <button
                  key={o.id || '-'}
                  type="button"
                  role="option"
                  aria-selected={o.id === cur.id}
                  className={'select-opt' + (o.id === cur.id ? ' on' : '')}
                  onClick={() => {
                    if (tap.current?.moved) return;
                    onChange(o.id);
                    setMenu(null);
                  }}
                >
                  <span>{o.label}</span>
                  {o.id === cur.id && <Icon name="check" size={16} />}
                </button>
              ))}
            </div>
          </>,
          document.body,
        )}
    </div>
  );
}
