import { useEffect, useRef, type RefObject } from 'react';
import { directRowOwnsSwipe } from '../../features/chat/directRowSwipe';

/**
 * Phone gestures on the stage:
 * - swipe right on an upper screen (chat, voice, members, settings): the screen follows the finger and closes like Back;
 * - horizontal swipe on the main screen (not on the tab bar): neighbouring tab.
 * Vertical scrolling is unaffected: a gesture starts only when the finger moves sideways clearly more than vertically.
 */
interface Opts {
  onPeek: (on: boolean) => void;
  onServerList?: () => void;
  onServerDrag: (progress: number | null) => void;
  canTab: (dir: -1 | 1) => boolean;
  onTab: (dir: -1 | 1) => void;
}

const START = 10;
/**
 * What appears under the upper screen during a back swipe. Opacity is set on these elements directly: a CSS variable
 * on the stage made Safari restyle the whole app on every finger move.
 */
const UNDER =
  ':scope > .m-under.dim, :scope > .m-under.dim:not(.tabbar) > :not(.m-servers-row), :scope > .m-under.dim .m-servers-row > :not(.srv-stack), :scope > .m-under.dim .m-servers-row > .srv-stack > .sidebar, ' +
  ':scope > .m-settings:has(~ .m-settings.m-slide:not(.out)) > :not(.m-head)';
const PANELS = ':scope > :not(.m-servers-row), :scope > .m-servers-row > :not(.srv-stack), :scope > .m-servers-row > .srv-stack > .sidebar';
const fade = (list: Iterable<HTMLElement>, v: number | null) => {
  for (const n of list) {
    if (v === null) n.style.removeProperty('opacity');
    else n.style.setProperty('opacity', String(v), 'important');
  }
};
const setAccountHeaderProgress = (heads: HTMLElement[], progress: number | null) => {
  for (const head of heads) {
    if (progress === null) head.style.removeProperty('--account-header-swipe');
    else head.style.setProperty('--account-header-swipe', String(progress));
  }
};
/**
 * Settings cards under a settings screen are glass: they are shown or cut at an edge (viewport px) instead of fading,
 * since Safari draws glass with opacity below 1 untinted. Only the cards themselves are cut: a cut on
 * a box around glass would grey that glass too. dx is how far an element will still move before tr ends; edge null
 * releases them. Rects are read before any write.
 */
const wipe = (list: Iterable<HTMLElement>, edge: number | null, tr?: string, dx = 0) => {
  const els = [...list];
  if (edge === null) {
    for (const n of els) (n.style.removeProperty('clip-path'), n.style.removeProperty('transition'));
    return;
  }
  const right = els.map((n) => Math.max(-40, n.getBoundingClientRect().right + dx - edge));
  els.forEach((n, i) => {
    if (tr) n.style.setProperty('transition', tr, 'important');
    n.style.setProperty('clip-path', `inset(-40px ${right[i].toFixed(1)}px -40px -40px)`, 'important');
  });
};
const UNDER_BOX = ':scope > .m-under.dim:not(.tabbar)';
const VOICE_REVEAL = '.m-voice-swipe-bg, .m-voice > .tiles > .tile, .m-voice > .controls-bar > :is(.controls, .join-bar), .m-voice > .join-card';
type VoiceReveal = { node: HTMLElement; right: number };
// Clip each glass surface at the moving chat edge without fading its contents or clipping its parent.
const revealVoice = (items: VoiceReveal[], edge: number, tr?: string) => {
  for (const { node, right } of items) {
    if (tr) node.style.setProperty('transition', `clip-path ${tr}`, 'important');
    node.style.setProperty('clip-path', `inset(-40px ${(right - edge).toFixed(1)}px -40px -40px)`, 'important');
  }
};
const shift = (list: Iterable<HTMLElement>, v: string | null, tr = 'none') => {
  for (const n of list) {
    if (v === null) (n.style.removeProperty('transform'), n.style.removeProperty('transition'));
    else (n.style.setProperty('transform', v, 'important'), n.style.setProperty('transition', tr, 'important'));
  }
};
const SKIP = 'input, textarea, select, [contenteditable], .composer-photos, .emoji-picker, .ci-full:not([data-edge]), .tabbar, .m-call, .m-call-pill, .direct-call-divider, .member-card, .popover-backdrop, .msg-menu, .m-menu, .dialog, .role-grip';

export function useStageSwipes(stage: RefObject<HTMLElement>, opts: Opts) {
  const o = useRef(opts);
  o.current = opts;
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    /** What a move writes to, found once when the gesture starts: queries (some with :has) and rect reads on every move cost frames. */
    type Parts = { w: number; head: HTMLElement | null; accountHeads: HTMLElement[]; under: HTMLElement[]; boxes: HTMLElement[]; cards: HTMLElement[]; body: HTMLElement[]; panels: HTMLElement[]; voiceItems: VoiceReveal[] };
    /** trail: recent finger positions (x, time) for the speed at release. */
    type S = { id: number; x: number; y: number; t: number; kind: 'back' | 'tab'; serverList?: boolean; node: HTMLElement; active: boolean; dx: number; parts?: Parts; trail: [number, number][] };
    let s: S | null = null;
    let swallowClick = false;
    let swipeFrame: number | null = null;
    /** Frost over the lower screen during a back swipe: right under the upper one, at its level, clearing as it moves. */
    let veil: HTMLElement | null = null;
    let voiceBackground: HTMLElement | null = null;
    const veilOn = (node: HTMLElement) => {
      veil?.remove();
      veil = document.createElement('div');
      veil.className = 'm-swipe-veil';
      veil.style.zIndex = getComputedStyle(node).zIndex;
      node.before(veil);
    };
    const veilSet = (p: number, w: number, tr?: string) => {
      if (!veil) return;
      if (tr) veil.style.transition = tr;
      veil.style.opacity = String(1 - p);
      // Only the strip the upper screen has left: under it the screen frosts by itself.
      veil.style.clipPath = `inset(0 ${(w * (1 - p)).toFixed(1)}px 0 0)`;
    };
    const veilOff = () => {
      veil?.remove();
      veil = null;
      voiceBackground?.remove();
      voiceBackground = null;
      for (const n of el.querySelectorAll<HTMLElement>(':scope > [data-frost], .m-voice-chat[data-frost]')) delete n.dataset.frost;
    };

    /**
     * What appears under the leaving screen. With stacked screens (Settings > Blocked) only the previous screen shows;
     * the tab below is hidden (it showed through the settings glass as a shifted mess).
     */
    const underEls = (): HTMLElement[] => {
      // The upper screen is not necessarily last in the markup (voice over other screens comes before them), so take "all but the upper one".
      const top = topSlide();
      const rest = [...el.querySelectorAll<HTMLElement>(':scope > .m-slide:not(.out)')].filter((n) => n !== top);
      if (rest.length) return [];
      return [...el.querySelectorAll<HTMLElement>(UNDER)];
    };
    /** The screen right under the upper one, when screens are stacked. */
    const slideUnder = () => {
      const top = topSlide();
      const rest = [...el.querySelectorAll<HTMLElement>(':scope > .m-slide:not(.out)')].filter((n) => n !== top);
      return rest[rest.length - 1] ?? null;
    };
    /** Cards of the settings screen right under the upper one (see wipe). */
    const cardsUnder = (): HTMLElement[] => {
      const under = slideUnder();
      return under?.matches('.m-settings') ? [...under.querySelectorAll<HTMLElement>(':scope > :not(.m-head) > *')] : [];
    };
    /**
     * Content of another screen right under the upper one (the chat under its info screen). It stays visible under a
     * covering screen, so it is only faded, never cut: a cut on a box around glass would grey that glass.
     */
    const bodyUnder = (): HTMLElement[] => {
      const under = slideUnder();
      const top = topSlide();
      if (!under || under.matches('.m-settings') || top?.matches('.m-full-info')) return [];
      if (top?.matches('[data-account-edit]') && under.matches('.m-members, .m-full-chat')) return [under];
      return [...under.querySelectorAll<HTMLElement>(':scope > :not(.m-head)')];
    };
    /**
     * The lower screen that follows the finger, only when the tab screen sits right under the upper screen. With stacked
     * screens (Settings > Voice) the tab below must not move: it showed through the settings shifted.
     */
    const boxesUnder = () =>
      el.querySelectorAll(':scope > .m-slide:not(.out)').length > 1 ? [] : [...el.querySelectorAll<HTMLElement>(UNDER_BOX)];
    /** Release everything the gesture held manually (if it broke off and neither up nor cancel ever came). */
    const resetAll = () => {
      if (swipeFrame !== null) {
        cancelAnimationFrame(swipeFrame);
        swipeFrame = null;
      }
      for (const n of el.querySelectorAll<HTMLElement>(':scope > .m-slide, :scope > .m-slide > .m-head, :scope > .m-under, .m-voice-chat, .m-servers .srv-stack')) {
        n.style.removeProperty('transform');
        n.style.removeProperty('transition');
        n.style.removeProperty('--account-header-swipe');
        if (n.matches('.m-full')) n.style.removeProperty('opacity');
        delete n.dataset.swiping;
      }
      fade(el.querySelectorAll<HTMLElement>(UNDER), null);
      for (const u of el.querySelectorAll<HTMLElement>(UNDER)) u.style.removeProperty('transition');
      for (const n of el.querySelectorAll<HTMLElement>(':scope > .m-under')) fade(n.querySelectorAll<HTMLElement>(PANELS), null);
      wipe(el.querySelectorAll<HTMLElement>(':scope > .m-settings > :not(.m-head) > *'), null);
      wipe(el.querySelectorAll<HTMLElement>(VOICE_REVEAL), null);
      fade(el.querySelectorAll<HTMLElement>(':scope > .m-settings > :not(.m-head) > *'), null);
      for (const b of el.querySelectorAll<HTMLElement>(':scope > .m-slide:not(.m-settings) > :not(.m-head)')) {
        b.style.removeProperty('opacity');
        b.style.removeProperty('transition');
      }
      for (const u of el.querySelectorAll<HTMLElement>(UNDER)) u.style.removeProperty('transition');
      delete el.dataset.swipe;
      delete el.dataset.swiped;
      el.style.removeProperty('--out-t');
      veilOff();
    };
    const topSlide = () => {
      // Voice opened from the widget over other screens comes earlier in the markup but is on top.
      const over = el.querySelector<HTMLElement>(':scope > .m-slide.m-over:not(.out)');
      if (over) return over;
      const list = el.querySelectorAll<HTMLElement>(':scope > .m-slide:not(.out)');
      return list[list.length - 1] ?? null;
    };

    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (s) {
        // The previous gesture never finished (iOS sometimes sends neither pointerup nor pointercancel);
        // this used to stop swipes from working entirely and left screens shifted.
        if (s.id === e.pointerId) return;
        const was = s;
        s = null;
        if (was.active) {
          if (was.serverList) o.current.onServerDrag(null);
          resetAll();
          o.current.onPeek(false);
        }
      }
      const t = e.target as HTMLElement;
      if (t.closest(SKIP) || directRowOwnsSwipe(t, e.clientX)) return;
      const slide = topSlide();
      if (slide) {
        if (!slide.contains(t)) return;
        const voiceChat = slide.matches('.m-full-voice') ? slide.querySelector<HTMLElement>(':scope > .m-voice-chat.m-slide:not(.out)') : null;
        s = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, kind: 'back', node: voiceChat ?? slide, active: false, dx: 0, trail: [] };
        return;
      }
      const screen = t.closest<HTMLElement>('.m-stage > .m-under:not(.tabbar)');
      if (!screen || screen.parentElement !== el) return;
      const serverList = !!o.current.onServerList && !!t.closest('.m-servers .srv-stack > .sidebar');
      s = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, kind: 'tab', serverList, node: screen, active: false, dx: 0, trail: [] };
    };

    const toServerList = (gesture: S, dir: -1 | 1) => dir === -1 && gesture.serverList ? o.current.onServerList : undefined;

    let serverProgress = 0;
    let serverFrameTime = 0;
    const paintSwipe = (gesture: S) => {
      const P = gesture.parts!;
      const w = P.w;
      const x = gesture.dx;
      if (gesture.kind === 'back') {
        // React mounts the tab underneath after onPeek; bind it once it exists.
        if (!gesture.node.matches('.m-voice-chat') && !P.boxes.length) {
          const mounted = boxesUnder();
          if (mounted.length) {
            P.boxes = mounted;
            P.under = underEls();
          }
        }
        gesture.node.style.transform = `translateX(${x}px)`;
        if (P.head) P.head.style.transform = `translateX(${-x}px)`;
        const p = Math.min(1, x / w);
        setAccountHeaderProgress(P.accountHeads, p);
        fade(P.under, p);
        veilSet(p, w);
        // The lower screen follows the finger (as in iOS) instead of sitting shifted.
        shift(P.boxes, `translateX(${(-22 * (1 - p)).toFixed(2)}%)`);
        // Faded like any lower screen, or their sharp text shows through the clearing frost. Under the frost Safari's
        // grey glass at opacity below 1 does not show.
        fade(P.cards, p);
        fade(P.body, p);
        revealVoice(P.voiceItems, x);
      } else {
        if (gesture.serverList) {
          // A flick can span the whole screen between pointer events. Keep the visual
          // position separate from the real distance used to decide whether to go back.
          const now = performance.now();
          const step = Math.min(32, now - serverFrameTime) / 200;
          serverFrameTime = now;
          const target = Math.min(1, x / w);
          serverProgress = Math.max(serverProgress - step, Math.min(target, serverProgress + step));
          o.current.onServerDrag(serverProgress);
          if (serverProgress !== target) schedulePaint(gesture);
          return;
        }
        const dir = x < 0 ? 1 : -1;
        const k = o.current.canTab(dir) ? 0.12 : 0.05;
        gesture.node.style.transform = `translateX(${x * k}px)`;
        // Fade the panels themselves: opacity on the whole screen would cut the glass off from its backdrop.
        fade(P.panels, 1 - Math.min(0.35, (Math.abs(x) / w) * 0.5));
      }
    };

    const schedulePaint = (gesture: S) => {
      if (swipeFrame !== null) return;
      swipeFrame = requestAnimationFrame(() => {
        swipeFrame = null;
        if (s === gesture) paintSwipe(gesture);
      });
    };

    const move = (e: PointerEvent) => {
      if (!s || e.pointerId !== s.id) return;
      if (!s.active && (document.documentElement.classList.contains('ch-grabbing') || el.querySelector('[data-rail-dragging], [data-server-lifted], [data-server-folding]'))) {
        s = null;
        return;
      }
      const dx = e.clientX - s.x;
      const dy = e.clientY - s.y;
      if (!s.active) {
        // The finger moves in an arc: count the swipe as soon as horizontal travel exceeds vertical.
        if (Math.abs(dy) > START && Math.abs(dy) > Math.abs(dx)) return void (s = null);
        if (Math.abs(dx) < START || Math.abs(dx) <= Math.abs(dy)) return;
        if (s.kind === 'back' && dx < 0) return void (s = null);
        s.active = true;
        window.getSelection()?.removeAllRanges();
        // The keyboard goes down first, so the screen does not jump under the finger when it closes.
        const typing = document.activeElement as HTMLElement | null;
        if (typing?.matches('input, textarea, [contenteditable]')) typing.blur();
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        if (s.kind === 'back') {
          const voiceChat = s.node.matches('.m-voice-chat');
          if (voiceChat) {
            voiceBackground = document.createElement('div');
            voiceBackground.className = 'm-voice-swipe-bg';
            s.node.parentElement?.prepend(voiceBackground);
          } else if (!slideUnder()) {
            o.current.onPeek(true);
          }
          el.dataset.swipe = 'back';
          s.node.dataset.swiping = '';
          // The screen's own frost blurs only during the gesture and its ending: a constant blur slowed theme changes.
          s.node.dataset.frost = '';
          // The attachment screen already frosts the chat up to its moving edge.
          if (!voiceChat && !s.node.matches('.m-full-info')) veilOn(s.node);
          const head = s.node.querySelector<HTMLElement>(':scope > .m-head');
          const callHead = s.node.classList.contains('account-over-call')
            ? slideUnder()?.querySelector<HTMLElement>(':scope.with-direct-call > .m-head')
            : null;
          const stageLeft = voiceChat ? el.getBoundingClientRect().left : 0;
          const voiceItems = voiceChat && s.node.parentElement
            ? [...s.node.parentElement.querySelectorAll<HTMLElement>(VOICE_REVEAL)].map((node) => ({ node, right: node.getBoundingClientRect().right - stageLeft }))
            : [];
          s.parts = {
            w: el.clientWidth || 1,
            head,
            accountHeads: head && callHead ? [head, callHead] : [],
            under: voiceChat ? [] : underEls(),
            boxes: voiceChat ? [] : boxesUnder(),
            cards: voiceChat ? [] : cardsUnder(),
            body: voiceChat ? [] : bodyUnder(),
            panels: [],
            voiceItems,
          };
          if (s.node.matches('[data-account-edit]')) fade(s.parts.body.filter((node) => node.matches('.m-full')), 0);
          // The upper screen frosts what lies under it, so the cards show whole and blurred, as under the chat.
          wipe(s.parts.cards, Infinity);
        } else {
          el.dataset.swipe = 'tab';
          if (dx <= 0) s.serverList = false;
          if (s.serverList) {
            serverProgress = 0;
            serverFrameTime = performance.now();
          }
          s.parts = { w: el.clientWidth || 1, head: null, accountHeads: [], under: [], boxes: [], cards: [], body: [], panels: [...s.node.querySelectorAll<HTMLElement>(PANELS)], voiceItems: [] };
        }
      }
      e.preventDefault();
      let x = e.clientX - s.x;
      if (s.kind === 'back' || s.serverList) x = Math.max(0, x);
      s.trail.push([x, e.timeStamp]);
      if (s.trail.length > 8) s.trail.shift();
      if (x === s.dx) return;
      s.dx = x;
      schedulePaint(s);
    };

    const finish = (e: PointerEvent, cancelled: boolean) => {
      if (!s || e.pointerId !== s.id) return;
      const cur = s;
      s = null;
      if (!cur.active) return;
      if (swipeFrame !== null) {
        cancelAnimationFrame(swipeFrame);
        swipeFrame = null;
        if (!cur.serverList) paintSwipe(cur);
      }
      const swallow = () => {
        swallowClick = true;
        window.setTimeout(() => (swallowClick = false), 0);
      };
      const w = el.clientWidth || 1;
      const v = cur.dx / Math.max(1, e.timeStamp - cur.t);
      // Speed over the last ~80 ms, px/ms: the average over the whole gesture misses a slow drag ending in a flick.
      const recent = cur.trail.filter(([, t]) => e.timeStamp - t < 80);
      const [x0, t0] = recent[0] ?? [cur.dx, e.timeStamp];
      const vEnd = recent.length > 1 ? (cur.dx - x0) / Math.max(1, e.timeStamp - t0) : 0;
      const n = cur.node;
      if (cur.kind === 'back') {
        const voiceChat = n.matches('.m-voice-chat');
        const voiceItems = cur.parts?.voiceItems ?? [];
        const head = n.querySelector<HTMLElement>(':scope > .m-head');
        const accountHeads = cur.parts?.accountHeads ?? [];
        // The screen is long open: dropping "animation: none" with the gesture must not replay its entry animation.
        n.dataset.settled = '';
        delete el.dataset.swipe;
        const go = !cancelled && (cur.dx > w * 0.28 || (Math.max(v, vEnd) > 0.38 && cur.dx > 24));
        if (go) {
          // Slides further from where it was released (see @keyframes m-slide-out) at the finger's speed, without
          // stopping first: linear, timed so the remaining distance takes as long as the finger would.
          const ms = Math.round(Math.min(160, Math.max(75, (w - cur.dx) / Math.max(2.4, vEnd))));
          const out = `${ms}ms linear`;
          el.style.setProperty('--out-t', out);
          n.style.setProperty('--swipe-x', `${cur.dx}px`);
          // The inline transform stays until the leaving animation (which overrides it) starts: cleared, the screen
          // jumped back for a frame.
          // The lower screen is almost visible: finish smoothly without its own "return" animation;
          // resetting opacity used to make everything under the screen flash.
          const under = voiceChat ? [] : underEls();
          const cards = voiceChat ? [] : cardsUnder();
          const boxes = voiceChat ? [] : boxesUnder();
          el.dataset.swiped = String(ms);
          setAccountHeaderProgress(accountHeads, 1);
          // Everything clears on the curve of the screen sliding out, otherwise the lower screen turns sharp before it leaves.
          for (const u of under) u.style.setProperty('transition', `opacity ${out}`, 'important');
          fade(under, 1);
          // The frost covers the whole lower screen at once (the leaving screen hides the rest): a clip following the
          // screen lagged behind it on the iPhone and left a sharp band.
          veilSet(1, w, `opacity ${out}`);
          const body = voiceChat ? cur.parts!.body : bodyUnder();
          wipe(cards, Infinity, `clip-path ${out}, opacity ${out}`);
          fade(cards, 1);
          for (const b of body) b.style.setProperty('transition', `opacity ${out}`, 'important');
          fade(body, 1);
          revealVoice(voiceItems, w, out);
          shift(boxes, 'none', `transform ${out}`);
          (voiceChat ? n.parentElement : n)?.querySelector<HTMLButtonElement>(':scope > .m-head .pill-btn')?.click();
          swallow();
          window.setTimeout(() => {
            o.current.onPeek(false);
            fade(under, null);
            for (const u of under) u.style.removeProperty('transition');
            wipe(cards, null);
            fade(cards, null);
            fade(body, null);
            for (const b of body) b.style.removeProperty('transition');
            shift(boxes, null);
            veilOff();
            delete el.dataset.swiped;
            el.style.removeProperty('--out-t');
            setAccountHeaderProgress(accountHeads, null);
            delete n.dataset.swiping;
            wipe(voiceItems.map(({ node }) => node), null);
            if (n.isConnected) n.style.transform = '';
            if (head?.isConnected) head.style.transform = '';
          }, ms + 32);
        } else {
          n.style.transition = 'transform .26s cubic-bezier(.2, .8, .2, 1)';
          n.style.transform = 'translateX(0)';
          if (head) {
            head.style.transition = n.style.transition;
            head.style.transform = 'translateX(0)';
          }
          swallow();
          el.dataset.swipe = 'cancel';
          setAccountHeaderProgress(accountHeads, 0);
          const under = voiceChat ? [] : underEls();
          const cards = voiceChat ? [] : cardsUnder();
          const boxes = voiceChat ? [] : boxesUnder();
          fade(under, 0);
          veilSet(0, w, 'opacity .26s ease, clip-path .26s cubic-bezier(.2, .8, .2, 1)');
          // The cards are covered and blurred by now: a short fade does not show Safari's grey glass.
          for (const c of cards) c.style.setProperty('transition', 'opacity .26s ease', 'important');
          fade(cards, 0);
          const body = voiceChat ? cur.parts!.body : bodyUnder();
          for (const b of body) b.style.setProperty('transition', 'opacity .26s ease', 'important');
          fade(body, n.classList.contains('account-over-call') || body.some((node) => node.matches('.m-full')) ? 0 : 1);
          revealVoice(voiceItems, 0, '.26s cubic-bezier(.2, .8, .2, 1)');
          shift(boxes, 'translateX(-22%)', 'transform .26s cubic-bezier(.2, .8, .2, 1)');
          window.setTimeout(() => {
            fade(under, null);
            wipe(cards, null);
            fade(cards, null);
            fade(body, null);
            for (const b of body) b.style.removeProperty('transition');
            shift(boxes, null);
            veilOff();
            n.style.transition = '';
            n.style.transform = '';
            delete n.dataset.swiping;
            wipe(voiceItems.map(({ node }) => node), null);
            if (head) head.style.transition = head.style.transform = '';
            delete el.dataset.swipe;
            setAccountHeaderProgress(accountHeads, null);
            o.current.onPeek(false);
          }, 260);
        }
        return;
      }
      delete el.dataset.swipe;
      swallow();
      const dir: -1 | 1 = cur.dx < 0 ? 1 : -1;
      const openServerList = toServerList(cur, dir);
      const go = !cancelled && (openServerList || o.current.canTab(dir)) && (Math.abs(cur.dx) > w * 0.25 || (Math.max(Math.abs(v), Math.abs(vEnd)) > 0.38 && Math.abs(cur.dx) > 24));
      if (cur.serverList) {
        if (go) openServerList?.();
        o.current.onServerDrag(null);
      } else if (go) {
        n.style.transition = n.style.transform = '';
        fade(n.querySelectorAll<HTMLElement>(PANELS), null);
        o.current.onTab(dir);
      } else {
        n.style.transition = 'transform .26s cubic-bezier(.2, .8, .2, 1)';
        n.style.transform = '';
        fade(n.querySelectorAll<HTMLElement>(PANELS), null);
        window.setTimeout(() => (n.style.transition = ''), 260);
      }
    };

    const up = (e: PointerEvent) => finish(e, false);
    const cancel = (e: PointerEvent) => finish(e, true);
    // After a gesture, lifting the finger must not tap what is under it (channel, message).
    const click = (e: MouseEvent) => {
      if (!swallowClick) return;
      e.preventDefault();
      e.stopPropagation();
    };

    // Safari decides "this is a scroll" from the first finger moves and then takes the gesture (pointercancel);
    // while the finger moves more sideways than vertically, or our swipe is running, scrolling is not handed to the browser.
    let t0: { x: number; y: number } | null = null;
    const tstart = (e: TouchEvent) => {
      const t = e.touches[0];
      t0 = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY } : null;
    };
    // Fallback end: the finger is up but pointerup/pointercancel never came, so finish the gesture ourselves.
    const tend = (e: TouchEvent) => {
      if (e.touches.length) return;
      const cur = s;
      if (!cur) return;
      const ts = e.timeStamp;
      window.setTimeout(() => {
        if (s === cur) finish({ pointerId: cur.id, timeStamp: ts } as PointerEvent, e.type === 'touchcancel');
      }, 50);
    };
    const tmove = (e: TouchEvent) => {
      if (!s || !t0 || e.touches.length !== 1) return;
      if (s.active) return void (e.cancelable && e.preventDefault());
      const t = e.touches[0];
      const dx = t.clientX - t0.x;
      const dy = t.clientY - t0.y;
      if (s.kind === 'back' && dx < 0) return;
      // Only clearly sideways: iOS remembers a cancelled first move for the whole gesture and lists stopped scrolling.
      if (Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy) * 1.3 && e.cancelable) e.preventDefault();
    };
    el.addEventListener('touchstart', tstart, { passive: true });
    el.addEventListener('touchmove', tmove, { passive: false });
    window.addEventListener('touchend', tend, { passive: true });
    window.addEventListener('touchcancel', tend, { passive: true });
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move, { passive: false });
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('click', click, true);
    return () => {
      if (swipeFrame !== null) cancelAnimationFrame(swipeFrame);
      el.removeEventListener('touchstart', tstart);
      el.removeEventListener('touchmove', tmove);
      window.removeEventListener('touchend', tend);
      window.removeEventListener('touchcancel', tend);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('click', click, true);
    };
  }, [stage]);
}
