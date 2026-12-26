import { useLayoutEffect, useRef, useState, type SyntheticEvent } from 'react';
import type { ImageFraming } from '../api';
import { t } from '../i18n';

const CENTER = 50;
const CENTER_SNAP_RANGE = 6;

export function ImageFramingFields({ kind, image, framing, disabled, onChange }: {
  kind: 'avatar' | 'banner';
  image: HTMLImageElement | null;
  framing: ImageFraming;
  disabled: boolean;
  onChange: (value: ImageFraming) => void;
}) {
  const [coverAxes, setCoverAxes] = useState<{ x: boolean; y: boolean } | null>(null);
  const pointerSlider = useRef<HTMLInputElement | null>(null);
  const endPointer = (e: SyntheticEvent<HTMLInputElement>) => {
    if (pointerSlider.current === e.currentTarget) pointerSlider.current = null;
  };
  useLayoutEffect(() => {
    setCoverAxes(null);
    if (!image) return;
    let width = 0;
    let height = 0;
    const update = () => {
      const { naturalWidth, naturalHeight } = image;
      if (!width || !height || !naturalWidth || !naturalHeight) {
        setCoverAxes(null);
        return;
      }
      // At cover scale, only the dimension with excess image area can pan.
      const imageWidth = naturalWidth * height;
      const frameWidth = naturalHeight * width;
      setCoverAxes({ x: imageWidth > frameWidth, y: imageWidth < frameWidth });
    };
    const observer = new ResizeObserver(([entry]) => {
      ({ width, height } = entry.contentRect);
      update();
    });
    observer.observe(image);
    image.addEventListener('load', update);
    image.addEventListener('error', update);
    return () => {
      observer.disconnect();
      image.removeEventListener('load', update);
      image.removeEventListener('error', update);
    };
  }, [image]);

  const controls = [
    { key: 'x', label: t('По горизонтали'), min: 0, max: 100 },
    { key: 'y', label: t('По вертикали'), min: 0, max: 100 },
    { key: 'zoom', label: kind === 'avatar' ? t('Масштаб аватара') : t('Масштаб баннера'), min: 100, max: 200 },
  ] as const;
  return <fieldset className="image-framing-controls"
    aria-label={kind === 'avatar' ? t('Кадрирование аватара') : t('Кадрирование баннера')} disabled={disabled}>
    {controls.map(({ key, label, min, max }) => <label key={key} className="slider">
      <span className="slider-head">
        <span className="field-label">{label}</span>
        {key === 'zoom' && <b aria-hidden="true">{framing.zoom}%</b>}
      </span>
      <input type="range" className="range" min={min} max={max} value={framing[key]}
        data-center-mark={key !== 'zoom' || undefined}
        disabled={key !== 'zoom' && (!coverAxes || (framing.zoom === 100 && !coverAxes[key]))}
        aria-valuetext={key === 'zoom' ? `${framing.zoom}%` : undefined}
        onPointerDown={(e) => { if (key !== 'zoom') pointerSlider.current = e.currentTarget; }}
        onBlur={endPointer} onKeyDown={endPointer}
        onChange={(e) => {
          const slider = e.currentTarget;
          const raw = slider.valueAsNumber;
          const value = pointerSlider.current === slider && Math.abs(raw - CENTER) <= CENTER_SNAP_RANGE ? CENTER : raw;
          if (value !== framing[key]) onChange({ ...framing, [key]: value });
        }} />
    </label>)}
  </fieldset>;
}
