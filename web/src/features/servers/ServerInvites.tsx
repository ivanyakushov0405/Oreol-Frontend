import { inviteFriends } from '../chat/DirectChats';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, ApiError } from '../../shared/api';
import { Icon } from '../../shared/icons';
import { dateFormat, t } from '../../shared/i18n';
import { paths } from '../../app/router';
import { serverBackground, type Server } from '../../shared/model';
import { Dialog } from '../../shared/ui/Dialog';
import { Toggle } from '../settings/Toggle';
import { ServerInviteErrorCard, InviteServerCard, InviteServerSkeleton, hasInviteErrorCard, SERVER_GRADIENTS as gradients, type ServerInvitePreview } from './ServerCard';
import { cachedInvitePreview, loadInvitePreview, reportInviteUnavailable } from './inviteLink';

export function CreateServerDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (server: Server) => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [gradient, setGradient] = useState(() => Math.floor(Math.random() * gradients.length));
  const [avatar, setAvatar] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [isPrivate, setIsPrivate] = useState(false);
  const privacyLabel = useId();
  useEffect(() => {
    if (!avatar) {
      setPreviewUrl('');
      return;
    }
    const url = URL.createObjectURL(avatar);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [avatar]);

  return (
    <Dialog title={t('Создать сервер')} onClose={() => !busy && onClose()}>
      <form className="dialog-form create-server-form" onSubmit={async (e) => {
        e.preventDefault();
        if (busy || !name.trim()) return;
        setBusy(true);
        setError('');
        try {
          const body = new FormData();
          body.set('name', name);
          body.set('gradient', String(gradient));
          body.set('private', String(isPrivate));
          if (avatar) body.set('avatar', avatar);
          const { server } = await api<{ server: Server }>('/api/servers', { body });
          onCreated(server);
        } catch (err) {
          setError(err instanceof ApiError ? err.fields.name || err.message : t('Не удалось создать сервер'));
          setBusy(false);
        }
      }}>
        <fieldset className="server-avatar-picker" disabled={busy}>
          <legend className="field-label">{t('Аватарка сервера')}</legend>
          <div className="server-avatar-preview" aria-hidden="true" style={{ background: serverBackground({ avatar: previewUrl, gradient: gradients[gradient] }) }}>
            {!previewUrl && Array.from(name.trim()).slice(0, 2).join('').toUpperCase()}
          </div>
          <div className="server-avatar-options">
          <label className="server-avatar-upload">
            <Icon name="camera" size={18} /><span>{t('Загрузить')}</span>
            <input type="file" aria-label={t('Загрузить аватарку сервера')} accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              if (!file) return;
              setAvatar(file);
              setError('');
              e.currentTarget.value = '';
            }} />
          </label>
          {gradients.map((background, index) => (
            <label className="server-gradient-option" key={background} style={{ background }}>
              <input type="radio" name="gradient" checked={!avatar && index === gradient} onChange={() => {
                setGradient(index);
                setAvatar(null);
                setError('');
              }} aria-label={t('Градиент {0}', { 0: index + 1 })} />
            </label>
          ))}
          </div>
        </fieldset>
        <label className="acc-input">
          <span className="field-label">{t('Название сервера')}</span>
          <input className="input" disabled={busy} maxLength={48} value={name} onChange={(e) => {
            setName(e.target.value);
            setError('');
          }} />
        </label>
        <div className="server-privacy-row">
          <span id={privacyLabel}>{t('Приватный')}</span>
          <Toggle on={isPrivate} onChange={setIsPrivate} disabled={busy} labelledBy={privacyLabel} />
        </div>
        {error && <span className="field-hint error" role="alert">{error}</span>}
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>{t('Отмена')}</button>
          <button className="btn btn-primary" disabled={busy || !name.trim()}>{busy ? t('Создаём…') : t('Создать')}</button>
        </div>
      </form>
    </Dialog>
  );
}

type Invite = { id: string; token: string | null; expiresAt: string; canRevoke: boolean; label: string; rowKey?: string; revoked?: boolean };
type InviteList = { public: boolean; invites: Invite[] };
type InviteAction = { kind: 'create' } | { kind: 'revoke' | 'refresh'; invite: Invite };
const inviteDate = dateFormat({ dateStyle: 'medium', timeStyle: 'short' });
const INVITE_UNDO_MS = 5000;

export function ServerInvites({ serverId }: { serverId: string }) {
  const [data, setData] = useState<InviteList | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'copy' | 'refresh'; key: string }>();
  const [busy, setBusy] = useState<InviteAction | null>(null);
  const [dialog, setDialog] = useState<InviteAction | null>(null);
  const [undoInvite, setUndoInvite] = useState<Invite | null>(null);
  const revokeTimer = useRef<number>();
  const [label, setLabel] = useState('');
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const mutationVersion = useRef(0);
  const path = `/api/servers/${encodeURIComponent(serverId)}/invites`;
  useEffect(() => {
    if (!feedback) return;
    const id = window.setTimeout(() => setFeedback(undefined), 2000);
    return () => window.clearTimeout(id);
  }, [feedback]);
  useEffect(() => {
    let active = true;
    const version = mutationVersion.current;
    api<InviteList>(path).then(
      (result) => {
        if (!active || version !== mutationVersion.current) return;
        setData((previous) => {
          if (!previous || previous.public !== result.public) return result;
          const incoming = new Map(result.invites.map((invite) => [invite.id, invite]));
          const invites = previous.invites.flatMap((invite) => {
            const current = incoming.get(invite.id);
            if (invite.revoked) {
              incoming.delete(invite.id);
              return [invite];
            }
            if (!current) return [];
            incoming.delete(invite.id);
            return [{ ...current, rowKey: invite.rowKey }];
          });
          return { ...result, invites: [...incoming.values(), ...invites] };
        });
      },
      (err: Error) => { if (active) setError(err.message); },
    );
    return () => { active = false; };
  }, [path, refresh]);

  useEffect(() => {
    const active = data?.invites.filter((invite) => !invite.revoked) ?? [];
    if (!active.length) return;
    const next = Math.min(...active.map((invite) => Date.parse(invite.expiresAt)));
    const timer = window.setTimeout(() => setRefresh((n) => n + 1), Math.max(1000, next - Date.now()));
    return () => window.clearTimeout(timer);
  }, [data]);

  const restoreInvite = (id: string) => {
    setData((prev) => prev && ({
      ...prev,
      invites: prev.invites.map((invite) => invite.id === id ? { ...invite, revoked: false } : invite),
    }));
  };

  const queueRevoke = (invite: Invite) => {
    setData((prev) => prev && ({
      ...prev,
      invites: prev.invites.map((item) => item.id === invite.id ? { ...item, revoked: true } : item),
    }));
    setUndoInvite(invite);
    setDialog(null);
    // Let the confirmed operation finish if the user leaves this settings section.
    revokeTimer.current = window.setTimeout(async () => {
      revokeTimer.current = undefined;
      setUndoInvite(null);
      try {
        await api(`${path}/${encodeURIComponent(invite.id)}`, { method: 'DELETE' });
        mutationVersion.current += 1;
        setData((prev) => prev && ({ ...prev, invites: prev.invites.filter((item) => item.id !== invite.id) }));
        if (invite.token) reportInviteUnavailable(`/api/invites/${invite.token}`, t('Приглашение отозвано'));
      } catch (err) {
        restoreInvite(invite.id);
        setError(err instanceof Error ? err.message : t('Не удалось изменить список приглашений'));
      }
    }, INVITE_UNDO_MS);
  };

  const change = async (action: InviteAction) => {
    if (busy) return;
    setError('');
    if (action.kind === 'revoke') {
      if (!data?.invites.some((invite) => invite.revoked)) queueRevoke(action.invite);
      return;
    }
    setBusy(action);
    try {
      if (action.kind === 'create') {
        const created = await api<Invite>(path, { body: { label } });
        mutationVersion.current += 1;
        setData((prev) => prev && ({ ...prev, invites: [created, ...prev.invites] }));
      } else {
        const { invite } = action;
        const target = `${path}/${encodeURIComponent(invite.id)}`;
        const updated = await api<Invite>(`${target}/refresh`, { method: 'POST' });
        mutationVersion.current += 1;
        setData((prev) => prev && ({
          ...prev,
          invites: prev.invites.map((item) => item.id === invite.id ? { ...updated, rowKey: item.rowKey ?? item.id } : item),
        }));
        setFeedback({ kind: 'refresh', key: updated.id });
        if (invite.token) reportInviteUnavailable(`/api/invites/${invite.token}`, t('Приглашение отозвано'));
      }
      setDialog(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Не удалось изменить список приглашений'));
    } finally {
      setBusy(null);
    }
  };

  const copyButton = (link: string, grouped = false) => {
    const copied = feedback?.kind === 'copy' && feedback.key === link;
    return (
      <button type="button" className={'btn invite-copy' + (grouped ? '' : ' btn-secondary')}
        aria-label={copied ? t('Скопировано') : t('Копировать ссылку')} data-copied={copied || undefined} onClick={async () => {
          try {
            await navigator.clipboard.writeText(link);
            setFeedback({ kind: 'copy', key: link });
          } catch {
            setError(t('Выделите ссылку и скопируйте её вручную'));
          }
        }}>
        <span className="invite-copy-face" aria-hidden="true"><Icon name="copy" size={18} />{t('Копировать ссылку')}</span>
        <span className="invite-copy-face invite-copy-done" aria-hidden="true"><Icon className="invite-action-check" name="check" size={18} />{t('Скопировано')}</span>
      </button>
    );
  };

  const activeCount = data?.invites.filter((invite) => !invite.revoked).length ?? 0;
  const revokePending = data?.invites.some((invite) => invite.revoked) ?? false;

  return (
    <div className="card kv server-invite-manager">
      {error && !dialog && <span className="field-hint error" role="alert">{error}</span>}
      {!data && (error ? <button className="btn btn-secondary" onClick={() => {
        setError('');
        setRefresh((n) => n + 1);
      }}>{t('Повторить')}</button> : <span role="status">{t('Загружаем приглашения…')}</span>)}
      {data?.public && <>
        <p className="hint">{t('Постоянная ссылка на публичный сервер')}</p>
        <div className="server-invite-actions">
          <span className="server-invite-address">{new URL(paths.server(serverId), location.origin).href}</span>
          {copyButton(new URL(paths.server(serverId), location.origin).href)}
        </div>
        <span className="field-hint">{t('Без срока действия')}</span>
        <button className="btn btn-secondary" onClick={() => inviteFriends(serverId)}>
          <Icon name="mail" size={18} />{t('Пригласить друзей')}
        </button>
      </>}
      {data && !data.public && <>
        <div className="server-invite-meta">
          <strong className="server-invite-count">{t('Активные ссылки: {0} из 5', { 0: activeCount })}</strong>
          <p className="hint">{t('По ссылке можно вступить на сервер в течение 7 дней.')}</p>
          <button className="btn btn-primary" disabled={data.invites.length >= 5} aria-disabled={!!busy || undefined} onClick={() => {
            if (busy) return;
            setError('');
            setLabel('');
            setDialog({ kind: 'create' });
          }}><Icon name="plus" size={18} />{t('Создать ссылку')}</button>
        </div>
        <div className="server-invite-list">
          {data.invites.map((invite) => {
            const link = invite.token ? new URL(`/invite/${invite.token}`, location.origin).href : null;
            const refreshed = feedback?.kind === 'refresh' && feedback.key === invite.id;
            const refreshing = busy?.kind === 'refresh' && busy.invite.id === invite.id;
            return (
            <div className="server-invite-item" key={invite.rowKey ?? invite.id} data-revoked={invite.revoked || undefined}
              ref={(element) => { element?.toggleAttribute('inert', !!invite.revoked); }}>
            <div className="server-invite-clip">
            <div className="server-invite-entry">
              {invite.label && <strong className="server-invite-label">{invite.label}</strong>}
              <div className="server-invite-row server-invite-link-row">
                {link ? <span className="server-invite-address">{link}</span>
                  : <span className="field-hint">{t('Старая ссылка: адрес не сохранён')}</span>}
                {invite.canRevoke ? <div className="btn-secondary server-invite-button-group">
                  <button className="btn" aria-disabled={!!busy || undefined} aria-busy={refreshing || undefined}
                    title={t('Старый адрес перестанет работать')} onClick={() => void change({ kind: 'refresh', invite })}>
                    <span className="invite-refresh-icons" data-refreshed={refreshed || undefined} aria-hidden="true">
                      <Icon className={refreshing ? 'invite-action-refresh' : undefined} name="refresh" size={18} />
                      <Icon className="invite-action-check" name="check" size={18} />
                    </span>
                    {t('Обновить')}
                  </button>
                  {link && copyButton(link, true)}
                </div> : link && copyButton(link)}
              </div>
              <div className="server-invite-row">
                <span className="field-hint">{t('Истекает {0}', { 0: inviteDate.format(new Date(invite.expiresAt)) })}</span>
                {invite.canRevoke &&
                  <button className="btn btn-sm btn-danger-solid btn-trash server-invite-revoke" aria-disabled={!!busy || revokePending || undefined} onClick={() => {
                    if (busy || revokePending) return;
                    setError('');
                    setDialog({ kind: 'revoke', invite });
                  }}><Icon name="trash" size={16} />{t('Отозвать')}</button>}
              </div>
            </div>
            </div>
            </div>
            );
          })}
        </div>
      </>}
      {undoInvite && createPortal(
        <div className="toast server-invite-undo">
          <span className="server-invite-undo-timer" aria-hidden="true" style={{ animationDuration: `${INVITE_UNDO_MS}ms` }} />
          <span role="status">{t('Отзыв приглашения')}</span>
          <button type="button" className="btn btn-sm btn-secondary" onClick={() => {
            if (revokeTimer.current === undefined) return;
            window.clearTimeout(revokeTimer.current);
            revokeTimer.current = undefined;
            restoreInvite(undoInvite.id);
            setUndoInvite(null);
          }}>{t('Отменить')}</button>
        </div>,
        document.body,
      )}
      {dialog && <Dialog title={dialog.kind === 'create' ? t('Создать ссылку') : t('Отозвать приглашение?')} onClose={() => !busy && setDialog(null)}>
        <form className="dialog-form" onSubmit={(e) => { e.preventDefault(); void change(dialog); }}>
          {dialog.kind === 'create' ? <label className="acc-input">
            <span className="field-label">{t('Название (необязательно)')}</span>
            <input className="input" autoFocus maxLength={60} value={label}
              disabled={!!busy} onChange={(e) => setLabel(e.target.value)} />
          </label> : <p className="hint">{t('По этой ссылке больше нельзя будет вступить на сервер.')}</p>}
          {error && <span className="field-hint error" role="alert">{error}</span>}
          <div className="dialog-actions">
            <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={() => setDialog(null)}>{t('Отмена')}</button>
            <button type="submit" className={'btn btn-primary' + (dialog.kind === 'revoke' ? ' btn-trash' : '')} disabled={!!busy}>
              {dialog.kind === 'revoke' && <Icon name="trash" size={18} />}
              {dialog.kind === 'create' ? t('Создать') : t('Отозвать')}
            </button>
          </div>
        </form>
      </Dialog>}
    </div>
  );
}

export function AcceptServerInvite({ path, direct, onClose, onJoined }: { path: string; direct: boolean; onClose: () => void; onJoined: (server: Server) => void }) {
  const [preview, setPreview] = useState<ServerInvitePreview | null>(() => cachedInvitePreview(path) ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  const submitted = useRef(false);
  useEffect(() => {
    let active = true;
    const cached = cachedInvitePreview(path);
    loadInvitePreview(path).then(
      (data) => { if (active && !submitted.current) setPreview(data); },
      (err: Error) => {
        if (!active || submitted.current) return;
        if (err instanceof ApiError && [404, 410].includes(err.status)) {
          setPreview(null);
          setError(err.message);
          setUnavailable(true);
          reportInviteUnavailable(path, err.message);
        } else if (!cached) {
          setError(err.message);
        }
      },
    );
    return () => { active = false; };
  }, [path, attempt]);

  const join = async () => {
    submitted.current = true;
    setBusy(true);
    setError('');
    try {
      const { server } = await api<{ server: Server }>(path, { method: 'POST' });
      onJoined(server);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Не удалось вступить на сервер'));
      if (err instanceof ApiError && [404, 410].includes(err.status)) {
        setUnavailable(true);
        setPreview(null);
        reportInviteUnavailable(path, err.message);
      }
      setBusy(false);
    }
  };

  return (
    <Dialog title={direct ? t('Вступить на сервер') : t('Приглашение на сервер')} onClose={() => !busy && onClose()}>
      <div className="dialog-form">
        {preview && <InviteServerCard preview={preview} />}
        {error && (hasInviteErrorCard(error)
          ? <ServerInviteErrorCard message={error} />
          : <span className="field-hint error" role="alert">{error}</span>)}
        {!preview && !error && <InviteServerSkeleton />}
        <div className="dialog-actions">
          <button className="btn btn-secondary" disabled={busy} onClick={onClose}>{t('Отмена')}</button>
          {preview && <button className="btn btn-primary" disabled={busy} onClick={join}>{preview.member ? t('Открыть сервер') : t('Вступить на сервер')}</button>}
          {!preview && error && !unavailable && <button className="btn btn-primary" onClick={() => {
            setError('');
            setAttempt((n) => n + 1);
          }}>{t('Повторить')}</button>}
        </div>
      </div>
    </Dialog>
  );
}
