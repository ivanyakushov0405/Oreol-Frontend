import { useEffect } from 'react';
import { getAudioPrefs } from '../../shared/audio/audioPrefs';
import { t } from '../../shared/i18n';
import type { VoiceApi } from './useVoice';

const MODIFIER = /^(?:Shift|Control|Alt|Meta)(?:Left|Right)$/;

export function shortcutFromEvent(event: KeyboardEvent): string | null {
  const { code, key } = event;
  if (!code || code === 'Unidentified' || key === 'Escape' || key === 'Tab' || MODIFIER.test(code) || event.isComposing || event.getModifierState('AltGraph')) return null;
  return [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Meta', code].filter(Boolean).join('+');
}

const KEY_LABELS: Record<string, string> = {
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
  Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
  NumpadAdd: 'Num +', NumpadSubtract: 'Num −', NumpadMultiply: 'Num ×', NumpadDivide: 'Num /', NumpadDecimal: 'Num .',
};

export function shortcutLabel(binding: string) {
  return binding.split('+').map((part) => {
    if (part === 'Space') return t('Пробел');
    if (part === 'Meta') return navigator.platform.includes('Mac') ? '⌘' : 'Meta';
    if (KEY_LABELS[part]) return KEY_LABELS[part];
    return part.replace(/^Key([A-Z])$/, '$1').replace(/^Digit(\d)$/, '$1').replace(/^Numpad(\d)$/, 'Num $1');
  }).join(' + ');
}

export function useVoiceShortcuts(voice: Pick<VoiceApi, 'toggleMic' | 'toggleDeafen' | 'state'>, enabled: boolean) {
  const { toggleMic, toggleDeafen } = voice;
  useEffect(() => {
    if (!enabled) return;
    const root = document.documentElement;
    root.dataset.oreolVoiceShortcuts = voice.state === 'idle' ? 'ready' : 'active';
    return () => { delete root.dataset.oreolVoiceShortcuts; };
  }, [enabled, voice.state]);
  useEffect(() => {
    if (!enabled) return;
    const onGlobal = (event: Event) => {
      if (document.querySelector('[data-voice-shortcut-recording]')) return;
      const action = (event as CustomEvent<string>).detail;
      if (action === 'toggle-mic') void toggleMic();
      else if (action === 'toggle-deafen') void toggleDeafen();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[data-voice-shortcut-recording]')) return;
      const binding = shortcutFromEvent(event);
      if (!binding) return;
      const { micShortcut, deafenShortcut } = getAudioPrefs();
      const toggle = binding === micShortcut ? toggleMic : binding === deafenShortcut ? toggleDeafen : null;
      if (!toggle) return;
      // Function keys and modified shortcuts also work during typing, without consuming plain text input.
      const modified = event.ctrlKey || event.altKey || event.metaKey;
      if (!modified && !/^F\d+$/.test(event.code)) {
        if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return;
        if ((event.code === 'Space' || event.code === 'Enter') && target?.closest('button, a, [role="button"]')) return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) void toggle();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('oreol:global-voice-shortcut', onGlobal);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('oreol:global-voice-shortcut', onGlobal);
    };
  }, [enabled, toggleMic, toggleDeafen]);
}
