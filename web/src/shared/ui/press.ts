const presses = new WeakMap<Element, Animation>();
const pointerStarts = new WeakMap<Element, number>();
const SPRING_MS = 340;
const NAVIGATION_LEAD_MS = 180;

// Individual scale composes with the header's swipe and entrance transforms.
export function springPress(el: Element, strength?: number) {
  presses.get(el)?.cancel();
  const amplitude = strength ?? (el.matches('.m-head .pill-btn.glass') ? 1.6 : el.matches('.pill-btn.glass, .title-pill') ? .75 : 1);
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

export function springNavigate(e: { currentTarget: Element; isTrusted: boolean; detail: number }, navigate: () => void, strength?: number) {
  if (!e.isTrusted) return navigate();
  const el = e.currentTarget;
  const started = e.detail > 0 ? pointerStarts.get(el) : undefined;
  pointerStarts.delete(el);
  if (started === undefined) springPress(el, strength);
  if (el.matches('.m-item')) return navigate();
  const lead = el.matches('.m-head .pill-btn.glass') ? SPRING_MS : NAVIGATION_LEAD_MS;
  const wait = lead - (started === undefined ? 0 : performance.now() - started);
  if (wait <= 0) return navigate();
  const press = presses.get(el);
  // Give short presses time to show before the outgoing screen hides the button.
  window.setTimeout(() => {
    if (el.isConnected && presses.get(el) === press) navigate();
  }, wait);
}
