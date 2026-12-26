/** What counts as a button for the glow. */
const BUTTONS = 'button, [role="button"], a.btn';
/** No glow on tabs, list and menu rows (settings sections, members, channels), the channel and member panels, the shared servers list in a profile, and text buttons without a fill. */
const NO_GLOW =
  '[role="tab"], [role="tablist"], .tabbar, .ch-kind, .m-item, .nav-item, [role^="menuitem"], .member, .member-row, .channel, .sys-row > .join-message-card, .server-leave-note, .link-btn, .btn-ghost, .sidebar, aside.members, .pm-shared-wrap, .mc-server';
/** These surfaces keep the glow inside otherwise excluded panels. */
const ALWAYS_GLOW = '.msg-menu, .direct-friends-nav > .channel, .pm-direct .pm-actions > .mc-btn, .sidebar-head > .srv-name';
const PRIMARY = '.btn-primary, .mc-btn.primary, .send-btn, .btn-hold';
/** Pictures inside a button (a theme preview) stay clear: the glow is cut out over them. */
const PICTURE = '.preview';

const CLEAR = /^(transparent|rgba\(0, 0, 0, 0\))$/;

/** A button with neither a fill nor an image behind it (a link-like button) gets no glow either. */
function bare(el: HTMLElement) {
  const cs = getComputedStyle(el);
  return cs.backgroundImage === 'none' && CLEAR.test(cs.backgroundColor);
}

/**
 * Mouse only: a soft glow under the pointer on whatever button it is over. One layer for the whole page, laid over
 * the hovered button, so no button's own ::before / ::after (hover fill, ring) has to change.
 */
export function initButtonGlow() {
  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const glow = document.createElement('div');
  glow.className = 'btn-glow';
  glow.setAttribute('aria-hidden', 'true');
  document.body.appendChild(glow);
  let cur: HTMLElement | null = null;
  let pic: HTMLElement | null = null;
  let picMask = '';
  let px = 0;
  let py = 0;
  let pointerId = -1;
  let watch = 0;
  const syncTint = (button: HTMLElement) => {
    const style = getComputedStyle(button);
    glow.style.setProperty('--glow-text', button.matches('.ci-action') ? style.getPropertyValue('--text-primary') : style.color);
  };
  const hide = () => {
    cur = null;
    glow.classList.remove('on');
    cancelAnimationFrame(watch);
    watch = 0;
  };
  // A button can go away or get covered with no mouse move (a dialog closing on Escape or opening over it).
  const check = () => {
    watch = 0;
    if (!cur) return;
    const top = document.elementFromPoint(px, py);
    const captured = cur.matches('.btn-hold.holding:not(.done)') && cur.hasPointerCapture(pointerId);
    if (!cur.isConnected || cur.matches(':disabled') || (!captured && (!top || !cur.contains(top)))) return hide();
    watch = requestAnimationFrame(check);
  };
  document.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType !== 'mouse') return;
      pointerId = e.pointerId;
      px = e.clientX;
      py = e.clientY;
      const b = (e.target as Element | null)?.closest?.<HTMLElement>(BUTTONS);
      if (!b || (b as HTMLButtonElement).disabled) return hide();
      if (b.closest('.room-chat-preview, .direct-panel .direct-peer, .server-list-row')) return hide();
      const always = !!b.closest(ALWAYS_GLOW);
      if (!always && b.closest(NO_GLOW)) return hide();
      if (b !== cur) {
        if (!always && bare(b)) return hide();
        cur = b;
        glow.style.borderRadius = getComputedStyle(b).borderRadius;
        glow.classList.toggle('chat-row', b.matches('.direct-friends-nav > .channel'));
        glow.classList.toggle('primary', b.matches(PRIMARY));
        glow.classList.toggle('strong', b.matches('.btn-danger-solid, .ctrl.leave'));
        syncTint(b);
        pic = b.querySelector<HTMLElement>(PICTURE);
        picMask = '';
        if (pic) {
          const p = pic.getBoundingClientRect();
          const rx = parseFloat(getComputedStyle(pic).borderTopLeftRadius) || 0;
          const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${p.width}" height="${p.height}"><rect width="100%" height="100%" rx="${rx}"/></svg>`;
          picMask = `url("data:image/svg+xml,${encodeURIComponent(svg)}") no-repeat, linear-gradient(#000 0 0)`;
        }
        glow.style.mask = picMask;
        glow.style.maskComposite = picMask ? 'exclude' : '';
      }
      const r = b.getBoundingClientRect();
      if (pic) {
        const p = pic.getBoundingClientRect();
        glow.style.maskPosition = `${p.left - r.left}px ${p.top - r.top}px, 0 0`;
        glow.style.maskSize = `${p.width}px ${p.height}px, 100% 100%`;
      }
      glow.style.width = `${r.width}px`;
      glow.style.height = `${r.height}px`;
      glow.style.transform = `translate(${r.left}px, ${r.top}px)`;
      glow.style.setProperty('--gx', `${e.clientX - r.left}px`);
      glow.style.setProperty('--gy', `${e.clientY - r.top}px`);
      glow.classList.add('on');
      if (!watch) watch = requestAnimationFrame(check);
    },
    { passive: true },
  );
  document.addEventListener('transitionend', (e) => {
    if (cur && e.target === cur && e.propertyName === 'color' && !e.pseudoElement) syncTint(cur);
  });
  // The layer does not follow a scroll or a window switch: it goes until the mouse moves again.
  document.addEventListener('scroll', hide, { capture: true, passive: true });
  document.documentElement.addEventListener('mouseleave', hide);
  window.addEventListener('blur', hide);
  // A press hides it until the mouse moves again: the layer does not follow a button's press spring (the ring grew
  // past it and left a gap) or a screen sliding away after the click (the glow stayed behind on the empty spot).
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button === 0 && cur?.matches('.btn-hold') && cur.contains(e.target as Node)) return;
    hide();
  }, true);
}
