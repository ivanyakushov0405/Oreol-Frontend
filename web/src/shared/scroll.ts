/** cubic-bezier(.2, .8, .2, 1), the app's ease-out, as a function of time. */
export function easeOut(t: number) {
  const b = (u: number, a: number, c: number) => 3 * a * u * (1 - u) ** 2 + 3 * c * u * u * (1 - u) + u ** 3;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (b(mid, 0.2, 0.2) < t) lo = mid;
    else hi = mid;
  }
  return b((lo + hi) / 2, 0.8, 1);
}

const running = new WeakMap<HTMLElement, () => void>();
const stoppingMomentum = new WeakMap<HTMLElement, Promise<void>>();

/** Drops native touch deceleration while preserving the visible scroll position. */
export function stopNativeMomentum(el: HTMLElement): Promise<void> | undefined {
  const pending = stoppingMomentum.get(el);
  if (pending) return pending;
  if (el.scrollHeight <= el.clientHeight) return;

  const top = el.scrollTop;
  const atEnd = el.scrollHeight - el.clientHeight - top <= 2;
  const overflow = el.style.overflowY;
  // WebKit can keep decelerating after a scrollTop write while touch scrolling is enabled.
  el.style.overflowY = 'hidden';
  el.scrollTop = top;
  const stopped = new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      el.style.overflowY = overflow;
      if (el.isConnected) el.scrollTop = atEnd ? Math.max(0, el.scrollHeight - el.clientHeight) : top;
      stoppingMomentum.delete(el);
      resolve();
    });
  });
  stoppingMomentum.set(el, stopped);
  return stopped;
}

/** Whether a scrollEase() is moving the element now. */
export function easing(el: HTMLElement) {
  return running.has(el);
}

/** Stops a scrollEase() on the element where it is (also its hold on a moving target). */
export function stopEase(el: HTMLElement) {
  running.get(el)?.();
}

/**
 * Scrolls to `top` on the ease-out curve: it moves at once and slows down into place, like a flick.
 * The native smooth scroll has no curve to choose. Longer ways take a little longer, within bounds.
 * A finger, the wheel or a new call stops it where it is.
 * `top` may be a function: it is read every frame, so a target that moves meanwhile (rows above it load and grow)
 * is still reached, and it is held there a little after the end for the ones that load just after.
 */
export function scrollEase(el: HTMLElement, top: number | (() => number)) {
  running.get(el)?.();
  let from = el.scrollTop;
  const max = () => Math.max(0, el.scrollHeight - el.clientHeight);
  const target = () => Math.max(0, Math.min(max(), typeof top === 'function' ? top() : top));
  const dist = target() - from;
  if (Math.abs(dist) < 1) return;
  const ms = Math.max(260, Math.min(620, 180 + Math.sqrt(Math.abs(dist)) * 9));
  const hold = typeof top === 'function' ? 800 : 0;
  const t0 = performance.now();
  let raf = 0;
  let put = from;
  const stop = () => {
    cancelAnimationFrame(raf);
    el.removeEventListener('wheel', stop);
    el.removeEventListener('touchstart', stop);
    el.removeEventListener('pointerdown', stop);
    if (running.get(el) === stop) running.delete(el);
  };
  const step = (now: number) => {
    const p = Math.min(1, (now - t0) / ms);
    if (typeof top === 'function') {
      // Someone else moved the list since the last frame (rows put back above it keep the view in place): the way so
      // far moves with it. Undoing that shift left the list at the top of the window, where more rows were put back
      // above, until the message fell out of the window and the jump stopped short.
      if (Math.abs(el.scrollTop - put) > 1) from += el.scrollTop - put;
      // The end is read every frame: rows that load or grow meanwhile must not leave it short.
      el.scrollTop = from + (target() - from) * easeOut(p);
    } else el.scrollTop = Math.min(max(), from + dist * easeOut(p));
    put = el.scrollTop;
    if (now - t0 < ms + hold) raf = requestAnimationFrame(step);
    else stop();
  };
  el.addEventListener('wheel', stop, { passive: true });
  el.addEventListener('touchstart', stop, { passive: true });
  el.addEventListener('pointerdown', stop);
  running.set(el, stop);
  raf = requestAnimationFrame(step);
}
