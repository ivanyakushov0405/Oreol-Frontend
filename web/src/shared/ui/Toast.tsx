import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../icons';

export type ToastKind = 'info' | 'success' | 'error';

export function useToast() {
  const [msg, setMsg] = useState<{ text: string; kind: ToastKind; id: number } | null>(null);
  const toastRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const toast = toastRef.current;
    if (!toast) return;
    const place = () => {
      let clearance = 0;
      for (const composer of document.querySelectorAll<HTMLElement>('.chat > .composer')) {
        if (composer.closest('.m-below, .m-slide.out, [aria-hidden="true"]')) continue;
        const frame = composer.getBoundingClientRect();
        if (frame.width && frame.height && frame.left < innerWidth && frame.right > 0 && frame.top > 0 && frame.bottom <= innerHeight + 1) {
          clearance = Math.max(clearance, innerHeight - frame.top + 12);
        }
      }
      toast.style.setProperty('--toast-clearance', `${clearance}px`);
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [msg]);
  useEffect(() => {
    if (!msg) return;
    const id = window.setTimeout(() => setMsg(null), 3200);
    return () => window.clearTimeout(id);
  }, [msg]);
  const show = useCallback((text: string | null, kind: ToastKind = 'info') => setMsg(text ? { text, kind, id: Date.now() } : null), []);
  return {
    toast: msg ? createPortal(
      <div ref={toastRef} key={msg.id} className={`toast toast-${msg.kind}`} role={msg.kind === 'error' ? 'alert' : 'status'}>
        {msg.kind !== 'info' && <Icon name={msg.kind === 'success' ? 'check' : 'alert'} />}
        <span>{msg.text}</span>
      </div>, document.body,
    ) : null,
    show,
  };
}

export function ConnBanner({ text, tone = 'warn' }: { text: string; tone?: 'warn' | 'error' }) {
  return (
    <div className={`conn-banner conn-${tone}`} role="status">
      <span className="conn-spin" />
      <span>{text}</span>
    </div>
  );
}
