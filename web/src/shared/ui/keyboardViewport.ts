const EDITABLE = 'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type]), input:is([type="text"], [type="search"], [type="email"], [type="password"], [type="tel"], [type="url"], [type="number"])';
const CHAT_EDITOR = '.chat .composer';
const VIEWPORT_SETTLE_MS = 110;

export function bindKeyboardViewport() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const touch = matchMedia('(pointer: coarse)');
  const root = document.documentElement;
  let frame = 0;
  let keyboardDialog: Element | null = null;
  let chatKeyboard = false;
  let layoutHeight = window.innerHeight;
  let layoutWidth = window.innerWidth;
  let appliedChatHeight: number | undefined;
  let pendingHeight: { value: number; since: number } | null = null;
  let settleTimer = 0;
  let stoppedScroll: HTMLElement | null = null;

  const resetPendingHeight = () => {
    pendingHeight = null;
    window.clearTimeout(settleTimer);
  };

  const resetPageScroll = () => {
    if (touch.matches && chatKeyboard && (window.scrollY || window.scrollX)) window.scrollTo(0, 0);
  };

  const stopChatMomentum = (field: HTMLElement) => {
    const scroll = field.closest('.chat')?.querySelector<HTMLElement>(':scope > .chat-scroll');
    if (!scroll || stoppedScroll === scroll || scroll.scrollHeight <= scroll.clientHeight) return;
    // Drop WebKit's native deceleration before focusing the keyboard, without changing the message position.
    const top = scroll.scrollTop;
    const atEnd = scroll.scrollHeight - scroll.clientHeight - top <= 2;
    const overflow = scroll.style.overflowY;
    stoppedScroll = scroll;
    scroll.style.overflowY = 'hidden';
    scroll.scrollTop = top;
    requestAnimationFrame(() => {
      scroll.style.overflowY = overflow;
      if (scroll.isConnected) scroll.scrollTop = atEnd ? Math.max(0, scroll.scrollHeight - scroll.clientHeight) : top;
      if (stoppedScroll === scroll) stoppedScroll = null;
    });
  };

  const prepareChatFocus = (field: Element | null) => {
    if (!touch.matches || !(field instanceof HTMLElement) || !field.matches(EDITABLE) || !field.closest(CHAT_EDITOR)) return;
    if (!chatKeyboard && !root.hasAttribute('data-keyboard')) layoutHeight = Math.max(window.innerHeight, viewport.height);
    chatKeyboard = true;
    stopChatMomentum(field);
    resetPageScroll();
  };

  const writeViewport = (height: number) => {
    const size = `${Math.round(height)}px`;
    const top = `${Math.round(viewport.offsetTop)}px`;
    if (root.style.getPropertyValue('--keyboard-height') !== size) root.style.setProperty('--keyboard-height', size);
    if (root.style.getPropertyValue('--keyboard-top') !== top) root.style.setProperty('--keyboard-top', top);
  };

  const update = () => {
    frame = 0;
    const field = document.activeElement;
    const editing = field instanceof HTMLElement && field.matches(EDITABLE);
    if (editing) chatKeyboard = touch.matches && !!field.closest(CHAT_EDITOR);
    if (window.innerWidth !== layoutWidth) {
      layoutWidth = window.innerWidth;
      layoutHeight = window.innerHeight;
      appliedChatHeight = undefined;
      resetPendingHeight();
    }
    const baseline = chatKeyboard && editing ? Math.max(layoutHeight, window.innerHeight) : window.innerHeight;
    const keyboard = touch.matches && viewport.scale === 1 &&
      baseline - viewport.height > 80 && (editing || root.hasAttribute('data-keyboard'));

    if (!keyboard) {
      if (!editing) {
        layoutHeight = window.innerHeight;
        chatKeyboard = false;
      }
      appliedChatHeight = undefined;
      resetPendingHeight();
      if (!root.hasAttribute('data-keyboard')) return;
      delete root.dataset.keyboard;
      delete root.dataset.keyboardDialog;
      keyboardDialog = null;
      root.style.removeProperty('--keyboard-height');
      root.style.removeProperty('--keyboard-top');
      return;
    }

    let height = viewport.height;
    if (chatKeyboard) {
      resetPageScroll();
      // During an automatic focus pan Safari can briefly report a viewport shortened twice.
      // A sharp additional contraction must persist before it can resize the whole chat.
      const contraction = appliedChatHeight === undefined ? height < baseline * .5 : height < appliedChatHeight - 64;
      const panned = appliedChatHeight !== undefined && contraction && viewport.offsetTop > 8 &&
        Math.abs(height + viewport.offsetTop - appliedChatHeight) < 24;
      if (panned) {
        // The lost height is the pan offset, not a second keyboard resize.
        resetPendingHeight();
        height = appliedChatHeight!;
      } else if (contraction) {
        const now = performance.now();
        if (!pendingHeight || Math.abs(pendingHeight.value - height) > 2) pendingHeight = { value: height, since: now };
        const remaining = VIEWPORT_SETTLE_MS - (now - pendingHeight.since);
        if (remaining > 0) {
          window.clearTimeout(settleTimer);
          settleTimer = window.setTimeout(schedule, remaining);
          if (appliedChatHeight === undefined) return;
          height = appliedChatHeight;
        } else {
          resetPendingHeight();
          appliedChatHeight = height;
        }
      } else {
        resetPendingHeight();
        appliedChatHeight = height;
      }
    } else {
      appliedChatHeight = undefined;
      resetPendingHeight();
    }
    writeViewport(height);
    root.dataset.keyboard = '';
    if (editing) keyboardDialog = field.closest('.dialog');
    root.toggleAttribute('data-keyboard-dialog', keyboardDialog?.isConnected ?? false);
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
