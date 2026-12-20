const presses = new WeakMap<Element, Animation>();
const pointerStarts = new WeakMap<Element, number>();
const liftedFields = new WeakMap<Element, () => void>();
const SPRING_MS = 340;
const NAVIGATION_LEAD_MS = 180;

// Individual scale composes with the header's swipe and entrance transforms.
export function springPress(el: Element, strength?: number) {
  presses.get(el)?.cancel();
  const amplitude = strength ?? (el.matches('.composer .round') ? 1.2 : el.matches('.m-head .pill-btn.glass') ? 1.6 : el.matches('.pill-btn.glass, .title-pill') ? .75 : 1);
  const frames = [
    { scale: 1, easing: 'cubic-bezier(.22, .65, .35, 1)' },
    { scale: 1 - .07 * amplitude, offset: .3, easing: 'ease-in-out' },
    { scale: 1 + .03 * amplitude, offset: .65, easing: 'ease-in-out' },
    { scale: 1 },
  ];
  const resize = el.matches('.m-head .pill-btn.glass') && CSS.supports('-moz-appearance', 'none');
  if (resize) {
    const arrow = el.querySelector('svg');
    if (arrow) {
      presses.get(arrow)?.cancel();
      presses.set(arrow, arrow.animate(frames, SPRING_MS));
    }
  }
  const press = el.animate(resize ? frames.map(({ scale, ...timing }) => ({
    ...timing, '--back-press-size': String(44 * scale) + 'px',
  })) : frames, SPRING_MS);
  presses.set(el, press);
}

export function springPointerDown(e: { button: number; isPrimary: boolean }, el: Element, strength?: number) {
  if (e.button !== 0 || !e.isPrimary) return;
  pointerStarts.set(el, performance.now());
  springPress(el, strength);
}

function startFieldLift(el: Element, peak: number) {
  const transformOrigin = 'center center';
  const initial = parseFloat(getComputedStyle(el).scale) || 1;
  presses.get(el)?.cancel();
  const lift = el.animate([{ scale: initial, transformOrigin }, { scale: peak, transformOrigin }], {
    duration: 130, easing: 'ease-out', fill: 'forwards',
  });
  presses.set(el, lift);
  return () => {
    // Let even a quick tap reach the full lifted size before returning.
    void lift.finished.then(() => {
      if (presses.get(el) !== lift) return;
      lift.cancel();
      if (!el.isConnected) return;
      presses.set(el, el.animate([{ scale: peak, transformOrigin }, { scale: 1, transformOrigin }], {
        duration: 360, easing: 'cubic-bezier(.22,.61,.36,1)',
      }));
    }, () => undefined);
  };
}

/** A field grows while the pointer is held, or just after a tap on editable text. */
export function liftPointerDown(e: PointerEvent, el: Element) {
  if (e.button !== 0 || !e.isPrimary) return;
  const touch = e.pointerType === 'touch';
  const editableTouch = touch && e.target instanceof Element && !!e.target.closest('input, textarea, [contenteditable]');
  const peak = touch || el.closest('.m-app') ? 1.018 : 1.006;
  liftedFields.get(el)?.();
  // Keep the text hit target stationary during native selection and paste gestures.
  if (editableTouch) presses.get(el)?.cancel();
  const lower = editableTouch ? null : startFieldLift(el, peak);
  const release = () => {
    window.removeEventListener('pointerup', end, true);
    window.removeEventListener('pointercancel', end, true);
    window.removeEventListener('blur', release);
    liftedFields.delete(el);
    lower?.();
  };
  const end = (event: PointerEvent) => {
    if (event.pointerId !== e.pointerId) return;
    release();
    if (!editableTouch || event.type !== 'pointerup' || event.timeStamp - e.timeStamp > 350 ||
      Math.hypot(event.clientX - e.clientX, event.clientY - e.clientY) > 8) return;
    requestAnimationFrame(() => {
      if (el.isConnected && !liftedFields.has(el)) startFieldLift(el, peak)();
    });
  };
  liftedFields.set(el, release);
  window.addEventListener('pointerup', end, true);
  window.addEventListener('pointercancel', end, true);
  window.addEventListener('blur', release);
}

export function springNavigate(e: { currentTarget: Element; isTrusted: boolean; detail: number }, navigate: () => void, strength?: number) {
  if (!e.isTrusted) return navigate();
  const el = e.currentTarget;
  const started = e.detail > 0 ? pointerStarts.get(el) : undefined;
  pointerStarts.delete(el);
  if (started === undefined) springPress(el, strength);
  if (el.matches('.m-item')) return navigate();
  const lead = el.matches('.m-head .pill-btn.glass, .composer.sel-mode > .round') ? SPRING_MS : NAVIGATION_LEAD_MS;
  const wait = lead - (started === undefined ? 0 : performance.now() - started);
  if (wait <= 0) return navigate();
  const press = presses.get(el);
  // Give short presses time to show before the outgoing screen hides the button.
  window.setTimeout(() => {
    if (el.isConnected && presses.get(el) === press) navigate();
  }, wait);
}
