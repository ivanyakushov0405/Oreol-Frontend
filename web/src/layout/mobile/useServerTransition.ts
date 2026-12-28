import { useLayoutEffect, useRef, useState } from 'react';
import { SCROLL_EDGE_FADE } from '../../shared/ui/useScrollEdgeFade';

const DURATION = 280;
const LABELS_HIDDEN = .78;
const ADD_START = .95;

// Both layouts are mounted only for the transition. Measure once, then scrub the same timeline in either direction.
function serverTimeline(row: HTMLElement) {
  const home = row.querySelector<HTMLElement>('.rail-expanded');
  const rail = row.querySelector<HTMLElement>('.rail:not(.rail-expanded)');
  const channels = row.querySelector<HTMLElement>('.srv-stack');
  if (!home || !rail || !channels) return;
  const bounds = row.getBoundingClientRect();
  const viewport = (panel: HTMLElement) => {
    const list = panel.querySelector('.rail-scroll')!;
    const rect = list.getBoundingClientRect();
    return {
      top: rect.top, bottom: rect.bottom,
      mask: {
        '--flight-top': `${rect.top - bounds.top}px`,
        '--flight-start': `${list.scrollTop > 1 ? SCROLL_EDGE_FADE : 0}px`,
      },
      bottomMask: {
        '--flight-bottom': `${bounds.bottom - rect.bottom}px`,
        '--flight-end': `${list.scrollHeight - list.clientHeight - list.scrollTop > 1 ? SCROLL_EDGE_FADE : 0}px`,
      },
    };
  };
  const homeList = viewport(home);
  const compactList = viewport(rail);
  const origins = new Map<string, { button: HTMLElement; infoLeft: number; icon: DOMRect; voice?: DOMRect; unread?: DOMRect }>();
  for (const button of home.querySelectorAll<HTMLElement>('.server-list-row[data-server-id]')) {
    origins.set(button.dataset.serverId!, {
      button,
      infoLeft: button.querySelector('.server-list-info')!.getBoundingClientRect().left,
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
  // Resize the panel itself so its shadow and rounded rim stay outside the content clip.
  const contents = Array.from(home.children, child => [child, getComputedStyle(child).width] as const);
  const list = home.querySelector('.rail-scroll')!;
  const overlap = parseFloat(getComputedStyle(list).paddingTop);
  const listEdge = (extra: number) => ({
    marginTop: `${-overlap - extra}px`, paddingTop: `${overlap + extra}px`,
  });
  for (const [child, width] of contents) animate(child, { width }, { width });
  // Extend the scrollport without shifting its rows as the header leaves.
  animate(list, listEdge(0), listEdge(homeList.top - compactList.top));
  animate(home, { right: '0px' }, { right: `${inset}px` });
  animate(channels, { transform: `translateX(${inset}px)` }, { transform: 'translateX(0)' });
  for (const part of home.querySelectorAll('.ch-head, .direct-search')) {
    animate(part, { opacity: 1, transform: 'translateY(0)' }, { opacity: 0, offset: .62 }, { opacity: 0, transform: 'translateY(-104px)' });
  }
  const add = rail.querySelector(':scope > .rail-add');
  // The cubic ease-out leaves about 100 ms for the last 5% of travel.
  if (add) animate(add,
    { opacity: 0, transform: 'translateY(6px) scale(.65)' },
    { opacity: 0, transform: 'translateY(6px) scale(.65)', offset: ADD_START },
    { opacity: 1, transform: 'translateY(-3px) scale(1.06)', offset: .996 },
    { opacity: 1, transform: 'translateY(0) scale(1)' });

  // The two scrollports can have different offsets and masks. Fly the icons above both.
  const layer = document.createElement('div');
  layer.className = 'server-flights';
  layer.inert = true;
  row.appendChild(layer);
  animate(layer, homeList.mask, compactList.mask);
  // Only reserve space for the add button once the labels have disappeared.
  animate(layer, homeList.bottomMask,
    { ...homeList.bottomMask, offset: LABELS_HIDDEN },
    { ...compactList.bottomMask, offset: ADD_START },
    compactList.bottomMask);
  for (const { icon, origin, to, voice, unread } of targets) {
    const from = origin?.icon;
    if (origin && from) {
      const info = origin.button.querySelector('.server-list-info')!;
      const section = origin.button.closest('.server-list-section')!;
      const fold = section.querySelector('.server-list-voice-fold');
      if (fold) animate(fold, { transform: 'translateY(0)', opacity: 1 }, { opacity: 0, offset: .55 },
        { transform: 'translateY(-39px)', opacity: 0 });
      animate(section,
        { transform: 'translateY(0)', opacity: 1 },
        { opacity: 1, offset: .24 },
        { opacity: 0, offset: LABELS_HIDDEN },
        { transform: `translateY(${to.top - from.top}px)`, opacity: 0 });
      // Keep the text clip behind the moving avatar so its curved edge covers the letters.
      const labelFrame = (avatar: DOMRect, shift: number) => ({
        transform: `translateX(${shift}px)`,
        clipPath: `inset(0 0 0 ${avatar.left + avatar.width / 2 - origin.infoLeft - shift}px)`,
      });
      animate(info, labelFrame(from, 0), labelFrame(to, -128));
    }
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
