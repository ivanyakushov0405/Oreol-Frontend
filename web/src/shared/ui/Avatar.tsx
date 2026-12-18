import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useUser } from '../api';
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
function useLoaded(url?: string | null) {
  const [ok, setOk] = useState(() => (url ? loaded.get(url) === true : false));
  useEffect(() => {
    if (!url) return setOk(false);
    const known = loaded.get(url);
    if (known !== undefined) return setOk(known);
    setOk(false);
    let alive = true;
    const img = new Image();
    img.onload = () => {
      loaded.set(url, true);
      if (alive) setOk(true);
    };
    img.onerror = () => loaded.set(url, false);
    img.src = url;
    return () => {
      alive = false;
    };
  }, [url]);
  return ok;
}

export function Avatar({
  name,
  size = 34,
  status,
  speaking,
  fallbackAvatar,
}: {
  name: string;
  size?: number;
  status?: Status;
  speaking?: boolean;
  fallbackAvatar?: string;
}) {
  const user = useUser(name);
  const url = user ? user.avatar : fallbackAvatar;
  // Until the picture loads, or if it fails, the generated letter on a gradient shows instead of an empty circle.
  const img = useLoaded(url) ? url : null;
  const background = img ? `center / cover no-repeat url("${img}")` : avatarGradient(name);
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
      {status ? <span className="avatar-face" style={{ background }}>{!img && initials(name)}</span> : !img && initials(name)}
      {status && <i key={status} className={`status-dot status-${status}` + (statusChanged.current ? ' dot-pop' : '')} />}
    </span>
  );
}

export function Banner({ name, ...rest }: { name: string } & React.HTMLAttributes<HTMLDivElement>) {
  const img = useUser(name)?.banner;
  return <div className={'banner' + (img ? ' has-img' : '')} style={img ? { backgroundImage: `url("${img}")` } : undefined} {...rest} />;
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
