export const MESSAGE_FLIGHT_MAX_AGE = 1000;

export type MessageFlightSource = {
  rect: DOMRect;
  scrollTop: number;
  scale: number;
  color: string;
  text: string;
  at: number;
};

export function captureMessageFlight(input: HTMLTextAreaElement): MessageFlightSource {
  const rect = input.getBoundingClientRect();
  return {
    rect, scrollTop: input.scrollTop, scale: input.clientWidth ? rect.width / input.clientWidth : 1,
    color: getComputedStyle(input).color, text: input.value.trim(), at: performance.now(),
  };
}

export function flyMessageBubble(source: MessageFlightSource, target: HTMLElement) {
  const bubble = target.parentElement;
  const row = bubble?.parentElement;
  if (!bubble || !row) return;
  const dest = target.getBoundingClientRect();
  if (!source.rect.width || !dest.width || target.textContent !== source.text) return;
  const bounds = bubble.getBoundingClientRect();
  const textColor = getComputedStyle(target).color;
  const copy = document.createElement('div');
  copy.className = 'message-flight chat-scroll';
  copy.setAttribute('aria-hidden', 'true');
  copy.inert = true;
  const flyingRow = document.createElement('div');
  flyingRow.className = `msg mine${row.classList.contains('g-cont') ? ' g-cont' : ''}${row.classList.contains('g-more') ? ' g-more' : ''}`;
  const flyingBubble = bubble.cloneNode(true) as HTMLElement;
  const flyingText = flyingBubble.querySelector<HTMLElement>(':scope > .text');
  if (!flyingText) return;
  flyingBubble.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  flyingBubble.querySelectorAll('video').forEach((el) => { el.autoplay = false; el.preload = 'none'; });
  flyingBubble.style.width = `${bounds.width}px`;
  flyingBubble.style.height = `${bounds.height}px`;
  flyingText.style.maxWidth = `${dest.width}px`;
  flyingRow.append(flyingBubble);
  copy.append(flyingRow);
  copy.style.setProperty('--vh', getComputedStyle(bubble).getPropertyValue('--vh'));
  Object.assign(copy.style, {
    left: `${bounds.left}px`, top: `${bounds.top}px`, width: `${bounds.width}px`,
  });
  const dx = source.rect.left - bounds.left - (dest.left - bounds.left) * source.scale;
  const dy = source.rect.top - bounds.top - (dest.top - bounds.top + source.scrollTop) * source.scale;
  const top = source.scrollTop ? Math.max(0, dest.top - bounds.top + source.scrollTop - 8) : -2;
  const visibleEnd = dest.top + source.scrollTop + source.rect.height / source.scale;
  const bottom = visibleEnd < dest.bottom ? Math.max(0, bounds.bottom - visibleEnd - 8) : -2;
  const timing = { duration: 260, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: 'both' } as const;
  document.body.append(copy);
  bubble.dataset.messageFlight = '';
  const animation = copy.animate([
    { transform: `translate(${dx}px, ${dy}px) scale(${source.scale})`, clipPath: `inset(${top}px -14px ${bottom}px -2px)` },
    { transform: 'none', clipPath: 'inset(-2px -14px -2px -2px)' },
  ], timing);
  flyingText.animate([{ color: source.color }, { color: textColor }], timing);
  const finish = () => {
    delete bubble.dataset.messageFlight;
    copy.remove();
  };
  animation.onfinish = finish;
  animation.oncancel = finish;
  return () => { animation.cancel(); finish(); };
}
