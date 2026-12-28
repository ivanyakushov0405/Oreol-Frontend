import { stopNativeMomentum } from '../scroll';

const EDITABLE = 'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type]), input:is([type="text"], [type="search"], [type="email"], [type="password"], [type="tel"], [type="url"], [type="number"])';
const CHAT_EDITOR = '.chat .composer';
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const CHAT_VIEWPORT_RESIZE = 'oreol:chat-viewport-resize';

export function bindKeyboardViewport() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const touch = matchMedia('(pointer: coarse)');
  const root = document.documentElement;
  let frame = 0;
  let keyboardDialog: Element | null = null;
  let chatKeyboard = false;
  let chatScroll: HTMLElement | null = null;
  let layoutHeight = window.innerHeight;
  let layoutWidth = window.innerWidth;
  let motions: Animation[] = [];

  const stopMotion = () => {
    for (const motion of motions) motion.cancel();
    motions = [];
  };

  const prepareChatFocus = (field: Element | null) => {
    if (!touch.matches || !(field instanceof HTMLElement) || !field.matches(EDITABLE) || !field.closest(CHAT_EDITOR)) return;
    if (!chatKeyboard && !root.hasAttribute('data-keyboard')) layoutHeight = Math.max(window.innerHeight, viewport.height);
    chatKeyboard = true;
    chatScroll = field.closest('.chat')?.querySelector<HTMLElement>(':scope > .chat-scroll') ?? null;
    if (chatScroll) stopNativeMomentum(chatScroll);
  };

  const revealField = (field: HTMLElement) => {
    for (let parent = field.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      if (parent.scrollHeight <= parent.clientHeight || !/auto|scroll/.test(getComputedStyle(parent).overflowY)) continue;
      const bounds = parent.getBoundingClientRect();
      const rect = field.getBoundingClientRect();
      const top = Math.max(viewport.offsetTop, bounds.top) + 8;
      const bottom = Math.min(viewport.offsetTop + viewport.height, bounds.bottom) - 8;
      if (bottom <= top) continue;
      if (rect.top < top) parent.scrollTop += rect.top - top;
      else if (rect.bottom > bottom) parent.scrollTop += Math.min(rect.top - top, rect.bottom - bottom);
    }
  };

  const writeViewport = (height: number | null, offset = 0, field?: HTMLElement) => {
    const open = height !== null;
    const size = open ? `${Math.round(height)}px` : '';
    const top = open ? `${Math.round(offset)}px` : '';
    const dialog = open && (keyboardDialog?.isConnected ?? false);
    const wasOpen = root.hasAttribute('data-keyboard');
    const resized = root.style.getPropertyValue('--keyboard-height') !== size ||
      wasOpen !== open || root.hasAttribute('data-keyboard-dialog') !== dialog;
    const oldTop = root.style.getPropertyValue('--keyboard-top');
    if (!resized && oldTop === top) {
      if (field) revealField(field);
      return;
    }

    const scroll = chatKeyboard && chatScroll?.isConnected ? chatScroll : null;
    const composer = scroll?.parentElement?.querySelector<HTMLElement>(':scope > form.composer');
    const moving = open !== wasOpen ? keyboardDialog ?? composer : null;
    const oldOffset = parseFloat(oldTop) || 0;
    const before = moving ? moving.getBoundingClientRect().top - oldOffset : 0;
    if (resized) stopMotion();
    const listHeight = scroll?.clientHeight;
    const gap = scroll ? Math.max(0, scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop) : 0;
    root.style.setProperty('--keyboard-height', size);
    root.style.setProperty('--keyboard-top', top);
    root.toggleAttribute('data-keyboard', open);
    root.toggleAttribute('data-keyboard-dialog', dialog);
    if (scroll && scroll.clientHeight !== listHeight) {
      scroll.dispatchEvent(new CustomEvent<number>(CHAT_VIEWPORT_RESIZE, { detail: gap }));
    }

    if (field) revealField(field);
    // Follow continuous viewport events directly. WebKit can deliver the whole step at once.
    if (!moving) return;
    const delta = before - (moving.getBoundingClientRect().top - offset);
    if (Math.abs(delta) < 48) return;
    const targets = [moving];
    if (scroll && composer) {
      targets.push(scroll);
      const down = scroll.parentElement?.querySelector('.to-bottom');
      if (down) targets.push(down);
    }
    motions = targets.map((target) => target.animate(
      [{ translate: `0 ${delta}px` }, { translate: '0 0' }],
      { duration: open ? 160 : 240, easing: 'cubic-bezier(.2, .8, .2, 1)' },
    ));
    const first = motions[0];
    first.onfinish = () => {
      if (motions[0] === first) motions = [];
    };
  };

  const update = () => {
    frame = 0;
    const field = document.activeElement;
    const editing = field instanceof HTMLElement && field.matches(EDITABLE);
    if (window.innerWidth !== layoutWidth) {
      layoutWidth = window.innerWidth;
      layoutHeight = window.innerHeight;
    }
    const baseline = chatKeyboard && editing ? Math.max(layoutHeight, window.innerHeight) : window.innerHeight;
    // On iOS blur precedes the final viewport resize. Start returning immediately.
    const active = editing || (!IOS && root.hasAttribute('data-keyboard'));
    const keyboard = touch.matches && viewport.scale === 1 && active && baseline - viewport.height > 80;
    if (!keyboard) {
      writeViewport(null);
      keyboardDialog = null;
      if (!editing) {
        layoutHeight = window.innerHeight;
        chatKeyboard = false;
        chatScroll = null;
      }
      return;
    }

    if (editing) {
      chatKeyboard = !!field.closest(CHAT_EDITOR);
      keyboardDialog = field.closest('.dialog, .profile-form-dialog');
    }
    writeViewport(viewport.height, Math.max(0, viewport.offsetTop), editing && !chatKeyboard ? field : undefined);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };
  viewport.addEventListener('resize', schedule);
  viewport.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);
  document.addEventListener('pointerdown', (event) => {
    const field = event.target as Element | null;
    if (field !== document.activeElement) prepareChatFocus(field);
  }, true);
  document.addEventListener('focusin', (event) => {
    const field = event.target;
    if (!(field instanceof HTMLElement)) return;
    prepareChatFocus(field);
    // Keep WebKit from panning the page to reveal a field we dock ourselves.
    if (IOS && touch.matches && field.style.opacity !== '0' && !root.hasAttribute('data-keyboard') && field.matches(EDITABLE) &&
      field.closest(`${CHAT_EDITOR}, .dialog, .profile-form-dialog`)) {
      const opacity = field.style.opacity;
      field.style.opacity = '0';
      requestAnimationFrame(() => { field.style.opacity = opacity; });
    }
    schedule();
  });
  document.addEventListener('focusout', schedule);
}
