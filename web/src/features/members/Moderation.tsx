import { useEffect, useState } from 'react';
import type { AppState } from '../../app/useAppState';
import { api, type PublicUser } from '../../shared/api';
import { t } from '../../shared/i18n';
import { Icon } from '../../shared/icons';
import { handleOf } from '../../shared/model';
import { Avatar } from '../../shared/ui/Avatar';
import { Dialog } from '../../shared/ui/Dialog';
import { Select } from '../../shared/ui/Select';

type Action = 'timeout' | 'mute' | 'deafen' | 'move' | 'disconnect' | 'kick' | 'ban';

export function ModerationDialog({ app, username, onClose }: {
  app: AppState; username: string; onClose: () => void;
}) {
  const member = app.members.find((row) => row.username === username);
  const channel = app.voiceWhere(username);
  const peer = channel && app.usersIn(channel.room).find((row) => row.identity === username);
  const destinations = app.server.channels.filter((room) => room.kind === 'voice' && room.room !== channel?.room);
  const [action, setAction] = useState<Action>('timeout');
  const [seconds, setSeconds] = useState('300');
  const [destination, setDestination] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const hasTimeout = (member?.timeoutUntil ?? 0) > Date.now() / 1000;
  const selectedRoom = destinations.find((room) => room.room === destination) ?? destinations[0];
  const actions: { id: Action; label: string }[] = [
    { id: 'timeout', label: t('Тайм-аут сообщений') },
    ...(peer ? [
      { id: 'mute' as const, label: peer.serverMuted ? t('Разрешить микрофон') : t('Отключить микрофон') },
      { id: 'deafen' as const, label: peer.serverDeafened ? t('Разрешить входящий звук') : t('Отключить входящий звук') },
      ...(destinations.length ? [{ id: 'move' as const, label: t('Переместить в голосовой канал') }] : []),
      { id: 'disconnect' as const, label: t('Отключить от голосового канала') },
    ] : []),
    { id: 'kick', label: t('Исключить с сервера') },
    { id: 'ban', label: t('Заблокировать на сервере') },
  ];
  const selected = actions.find((option) => option.id === action);
  const apply = async () => {
    if (!selected || (action === 'timeout' && seconds === '0' && !hasTimeout)) return;
    setBusy(true);
    setError('');
    try {
      const result = await api<{ voiceFailed?: boolean }>(
        `/api/servers/${encodeURIComponent(app.server.id)}/members/${encodeURIComponent(username)}/moderation`, {
          method: 'POST',
          body: {
            action: selected.id, seconds: Number(seconds), room: channel?.room, destination: selectedRoom?.room,
            enabled: selected.id === 'mute' ? !peer?.serverMuted : !peer?.serverDeafened,
          },
        },
      );
      if (result.voiceFailed) app.notify(t('Доступ к серверу закрыт. Голосовое подключение завершить не удалось'), 'error');
      else app.notify(t('Действие выполнено'), 'success');
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const durations = [
    { id: '60', label: t('1 минута') },
    { id: '300', label: t('5 минут') },
    { id: '900', label: t('15 минут') },
    { id: '3600', label: t('1 час') },
    { id: '86400', label: t('1 день') },
    { id: '604800', label: t('7 дней') },
    ...(hasTimeout ? [{ id: '0', label: t('Снять тайм-аут') }] : []),
  ];
  return <Dialog title={t('Модерация: {0}', { 0: member?.serverNickname || member?.displayName || username })} onClose={() => !busy && onClose()}>
    <Select value={action} options={actions} onChange={(id) => !busy && setAction(id as Action)}
      triggerLabel={selected?.label ?? t('Участник больше не в этом голосовом канале')} />
    {action === 'timeout' && <Select value={seconds} options={durations} onChange={(id) => !busy && setSeconds(id)} />}
    {action === 'move' && selectedRoom &&
      <Select value={selectedRoom.room} options={destinations.map((room) => ({ id: room.room, label: room.name }))}
        onChange={(id) => !busy && setDestination(id)} />}
    {action === 'ban' && <p className="hint">{t('Участник сможет вернуться после разбана.')}</p>}
    {action === 'kick' && <p className="hint">{t('Участник сможет снова вступить на сервер.')}</p>}
    {action === 'deafen' && peer && !peer.serverDeafened && <p className="hint">{t('Участнику отключатся входящий звук и видео.')}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="dialog-actions">
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>{t('Отмена')}</button>
      <button type="button" className="btn btn-primary" disabled={busy || !selected || (action === 'timeout' && seconds === '0' && !hasTimeout)}
        onClick={() => void apply()}>{t('Применить')}</button>
    </div>
  </Dialog>;
}

export function ServerBans({ app }: { app: AppState }) {
  const [bans, setBans] = useState<PublicUser[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const path = `/api/servers/${encodeURIComponent(app.server.id)}/bans`;
  useEffect(() => {
    let active = true;
    api<{ bans: PublicUser[] }>(path).then(
      (data) => { if (active) setBans(data.bans); },
      (err: Error) => { if (active) setError(err.message); },
    );
    return () => { active = false; };
  }, [path]);
  const unban = async (username: string) => {
    setBusy(username);
    try {
      await api(`${path}/${encodeURIComponent(username)}`, { method: 'DELETE' });
      setBans((rows) => rows?.filter((row) => row.username !== username));
    } catch (err) {
      app.notify((err as Error).message, 'error');
    } finally {
      setBusy('');
    }
  };
  return <div className="card">
    <h3>{t('Баны на сервере')}</h3>
    {error ? <p className="error" role="alert">{error}</p> : !bans ? <p className="hint">{t('Загружаем…')}</p> :
      bans.length === 0 ? <p className="hint">{t('На сервере нет банов')}</p> :
        bans.map(({ username, displayName, avatar }) => <div className="list-row" key={username}>
          <Avatar name={username} fallbackAvatar={avatar ?? undefined} size={28} />
          <span className="grow">{displayName || handleOf(username)}</span>
          <button type="button" className="btn btn-secondary btn-xs" disabled={!!busy} onClick={() => void unban(username)}>
            <Icon name="block" size={16} />{t('Разбанить')}
          </button>
        </div>)}
  </div>;
}
