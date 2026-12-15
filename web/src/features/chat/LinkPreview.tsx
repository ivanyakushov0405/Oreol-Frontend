import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../shared/api';
import { ServerInviteErrorCard, InviteServerCard, InviteServerSkeleton, hasInviteErrorCard, type ServerInvitePreview } from '../servers/ServerCard';
import { INVITE_UNAVAILABLE, cachedInviteFailure, cachedInvitePreview, invitePreviewPath, loadInvitePreview, openInviteLink } from '../servers/inviteLink';
import { SERVER_DELETED } from '../../shared/model';
import { t } from '../../shared/i18n';
import { readPreview, savePreview } from '../../shared/previewCache';

interface Preview {
  url: string;
  title: string;
  description: string;
  image: string | null;
  site: string;
  gif?: boolean;
  w?: number | null;
  h?: number | null;
}

const cache = new Map<string, { result: Promise<Preview | null>; preview?: Preview | null }>();
function load(url: string) {
  const cached = cache.get(url);
  if (cached) return cached.result;
  const entry: { result: Promise<Preview | null>; preview?: Preview | null } = {
    result: api<Preview>(`/api/link-preview?url=${encodeURIComponent(url)}`, { priority: 'low' }).catch(() => null),
  };
  cache.set(url, entry);
  void entry.result.then((preview) => {
    entry.preview = preview;
    if (preview) savePreview(`web:${url}`, preview, 30 * 60_000);
  });
  return entry.result;
}

export function LinkPreview({ url }: { url: string }) {
  const path = invitePreviewPath(url);
  return path ? <InviteLinkPreview key={path} url={url} path={path} /> : <WebLinkPreview key={url} url={url} />;
}

function InviteLinkPreview({ url, path }: { url: string; path: string }) {
  const [preview, setPreview] = useState<ServerInvitePreview | null>(() => cachedInvitePreview(path) ?? null);
  const [failure, setFailure] = useState(() => cachedInviteFailure(path));
  useEffect(() => {
    let alive = true;
    void loadInvitePreview(path).then(
      (result) => {
        if (alive) {
          setPreview(result);
          setFailure('');
        }
      },
      (err: Error) => { if (alive) setFailure(err instanceof ApiError && err.status ? err.message : t('Не удалось загрузить приглашение')); },
    );
    return () => { alive = false; };
  }, [path]);
  useEffect(() => {
    const unavailable = (e: Event) => {
      const { path: changed, message } = (e as CustomEvent<{ path: string; message: string }>).detail;
      if (changed === path) setFailure(message);
    };
    const deleted = (e: Event) => {
      if (preview?.serverId === (e as CustomEvent<string>).detail) setFailure(t('Сервер был удален'));
    };
    window.addEventListener(INVITE_UNAVAILABLE, unavailable);
    window.addEventListener(SERVER_DELETED, deleted);
    return () => {
      window.removeEventListener(INVITE_UNAVAILABLE, unavailable);
      window.removeEventListener(SERVER_DELETED, deleted);
    };
  }, [path, preview?.serverId]);
  useEffect(() => {
    if (!preview?.expiresAt || failure) return;
    const id = window.setTimeout(() => {
      setFailure((current) => current || t('Приглашение истекло'));
    }, Math.max(0, Date.parse(preview.expiresAt) - Date.now()));
    return () => window.clearTimeout(id);
  }, [preview?.expiresAt, failure]);
  return (
    <a className="link-card server-invite-link" href={url} onClick={(e) => {
      e.stopPropagation();
      openInviteLink(e, path);
    }}>
      {failure ? (hasInviteErrorCard(failure)
        ? <ServerInviteErrorCard message={failure} />
        : <div className="card server-invite-status">{failure}</div>)
        : preview ? <InviteServerCard preview={preview} /> : <InviteServerSkeleton />}
    </a>
  );
}

function WebLinkPreview({ url }: { url: string }) {
  const [data, setData] = useState<Preview | null | undefined>(() => {
    const entry = cache.get(url);
    return entry ? entry.preview : readPreview<Preview>(`web:${url}`);
  });
  const placeholder = useRef<HTMLSpanElement>(null);
  const [imgOk, setImgOk] = useState(true);
  useEffect(() => {
    let alive = true;
    const fetchPreview = () => void load(url).then((d) => alive && setData(d));
    const marker = placeholder.current;
    const observer = marker && !cache.has(url) && typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(([entry]) => {
        if (!entry?.isIntersecting) return;
        observer?.disconnect();
        fetchPreview();
      }, { root: marker.closest('.chat-scroll, .ci-body'), rootMargin: '240px 0px' })
      : null;
    if (data && !cache.has(url)) return;
    if (observer && marker) observer.observe(marker);
    else fetchPreview();
    return () => {
      alive = false;
      observer?.disconnect();
    };
  }, [url]);
  if (data === undefined) return <span ref={placeholder} style={{ display: 'block' }} aria-hidden="true" />;
  if (!data) return null;
  if (data.gif && data.image) {
    if (!imgOk) return null;
    return (
      <a className="link-gif" href={url} target="_blank" rel="noopener noreferrer nofollow" onClick={(e) => e.stopPropagation()} draggable={false}>
        <img
          src={data.image}
          alt={data.title}
          width={data.w ?? undefined}
          height={data.h ?? undefined}
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setImgOk(false)}
        />
      </a>
    );
  }
  return (
    <a
      className="link-card"
      href={url}
      target="_blank"
      rel="noopener noreferrer nofollow"
      onClick={(e) => e.stopPropagation()}
      draggable={false}
    >
      <span className="lc-site">{data.site}</span>
      <span className="lc-title">{data.title}</span>
      {data.description && <span className="lc-desc">{data.description}</span>}
      {data.image && imgOk && (
        <img
          className="lc-img"
          src={data.image}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setImgOk(false)}
        />
      )}
    </a>
  );
}
