import { stopNativeMomentum } from '../scroll';

const EDITABLE = 'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type]), input:is([type="text"], [type="search"], [type="email"], [type="password"], [type="tel"], [type="url"], [type="number"])';
const CHAT_EDITOR = '.chat .composer';
const VIEWPORT_SETTLE_MS = 110;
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
  let appliedChatBottom: number | undefined;
  let pendingBottom: { value: number; since: number } | null = null;
  let settleTimer = 0;

  const resetPendingBottom = () => {
    pendingBottom = null;
    window.clearTimeout(settleTimer);
  };

  const resetPageScroll = () => {
    if (touch.matches && chatKeyboard && (window.scrollY || window.scrollX)) window.scrollTo(0, 0);
  };

  const prepareChatFocus = (field: Element | null) => {
    if (!touch.matches || !(field instanceof HTMLElement) || !field.matches(EDITABLE) || !field.closest(CHAT_EDITOR)) return;
    if (!chatKeyboard && !root.hasAttribute('data-keyboard')) layoutHeight = Math.max(window.innerHeight, viewport.height);
    chatKeyboard = true;
    chatScroll = field.closest('.chat')?.querySelector<HTMLElement>(':scope > .chat-scroll') ?? null;
    if (chatScroll) stopNativeMomentum(chatScroll);
    resetPageScroll();
  };

  const writeViewport = (height: number | null, offset = 0) => {
    const open = height !== null;
    const size = open ? `${Math.round(height)}px` : '';
    const top = open ? `${Math.round(offset)}px` : '';
    const dialog = open && (keyboardDialog?.isConnected ?? false);
    if (root.style.getPropertyValue('--keyboard-height') === size && root.style.getPropertyValue('--keyboard-top') === top &&
      root.hasAttribute('data-keyboard') === open && root.hasAttribute('data-keyboard-dialog') === dialog) return;

    const scroll = chatScroll?.isConnected ? chatScroll : null;
    const listHeight = scroll?.clientHeight;
    const gap = scroll ? Math.max(0, scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop) : 0;
    root.style.setProperty('--keyboard-height', size);
    root.style.setProperty('--keyboard-top', top);
    root.toggleAttribute('data-keyboard', open);
    root.toggleAttribute('data-keyboard-dialog', dialog);
    if (scroll && scroll.clientHeight !== listHeight) {
      scroll.dispatchEvent(new CustomEvent<number>(CHAT_VIEWPORT_RESIZE, { detail: gap }));
    }
  };

  const update = () => {
    frame = 0;
    const field = document.activeElement;
    const editing = field instanceof HTMLElement && field.matches(EDITABLE);
    if (editing) chatKeyboard = touch.matches && !!field.closest(CHAT_EDITOR);
    if (window.innerWidth !== layoutWidth) {
      layoutWidth = window.innerWidth;
      layoutHeight = window.innerHeight;
      appliedChatBottom = undefined;
      resetPendingBottom();
    }
    if (chatKeyboard) resetPageScroll();
    const baseline = chatKeyboard && editing ? Math.max(layoutHeight, window.innerHeight) : window.innerHeight;
    const offset = viewport.offsetTop;
    // Safari can pan on focus before the keyboard starts taking up space.
    // Keep the chat rooted at the layout top and size it to the visible bottom edge.
    const bottom = viewport.height + Math.max(0, offset);
    const keyboard = touch.matches && viewport.scale === 1 &&
      baseline - (chatKeyboard ? bottom : viewport.height) > 80 && (editing || root.hasAttribute('data-keyboard'));

    if (!keyboard) {
      if (!editing) {
        layoutHeight = window.innerHeight;
        chatKeyboard = false;
      }
      appliedChatBottom = undefined;
      resetPendingBottom();
      keyboardDialog = null;
      writeViewport(null);
      if (!editing) chatScroll = null;
      return;
    }

    if (editing) keyboardDialog = field.closest('.dialog, .profile-form-dialog');
    if (chatKeyboard) {
      // Wait out sharp, transient changes to the keyboard edge itself.
      const contraction = appliedChatBottom === undefined ? bottom < baseline * .5 : bottom < appliedChatBottom - 64;
      if (contraction) {
        const now = performance.now();
        if (!pendingBottom || Math.abs(pendingBottom.value - bottom) > 2) pendingBottom = { value: bottom, since: now };
        const remaining = VIEWPORT_SETTLE_MS - (now - pendingBottom.since);
        if (remaining > 0) {
          window.clearTimeout(settleTimer);
          settleTimer = window.setTimeout(schedule, remaining);
          if (appliedChatBottom === undefined) return;
        } else {
          resetPendingBottom();
          appliedChatBottom = bottom;
        }
      } else {
        resetPendingBottom();
        appliedChatBottom = bottom;
      }
      writeViewport(appliedChatBottom, 0);
    } else {
      appliedChatBottom = undefined;
      resetPendingBottom();
      writeViewport(viewport.height, offset);
    }
    // The composer is already docked to the viewport. Scrolling its ancestors fights Safari's focus handling.
    if (!editing || chatKeyboard) return;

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
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };
  viewport.addEventListener('resize', schedule);
  viewport.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);
  window.addEventListener('scroll', resetPageScroll, { passive: true });
  document.addEventListener('pointerdown', (event) => {
    const field = event.target as Element | null;
    if (field !== document.activeElement) prepareChatFocus(field);
  }, true);
  document.addEventListener('focusin', (event) => {
    prepareChatFocus(event.target as Element | null);
    schedule();
  });
  document.addEventListener('focusout', schedule);
}
