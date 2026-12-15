const EDITABLE = 'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type]), input:is([type="text"], [type="search"], [type="email"], [type="password"], [type="tel"], [type="url"], [type="number"])';

export function bindKeyboardViewport() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const touch = matchMedia('(pointer: coarse)');
  const root = document.documentElement;
  let frame = 0;
  let keyboardDialog: Element | null = null;

  const update = () => {
    frame = 0;
    const field = document.activeElement;
    const editing = field instanceof HTMLElement && field.matches(EDITABLE);
    const keyboard = touch.matches && viewport.scale === 1 &&
      window.innerHeight - viewport.height > 80 && (editing || root.hasAttribute('data-keyboard'));

    if (!keyboard) {
      if (!root.hasAttribute('data-keyboard')) return;
      delete root.dataset.keyboard;
      delete root.dataset.keyboardDialog;
      keyboardDialog = null;
      root.style.removeProperty('--keyboard-height');
      root.style.removeProperty('--keyboard-top');
      return;
    }

    root.style.setProperty('--keyboard-height', `${viewport.height}px`);
    root.style.setProperty('--keyboard-top', `${viewport.offsetTop}px`);
    root.dataset.keyboard = '';
    if (editing) keyboardDialog = field.closest('.dialog');
    root.toggleAttribute('data-keyboard-dialog', keyboardDialog?.isConnected ?? false);
    if (!editing) return;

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
  document.addEventListener('focusin', schedule);
  document.addEventListener('focusout', schedule);
}
