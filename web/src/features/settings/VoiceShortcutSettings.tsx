import { useState } from 'react';
import { setAudioPrefs, useAudioPrefs } from '../../shared/audio/audioPrefs';
import { Icon } from '../../shared/icons';
import { t } from '../../shared/i18n';
import { shortcutFromEvent, shortcutLabel } from '../voice/voiceShortcuts';

type ShortcutAction = 'micShortcut' | 'deafenShortcut';

export function VoiceShortcutSettings() {
  const prefs = useAudioPrefs();
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [conflict, setConflict] = useState(false);
  const stop = () => { setRecording(null); setConflict(false); };
  const row = (action: ShortcutAction, title: string) => {
    const active = recording === action;
    const binding = prefs[action];
    return <div className="row-between voice-shortcut-row">
      <div>
        <h4>{title}</h4>
        {active && conflict && <p className="hint" role="status">{t('Эта комбинация уже назначена')}</p>}
      </div>
      <div className="voice-shortcut-actions">
        <button type="button" className={'btn btn-secondary voice-shortcut-bind' + (active ? ' recording' : '')}
          aria-pressed={active} aria-label={`${title}: ${active ? t('Нажмите клавиши') : binding ? shortcutLabel(binding) : t('Не назначено')}`}
          data-voice-shortcut-recording={active ? '' : undefined}
          onClick={(event) => {
            if (!active) event.currentTarget.focus();
            setConflict(false);
            setRecording(active ? null : action);
          }} onBlur={stop}
          onKeyDown={(event) => {
            if (!active) return;
            if (event.key === 'Tab') { stop(); return; }
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Escape') { stop(); return; }
            if (event.repeat) return;
            const next = shortcutFromEvent(event.nativeEvent);
            if (!next) return;
            const other = action === 'micShortcut' ? prefs.deafenShortcut : prefs.micShortcut;
            if (next === other) { setConflict(true); return; }
            setAudioPrefs({ [action]: next });
            stop();
          }}>
          {active ? t('Нажмите клавиши') : binding ? shortcutLabel(binding) : t('Не назначено')}
        </button>
        <button type="button" className="icon-btn" disabled={!binding} title={t('Снять привязку клавиш')} aria-label={`${t('Снять привязку клавиш')}: ${title}`}
          onClick={() => { setAudioPrefs({ [action]: null }); stop(); }}>
          <Icon name="close" size={18} />
        </button>
      </div>
    </div>;
  };
  return <section className="card kv voice-shortcuts">
    <div>
      <h3>{t('Горячие клавиши')}</h3>
      <p className="hint">{t('Работают, пока окно Ореола в фокусе')}</p>
      <p className="hint">{t('Для глобальных сочетаний вне окна используйте расширение Oreol Voice Shortcuts.')}</p>
    </div>
    {row('micShortcut', t('Переключить микрофон'))}
    {row('deafenShortcut', t('Переключить звук'))}
  </section>;
}
