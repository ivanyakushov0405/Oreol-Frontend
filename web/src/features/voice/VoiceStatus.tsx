import { useEffect, useState } from 'react';
import type { AppState } from '../../app/useAppState';
import { Icon } from '../../shared/icons';
import { t } from '../../shared/i18n';
import { DisplayName } from '../members/Nick';

export const HIGH_PING = 200;

const QUALITY_TITLE = { get good() { return t('Подключено'); }, get medium() { return t('Связь нестабильна'); }, get bad() { return t('Плохое соединение'); } } as const;

export function voiceConnectionStatus({ state, connectingPhase, reconnecting, quality }: Pick<AppState['voice'], 'state' | 'connectingPhase' | 'reconnecting' | 'quality'>) {
  const ready = state === 'connected' && !reconnecting;
  let title = t('Подключение…');
  if (reconnecting) title = t('Переподключение…');
  else if (ready) title = t('Подключено');
  else if (connectingPhase === 'authentication') title = t('Аутентификация…');
  else if (connectingPhase === 'webrtc') title = t('Подключение к WebRTC…');
  return {
    ready,
    title,
    color: ready ? `q-${quality}` : 'q-medium',
    quality: ready ? QUALITY_TITLE[quality] : undefined,
  };
}

export function useElapsed(from: number | null) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!from) return;
    let id: number;
    const schedule = () => {
      id = window.setTimeout(() => {
        tick((t) => t + 1);
        schedule();
      }, 1000 - Math.max(0, Date.now() - from) % 1000);
    };
    schedule();
    return () => window.clearTimeout(id);
  }, [from]);
  if (!from) return '';
  const s = Math.floor(Math.max(0, Date.now() - from) / 1000);
  const mm = String(Math.floor(s / 60) % 60).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * The call timer is its own component so only it ticks every second; useElapsed in the Mobile/Desktop root
 * used to re-render the whole UI every second of a call.
 */
export function Elapsed({ from, prefix = '' }: { from: number | null; prefix?: string }) {
  const t = useElapsed(from);
  return t ? <>{prefix + t}</> : null;
}

export function SignalIcon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 22 22" fill="none" aria-hidden="true">
      <circle cx="10.5" cy="17.5" r="1.5" fill="currentColor" />
      <path d="M8 15c1.5-1.2 3.5-1.2 5 0" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M5.8 12C8.6 9.7 12.4 9.7 15.2 12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M3.3 8.8C7.6 5.3 13.4 5.3 17.7 8.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function VoiceStatus({ app, onOpen, peer }: { app: AppState; onOpen: () => void; peer?: string }) {
  const v = app.voice;
  if (v.state === 'idle') return null;
  const connection = voiceConnectionStatus(v);
  const ping = v.rtt != null ? t('Пинг {0} мс', { 0: v.rtt }) : t('Пинг измеряется');
  return (
    <div className="voice-status">
      <span className={'signal ' + connection.color} tabIndex={0} aria-label={connection.ready ? `${connection.quality} · ${ping}` : connection.title}>
        <SignalIcon />
        <span className="ping-tip" role="tooltip">
          {connection.ready ? (
            <>
              {connection.quality} · {t('Пинг: ')}<b className={connection.color}>{v.rtt != null ? t('{0} мс', { 0: v.rtt }) : t('измеряется…')}</b>
            </>
          ) : connection.title}
        </span>
      </span>
      <button className="text" onClick={onOpen}>
        <span className={'title ' + connection.color}>
          <span role="status">{connection.title}</span>
          {connection.ready && v.rtt != null && (v.quality === 'bad' || v.rtt >= HIGH_PING) && <b className="vs-ping">{v.rtt}{t(' мс')}</b>}
        </span>
        <span className="sub">
          {peer ? <DisplayName name={peer} global /> : <>{app.serverById(v.server)?.channels.find((c) => c.kind === 'voice' && c.room === v.channel)?.name ?? t('Голосовой')} / {app.serverById(v.server)?.name}</>}
        </span>
      </button>
      <button className="disconnect" title={t('Отключиться')} aria-label={t('Отключиться')} onClick={v.leave}>
        <Icon name="phone-off" size={20} />
      </button>
    </div>
  );
}
