import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../i18n';

/**
 * A button for irreversible actions: it fires only after being held for `ms`, filling from the left meanwhile.
 * Released early, the fill runs back. A quick click shows a hint to hold instead.
 */
export function HoldButton({
  onDone,
  disabled,
  children,
  ms = 1200,
  className = '',
}: {
  onDone: () => void;
  disabled?: boolean;
  children: ReactNode;
  ms?: number;
  className?: string;
}) {
  const [holding, setHolding] = useState(false);
  const [hint, setHint] = useState(false);
  const hintLabel = useRef<HTMLSpanElement>(null);
  const bounce = useRef<Animation | null>(null);
  // Stays filled after firing, while the action runs; cleared when the button is enabled again (e.g. on an error).
  const [done, setDone] = useState(false);
  const threshold = Math.min(100, ms / 2);
  const pressed = useRef<string | null>(null);
  const startTimer = useRef(0);
  const finishTimer = useRef(0);
  const hintTimer = useRef(0);
  const button = useRef<HTMLButtonElement>(null);
  const progress = useRef(0);
  useLayoutEffect(() => {
    const el = button.current;
    if (!el) return;
    const from = progress.current;
    const to = holding || done ? 1 : 0;
    const duration = done ? 0 : holding ? ms - threshold : 550;
    const start = performance.now();
    let frame = 0;
    const draw = (now: number) => {
      const elapsed = duration ? Math.min(1, (now - start) / duration) : 1;
      const fraction = holding || done ? elapsed : 1 - (1 - elapsed) ** 3;
      progress.current = from + (to - from) * fraction;
      el.style.setProperty('--hold-progress', `${progress.current * 100}%`);
      if (elapsed < 1 && from !== to) frame = requestAnimationFrame(draw);
    };
    draw(start);
    return () => cancelAnimationFrame(frame);
  }, [holding, done, ms, threshold]);
  const cancel = () => {
    pressed.current = null;
    window.clearTimeout(startTimer.current);
    window.clearTimeout(finishTimer.current);
    setHolding(false);
    setHint(false);
  };
  useEffect(() => () => {
    window.clearTimeout(startTimer.current);
    window.clearTimeout(finishTimer.current);
    window.clearTimeout(hintTimer.current);
  }, []);
  useEffect(() => {
    if (disabled) cancel();
    else setDone(false);
  }, [disabled]);
  const start = (source: string) => {
    if (disabled || done || pressed.current !== null) return;
    pressed.current = source;
    window.clearTimeout(hintTimer.current);
    startTimer.current = window.setTimeout(() => {
      startTimer.current = 0;
      setHint(false);
      setHolding(true);
    }, threshold);
    finishTimer.current = window.setTimeout(() => {
      cancel();
      setDone(true);
      onDone();
    }, ms);
  };
  const release = (source: string) => {
    if (pressed.current !== source) return;
    const tapped = startTimer.current !== 0;
    cancel();
    if (tapped) {
      setHint(true);
      bounce.current?.cancel();
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      bounce.current = hintLabel.current?.animate(reduced ? [
        { opacity: .65 }, { opacity: 1 },
      ] : [
        { transform: 'translateY(0)', easing: 'ease-out' },
        { transform: 'translateY(-6px)', offset: .32, easing: 'ease-in' },
        { transform: 'translateY(1px)', offset: .72, easing: 'ease-out' },
        { transform: 'translateY(0)' },
      ], { duration: reduced ? 150 : 340 }) ?? null;
      hintTimer.current = window.setTimeout(() => setHint(false), 1400);
    }
  };
  // Both texts sit in one grid cell, so the button keeps its width when the hint shows.
  const label = (
    <>
      <span className={hint ? 'hold-alt' : undefined}>{children}</span>
      <span ref={hintLabel} className={hint ? undefined : 'hold-alt'}>{t('Удерживайте')}</span>
    </>
  );
  return (
    <button
      ref={button}
      type="button"
      className={'btn btn-hold' + (holding || done ? ' holding' : '') + (done ? ' done' : '') + (className ? ' ' + className : '')}
      disabled={disabled}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start(String(e.pointerId));
      }}
      onPointerUp={(e) => release(String(e.pointerId))}
      onPointerCancel={cancel}
      onLostPointerCapture={(e) => { if (pressed.current === String(e.pointerId)) cancel(); }}
      onKeyDown={(e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
          e.preventDefault();
          start(e.key);
        }
      }}
      onKeyUp={(e) => {
        if (e.key === ' ' || e.key === 'Enter') release(e.key);
      }}
      onBlur={cancel}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className="hold-label">{label}</span>
    </button>
  );
}
