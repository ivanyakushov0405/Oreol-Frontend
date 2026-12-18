const posters = new Map<string, string>();
type PosterRequest = { promise: Promise<string | undefined>; signals: Set<AbortSignal>; keep: boolean };
const pending = new Map<string, PosterRequest>();
const idlePlayers = new Map<string, HTMLVideoElement>();
const playerSessions = new WeakMap<HTMLVideoElement, number>();
const activePreviews = new Set<() => void>();
const queue: (() => void)[] = [];
let running = 0;
let session = 0;
let resumeTimer = 0;

export const videoPreviewUrl = (url: string) => `${url}#t=0.1`;

export function cachedVideoPoster(url: string) {
  const poster = posters.get(url);
  if (poster) {
    posters.delete(url);
    posters.set(url, poster);
  }
  return poster;
}

export function rememberVideoPoster(url: string, video: HTMLVideoElement) {
  if (playerSessions.has(video) && playerSessions.get(video) !== session) return;
  const cached = cachedVideoPoster(url);
  if (cached) return cached;
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 480 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const poster = canvas.toDataURL('image/jpeg', 0.8);
    posters.set(url, poster);
    if (posters.size > 320) posters.delete(posters.keys().next().value!);
    return poster;
  } catch {
    return;
  }
}

function dispose(video: HTMLVideoElement) {
  video.pause();
  video.removeAttribute('src');
  video.load();
}

const screenMoving = () => !!document.querySelector('.m-stage:is([data-swipe], [data-swiped]), .m-direct-enter, .m-stage .m-slide.out');

function pump() {
  if (queue.length && screenMoving()) {
    if (!resumeTimer) resumeTimer = window.setTimeout(() => { resumeTimer = 0; pump(); }, 100);
    return;
  }
  while (running < 2 && queue.length) queue.shift()!();
}

/** Load only the first frame; every chat and gallery shares this request and the resulting image. */
export function loadVideoPoster(url: string, signal?: AbortSignal): Promise<string | undefined> {
  const cached = cachedVideoPoster(url);
  if (cached) return Promise.resolve(cached);
  const existing = pending.get(url);
  if (existing) {
    if (signal) existing.signals.add(signal);
    else existing.keep = true;
    return existing.promise;
  }
  const generation = session;
  const signals = new Set(signal ? [signal] : []);
  const request = new Promise<string | undefined>((resolve) => {
    queue.push(() => {
      if (generation !== session || cachedVideoPoster(url) || (!pending.get(url)?.keep && [...signals].every((item) => item.aborted))) {
        resolve(generation === session ? cachedVideoPoster(url) : undefined);
        return;
      }
      running++;
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'metadata';
      let finished = false;
      let captureTimer = 0;
      const done = (poster?: string) => {
        if (finished) return;
        finished = true;
        activePreviews.delete(done);
        window.clearTimeout(timer);
        window.clearTimeout(captureTimer);
        video.onloadedmetadata = video.onloadeddata = video.onseeked = video.onerror = null;
        dispose(video);
        running--;
        resolve(poster);
        pump();
      };
      activePreviews.add(done);
      const capture = () => {
        if (generation !== session) return done();
        if (video.seeking) return;
        if (screenMoving()) {
          if (!captureTimer) captureTimer = window.setTimeout(() => { captureTimer = 0; capture(); }, 100);
          return;
        }
        const poster = rememberVideoPoster(url, video);
        if (poster) done(poster);
      };
      const timer = window.setTimeout(() => done(), 12000);
      video.onloadedmetadata = () => {
        capture();
        if (!finished && !video.seeking && video.readyState < 2) {
          video.preload = 'auto';
          try { video.currentTime = Math.min(0.1, Number.isFinite(video.duration) ? video.duration / 2 : 0.1); }
          catch { done(); }
        }
      };
      video.onloadeddata = video.onseeked = capture;
      video.onerror = () => done();
      video.src = videoPreviewUrl(url);
      video.load();
    });
  });
  const job = { promise: request, signals, keep: !signal };
  pending.set(url, job);
  void request.finally(() => {
    if (pending.get(url) === job) pending.delete(url);
  });
  pump();
  return request;
}

/** Keep a few paused native players with their buffered ranges for quick reopening. */
export function acquireVideo(url: string) {
  const video = idlePlayers.get(url) ?? document.createElement('video');
  idlePlayers.delete(url);
  playerSessions.set(video, session);
  video.controls = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.poster = cachedVideoPoster(url) ?? '';
  if (!video.src || video.error) video.src = url;
  else if (video.currentTime > 0) video.currentTime = 0;
  return video;
}

export function releaseVideo(url: string, video: HTMLVideoElement) {
  video.pause();
  video.remove();
  if (playerSessions.get(video) !== session || video.error) return dispose(video);
  const old = idlePlayers.get(url);
  if (old) dispose(old);
  idlePlayers.delete(url);
  idlePlayers.set(url, video);
  if (idlePlayers.size > 3) {
    const [key, evicted] = idlePlayers.entries().next().value!;
    idlePlayers.delete(key);
    dispose(evicted);
  }
}

export function clearVideoMedia() {
  session++;
  posters.clear();
  pending.clear();
  idlePlayers.forEach(dispose);
  idlePlayers.clear();
  for (const cancel of [...activePreviews]) cancel();
  pump();
}
