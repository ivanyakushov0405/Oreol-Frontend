import { useEffect, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef } from 'react';
import { acquireVideo, cachedVideoPoster, loadVideoPoster, releaseVideo, rememberVideoPoster, videoPreviewUrl } from '../../shared/videoMedia';
import { t } from '../../shared/i18n';

const chatImages = new Set<string>();

export function galleryImageSource(url: string, thumb?: string) {
  return chatImages.has(url) ? url : thumb ?? url;
}

type Props = ({ kind: 'image'; placeholderColor?: string; rememberForGallery?: boolean } & ComponentPropsWithoutRef<'img'>) |
  ({ kind: 'video' } & ComponentPropsWithoutRef<'video'>);

export function LoadingMedia(props: Props) {
  const [settled, setSettled] = useState(false);
  const done = () => setSettled(true);
  let element;
  if (props.kind === 'image') {
    const { kind, placeholderColor, rememberForGallery, ...media } = props;
    element = <img {...media} onLoad={() => {
      if (rememberForGallery && media.src) {
        chatImages.delete(media.src);
        chatImages.add(media.src);
        if (chatImages.size > 2000) chatImages.delete(chatImages.values().next().value!);
      }
      done();
    }} onError={done} ref={(el) => { if (el?.complete) done(); }} />;
  } else {
    const { kind, ...media } = props;
    const ready = media.preload === 'metadata' ? 1 : 2;
    element = <video {...media} onLoadedMetadata={(event) => { if (ready === 1) done(); media.onLoadedMetadata?.(event); }}
      onLoadedData={(event) => { done(); media.onLoadedData?.(event); }} onError={done}
      ref={(el) => { if (el && el.readyState >= ready) done(); }} />;
  }
  return (
    <>
      {element}
      {!settled && <span className="media-loading" role="status" aria-label={t('Загрузка медиа')}
        style={props.kind === 'image' ? { backgroundColor: props.placeholderColor } : undefined} />}
    </>
  );
}

/** Video tiles in the chat and the gallery show the same cached first frame. */
export function VideoPreview({ src, className }: { src: string; className?: string }) {
  const [poster, setPoster] = useState<string | null | undefined>(() => cachedVideoPoster(src));
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (poster !== undefined) return;
    const request = new AbortController();
    const start = () => {
      observer?.disconnect();
      void loadVideoPoster(src, request.signal).then((frame) => { if (!request.signal.aborted) setPoster(frame ?? null); });
    };
    const observer = typeof IntersectionObserver === 'undefined' || !marker.current ? null : new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) start();
    }, { rootMargin: '160px' });
    if (observer && marker.current) observer.observe(marker.current);
    else start();
    return () => { request.abort(); observer?.disconnect(); };
  }, [src, poster]);
  if (poster) return <img className={className} src={poster} alt="" draggable={false} decoding="async" />;
  if (poster === null) return <LoadingMedia kind="video" className={className} src={videoPreviewUrl(src)} muted playsInline preload="metadata" tabIndex={-1}
    onLoadedData={(event) => { const frame = rememberVideoPoster(src, event.currentTarget); if (frame) setPoster(frame); }} />;
  return <span ref={marker} className="media-loading" role="status" aria-label={t('Загрузка медиа')} />;
}

export function VideoPlayback({ src }: { src: string }) {
  const host = useRef<HTMLSpanElement>(null);
  const [settled, setSettled] = useState(false);
  useLayoutEffect(() => {
    if (!host.current) return;
    const video = acquireVideo(src);
    video.className = 'phv-img phv-video';
    host.current.append(video);
    const loaded = () => {
      setSettled(true);
      rememberVideoPoster(src, video);
    };
    const failed = () => setSettled(true);
    video.addEventListener('loadeddata', loaded);
    video.addEventListener('error', failed);
    if (video.readyState >= 2) loaded();
    else setSettled(false);
    void video.play().catch(() => undefined);
    return () => {
      video.removeEventListener('loadeddata', loaded);
      video.removeEventListener('error', failed);
      releaseVideo(src, video);
    };
  }, [src]);
  return <>
    <span ref={host} className="phv-video-host" />
    {!settled && <span className="media-loading" role="status" aria-label={t('Загрузка медиа')} />}
  </>;
}
