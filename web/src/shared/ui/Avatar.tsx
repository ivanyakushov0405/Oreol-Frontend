import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { useUser, type ImageFraming } from '../api';
import { avatarGradient, initials, type Status } from '../model';

function dotStyle(size: number): CSSProperties {
  const d = size <= 28 ? 8 : size <= 34 ? 10 : size <= 38 ? 11 : size <= 48 ? 13 : Math.round(size * 0.275);
  return {
    '--avatar-dot-size': `${size === 72 ? 19.5 : d + 4}px`,
    '--avatar-dot-offset': size === 72 ? '0px' : '-2px',
  } as CSSProperties;
}

/** Avatar images already loaded (true) or broken (false); unknown ones show the letter until they load. */
const loaded = new Map<string, boolean>();
const loading = new Map<string, Promise<void>>();

function preloadAvatar(url: string) {
  const pending = loading.get(url);
  if (pending) return pending;
  const request = new Promise<boolean>((resolve) => {
    const img = new Image();
    img.onload = () => resolve(true);
    img.onerror = () => resolve(false);
    img.src = url;
  }).then((ok) => {
    loaded.set(url, ok);
    loading.delete(url);
  });
  loading.set(url, request);
  return request;
}

function useLoaded(url?: string | null) {
  const [, setRevision] = useState(0);
  const ready = !!url && loaded.get(url) === true;
  useEffect(() => {
    if (!url || ready || loaded.get(url) === false) return;
    let alive = true;
    const request = loaded.get(url) ? Promise.resolve() : preloadAvatar(url);
    void request.then(() => {
      if (alive) setRevision((value) => value + 1);
    });
    return () => {
      alive = false;
    };
  }, [url, ready]);
  return ready;
}

export function Avatar({
  name,
  size = 34,
  status,
  speaking,
  fallbackAvatar,
  framing,
  imageRef,
  overlay,
}: {
  name: string;
  size?: number;
  status?: Status;
  speaking?: boolean;
  fallbackAvatar?: string;
  framing?: ImageFraming;
  imageRef?: Ref<HTMLImageElement>;
  overlay?: ReactNode;
}) {
  const user = useUser(name);
  const url = user ? user.avatar : fallbackAvatar;
  // Until the picture loads, or if it fails, the generated letter on a gradient shows instead of an empty circle.
  const img = useLoaded(url) ? url : null;
  const imageFraming = framing ?? user?.avatarFraming;
  const framedImage = img && imageFraming ? <FramedImage src={img} framing={imageFraming} imageRef={imageRef} /> : null;
  const background = framedImage ? undefined : img ? `center / cover no-repeat url("${img}")` : avatarGradient(name);
  // The status dot pops only when the status changes, not on first show
  // (the class stays after the first change; the dot is re-keyed only on a new status, so re-renders do not replay it).
  const prevStatus = useRef(status);
  const statusChanged = useRef(false);
  if (prevStatus.current !== status) {
    statusChanged.current = true;
    prevStatus.current = status;
  }
  return (
    <span
      className={'avatar' + (speaking ? ' speaking' : '') + (img ? ' has-img' : '') + (status ? ' status-cutout' : '')}
      style={{
        width: size,
        height: size,
        background: status ? undefined : background,
        fontSize: Math.round(size * 0.38),
        ...(status ? dotStyle(size) : {}),
      }}
      aria-hidden="true"
    >
      {status || framedImage
        ? <span className="avatar-face" style={{ background }}>{framedImage ?? (!img && initials(name))}</span>
        : !img && initials(name)}
      {overlay}
      {status && <i key={status} className={`status-dot status-${status}` + (statusChanged.current ? ' dot-pop' : '')} />}
    </span>
  );
}

export const DEFAULT_IMAGE_FRAMING: ImageFraming = { x: 50, y: 50, zoom: 100 };

export function FramedImage({ src, framing: { x, y, zoom }, imageRef }: {
  src: string; framing: ImageFraming; imageRef?: Ref<HTMLImageElement>;
}) {
  const position = `${x}% ${y}%`;
  return <img ref={imageRef} className="profile-framed-image" src={src} alt="" draggable={false}
    style={{ objectPosition: position, transformOrigin: position, transform: `scale(${zoom / 100})` }} />;
}

export function Banner({ name, as: Element = 'div', imageOnly, fallbackBanner, framing, imageRef, className, ...rest }: {
  name: string; as?: 'div' | 'span'; imageOnly?: boolean; fallbackBanner?: string; framing?: ImageFraming;
  imageRef?: Ref<HTMLImageElement>;
} & React.HTMLAttributes<HTMLElement>) {
  const user = useUser(name);
  const img = user ? user.banner : fallbackBanner;
  if (!img && imageOnly) return null;
  return <Element className={['banner', img && 'has-img', className].filter(Boolean).join(' ')} {...rest}>
    {img && <FramedImage src={img} framing={framing ?? user?.bannerFraming ?? DEFAULT_IMAGE_FRAMING} imageRef={imageRef} />}
  </Element>;
}

const tintCache = new Map<string, string>();
export function useImageTint(url?: string | null) {
  const [tint, setTint] = useState<string | null>(() => (url ? tintCache.get(url) ?? null : null));
  useEffect(() => {
    if (!url) return setTint(null);
    const hit = tintCache.get(url);
    if (hit) return setTint(hit);
    let alive = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 16;
        const g = c.getContext('2d', { willReadFrequently: true });
        if (!g) return;
        // Average color of the top part, which borders the fill above the banner.
        g.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight * 0.5, 0, 0, 16, 16);
        const d = g.getImageData(0, 0, 16, 16).data;
        let r = 0, gr = 0, b = 0;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; gr += d[i + 1]; b += d[i + 2]; }
        const n = d.length / 4;
        const v = `rgb(${Math.round(r / n)}, ${Math.round(gr / n)}, ${Math.round(b / n)})`;
        tintCache.set(url, v);
        if (alive) setTint(v);
      } catch {
        /* cross-origin image without CORS: the default gradient stays */
      }
    };
    img.src = url;
    return () => {
      alive = false;
    };
  }, [url]);
  return tint;
}

export function BannerTop({ name }: { name: string }) {
  const img = useUser(name)?.banner;
  const tint = useImageTint(img);
  return (
    <div
      className="banner-top"
      style={tint ? { background: `linear-gradient(to bottom, color-mix(in srgb, ${tint} 62%, #000), ${tint})` } : undefined}
    />
  );
}
