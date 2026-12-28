import { useId, useRef } from 'react';
import { Icon } from '../icons';
import { t } from '../i18n';

export function SearchField({ label, value, onChange, maxLength, autoFocus }: {
  label: string; value: string; onChange: (value: string) => void; maxLength?: number; autoFocus?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  return <div className="direct-search">
    <label htmlFor={id} className="search-field-icon"><Icon name="search" size={17} /></label>
    <input id={id} ref={input} type="search" aria-label={label} placeholder={label} maxLength={maxLength} autoFocus={autoFocus}
      value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault();
      }} />
    {value && <button type="button" className="search-field-clear" aria-label={t('Очистить поиск')}
      onPointerDown={(e) => { if (document.activeElement === input.current) e.preventDefault(); }}
      onClick={() => {
        onChange('');
        input.current?.focus();
      }}>
      <Icon name="close" size={16} />
    </button>}
  </div>;
}
