import { useLayoutEffect, useRef, useState } from 'react';

const DURATION = 280;

// Both layouts are mounted only for the transition. Measure once, then scrub the same timeline in either direction.
function serverTimeline(row: HTMLElement) {
  const home = row.querySelector<HTMLElement>('.rail-expanded');
  const rail = row.querySelector<HTMLElement>('.rail:not(.rail-expanded)');
  const channels = row.querySelector<HTMLElement>('.srv-stack');
  if (!home || !rail || !channels) return;
  const bounds = row.getBoundingClientRect();
  const homeList = home.querySelector('.rail-scroll')!.getBoundingClientRect();
  const compactList = rail.querySelector('.rail-scroll')!.getBoundingClientRect();
  const origins = new Map<string, { icon: DOMRect; voice?: DOMRect; unread?: DOMRect }>();
  for (const button of home.querySelectorAll<HTMLElement>('.server-list-row[data-server-id]')) {
    origins.set(button.dataset.serverId!, {
      icon: button.querySelector('.server-icon')!.getBoundingClientRect(),
      voice: button.querySelector('.server-list-counts > .in-voice')?.getBoundingClientRect(),
      unread: button.querySelector('.unread-badge')?.getBoundingClientRect(),
    });
  }
  const targets = Array.from(rail.querySelectorAll<HTMLElement>('.server-icon[data-server-id]'), (icon) => ({
    icon, origin: origins.get(icon.dataset.serverId!), to: icon.getBoundingClientRect(),
    voice: icon.querySelector('.voice-badge')?.getBoundingClientRect(),
    unread: icon.querySelector('.server-unread')?.getBoundingClientRect(),
  }));
  const inset = bounds.width - rail.getBoundingClientRect().width;
  const selectedRadius = getComputedStyle(rail).getPropertyValue('--m-rail-icon-radius').trim();
  const animations: Animation[] = [];
  function animate(node: Element, ...frames: Keyframe[]) {
    const animation = node.animate(frames, { duration: DURATION, fill: 'both' });
    animation.pause();
    animations.push(animation);
  }
  animate(home, { clipPath: 'inset(0 0px 0 0 round 30px)' }, { clipPath: `inset(0 ${inset}px 0 0 round 30px)` });
  animate(channels, { transform: `translateX(${inset}px)` }, { transform: 'translateX(0)' });
  for (const part of home.querySelectorAll('.ch-head, .direct-search, .server-list-section')) {
    animate(part, { opacity: 1, transform: 'translateY(0)' }, { opacity: 0, offset: .62 }, { opacity: 0, transform: 'translateY(-104px)' });
  }
  for (const voice of home.querySelectorAll('.server-list-voice-fold')) {
    animate(voice, { transform: 'translateY(0)' }, { transform: 'translateY(-39px)' });
  }
  const add = rail.querySelector('.rail-add');
  if (add) animate(add, { opacity: 0 }, { opacity: 1 });

  // The two scrollports can have different offsets and masks. Fly the icons above both.
  const layer = document.createElement('div');
  layer.className = 'server-flights';
  layer.inert = true;
  row.appendChild(layer);
  const mask = (list: DOMRect) => ({
    maskPosition: `0px ${list.top - bounds.top}px`,
    maskSize: `100% ${list.height}px`,
  });
  animate(layer, mask(homeList), mask(compactList));
  for (const { icon, origin, to, voice, unread } of targets) {
    const from = origin?.icon;
    if (to.top >= compactList.bottom && (!from || from.top >= homeList.bottom)) continue;
    if (to.bottom <= compactList.top && (!from || from.bottom <= homeList.top)) continue;
    const avatar = icon.cloneNode(true) as HTMLElement;
    avatar.removeAttribute('data-server-id');
    avatar.style.left = `${to.left - bounds.left}px`;
    avatar.style.top = `${to.top - bounds.top}px`;
    layer.appendChild(avatar);
    const dx = from ? from.left - to.left : 0;
    const dy = from ? from.top - to.top : 0;
    const selected = icon.classList.contains('on');
    animate(avatar,
      { transform: `translate(${dx}px, ${dy}px)`, opacity: from ? 1 : 0, '--server-radius': '28px', '--ring-alpha': '0' },
      { transform: 'translate(0, 0)', opacity: 1, '--server-radius': selected ? selectedRadius : '28px', '--ring-alpha': '1' });
    for (const chip of avatar.querySelectorAll('.badge, .voice-badge')) {
      const isVoice = chip.classList.contains('voice-badge');
      const count = isVoice ? origin?.voice : origin?.unread;
      const badge = isVoice ? voice : unread;
      if (!count || !badge) {
        animate(chip, { opacity: 0 }, { opacity: 0, offset: .55 }, { opacity: 1 });
        continue;
      }
      // The avatar already carries the badge along its own path.
      const x = count.left + (isVoice ? 3 : count.width / 2) - (badge.left + badge.width / 2) - dx;
      const y = count.top + count.height / 2 - (badge.top + badge.height / 2) - dy;
      const transform = `translate(${x}px, ${y}px)`;
      if (!isVoice) {
        animate(chip, { transform }, { transform: 'translate(0, 0)' });
        continue;
      }
      const dot = 'inset(calc(50% - 3px) round 50px)';
      animate(chip,
        { transform, clipPath: dot, color: 'transparent', backgroundColor: 'var(--accent-cyan)' },
        { offset: .42, clipPath: dot },
        { offset: .72, color: 'transparent' },
        { transform: 'translate(0, 0)', clipPath: 'inset(0px round 50px)', color: 'var(--text-on-accent)' });
    }
  }
  for (const swap of row.closest('.m-stage')!.querySelectorAll('.server-tab-swap')) {
    const icon = swap.classList.contains('server-tab-icon');
    animate(swap.children[0], { opacity: 1, transform: 'none' }, { opacity: 1, offset: .35 },
      { opacity: 0, offset: .55 }, { opacity: 0, transform: icon ? 'translateX(-24px)' : 'translateY(-5px)' });
    animate(swap.children[1], { opacity: 0, transform: icon ? 'translateX(24px)' : 'translateY(5px)' },
      { opacity: 0, offset: .45 }, { opacity: 1, offset: .65 }, { opacity: 1, transform: 'none' });
  }
  return {
    seek(progress: number) {
      for (const animation of animations) animation.currentTime = progress * DURATION;
    },
    dispose() {
      for (const animation of animations) animation.cancel();
      layer.remove();
    },
  };
}

export function useServerTransition(open: boolean, active: boolean) {
  const row = useRef<HTMLDivElement>(null);
  const timeline = useRef<ReturnType<typeof serverTimeline>>();
  const progress = useRef(Number(open));
  const [settled, setSettled] = useState(open);
  const [gesture, setGesture] = useState<'idle' | 'drag' | 'release'>('idle');
  const moving = active && (open !== settled || gesture !== 'idle');

  useLayoutEffect(() => {
    if (!moving || !row.current) return;
    const motion = serverTimeline(row.current);
    if (!motion) return;
    timeline.current = motion;
    motion.seek(progress.current);
    return () => {
      motion.dispose();
      timeline.current = undefined;
    };
  }, [moving]);

  useLayoutEffect(() => {
    const target = Number(open);
    const finish = () => {
      progress.current = target;
      setSettled(open);
      setGesture('idle');
    };
    if (!active || !timeline.current) return finish();
    if (gesture === 'drag') return;
    const start = progress.current;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (target === start) return finish();
    const duration = Math.max(160, (reduced ? 180 : DURATION) * Math.abs(target - start));
    // Mounting the channel list and decoding the banner can delay the first paint.
    let previous: number | undefined;
    let elapsed = 0;
    let frame: number;
    const tick = (now: number) => {
      if (previous !== undefined) elapsed += Math.min(now - previous, 50);
      previous = now;
      const t = Math.min(1, elapsed / duration);
      progress.current = target + (start - target) * (1 - t) ** 3;
      timeline.current?.seek(progress.current);
      if (t < 1) frame = requestAnimationFrame(tick);
      else finish();
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [active, open, moving, gesture]);

  function drag(distance: number | null) {
    if (distance === null) {
      setGesture('release');
      return;
    }
    if (gesture !== 'drag') setGesture('drag');
    progress.current = 1 - distance;
    timeline.current?.seek(progress.current);
  }
  return { row, moving, drag };
}
