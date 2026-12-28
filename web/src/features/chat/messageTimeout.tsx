import { useEffect, useRef, useState } from 'react';
import type { AppState } from '../../app/useAppState';
import { t } from '../../shared/i18n';
import { SERVER_TIMEOUT, type ServerTimeout } from '../../shared/model';

function secondsLeft(until: number) {
  return Math.max(0, Math.ceil(until - Date.now() / 1000));
}

function countdown(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  const pad = (part: number) => String(part).padStart(2, '0');
  const time = [minutes, seconds % 60].map(pad).join(':');
  const clock = days || hours ? `${pad(hours)}:${time}` : time;
  return days ? t('{0} д {1}', { 0: days, 1: clock }) : clock;
}

export function MessageTimeoutClock({ until }: { until: number }) {
  const [seconds, setSeconds] = useState(() => secondsLeft(until));
  useEffect(() => {
    const update = () => setSeconds(secondsLeft(until));
    const interval = window.setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', update);
    };
  }, [until]);
  return (
    <div className="composer-timeout">
      <span>{t('Тайм-аут сообщений')}</span>
      <strong role="timer" aria-label={t('До конца тайм-аута')}>{countdown(seconds)}</strong>
    </div>
  );
}

export function useMessageTimeoutNotice(app: AppState, serverId: string | undefined) {
  const { chatTimeouts, members, name, notify, serverById } = app;
  const shown = useRef<{ serverId: string; until: number }>();
  const until = serverId && serverId in chatTimeouts ? chatTimeouts[serverId]
    : members.find((member) => member.username === name)?.timeoutUntil;

  useEffect(() => {
    if (shown.current?.serverId !== serverId || shown.current?.until !== until) shown.current = undefined;
    if (!serverId || !until) return;
    const showOnEntry = () => {
      if (document.hidden || shown.current?.until === until) return;
      const seconds = secondsLeft(until);
      const server = serverById(serverId);
      if (!seconds || !server) return;
      shown.current = { serverId, until };
      notify(t('На сервере «{0}» действует тайм-аут сообщений. Осталось {1}.', { 0: server.name, 1: countdown(seconds) }), 'error');
    };
    showOnEntry();
    document.addEventListener('visibilitychange', showOnEntry);
    return () => document.removeEventListener('visibilitychange', showOnEntry);
  }, [serverId, until, serverById, notify]);

  useEffect(() => {
    const received = (event: Event) => {
      const detail = (event as CustomEvent<ServerTimeout>).detail;
      const until = detail.timeoutUntil;
      if (detail.username !== name || document.hidden || !until) return;
      const target = serverById(detail.serverId);
      const seconds = secondsLeft(until);
      if (!target || !seconds) return;
      if (detail.serverId === serverId) shown.current = { serverId, until };
      notify(t('Вы получили тайм-аут сообщений на сервере «{0}». Осталось {1}.', { 0: target.name, 1: countdown(seconds) }), 'error');
    };
    window.addEventListener(SERVER_TIMEOUT, received);
    return () => window.removeEventListener(SERVER_TIMEOUT, received);
  }, [name, serverById, serverId, notify]);
}
