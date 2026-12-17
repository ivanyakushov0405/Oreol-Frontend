import { useState, type ComponentPropsWithoutRef } from 'react';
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
    element = <video {...media} onLoadedMetadata={ready === 1 ? done : undefined} onLoadedData={done} onError={done}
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
