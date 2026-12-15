import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AppState } from '../../app/useAppState';
import { api } from '../../shared/api';
import { t } from '../../shared/i18n';
import { SERVER_NICKNAME_CHANGED, type ServerNicknameChange } from '../../shared/model';
import { Dialog } from '../../shared/ui/Dialog';

export function ServerNicknameForm({ app, serverId, initial, onClose, inline = false }: {
  app: AppState;
  serverId: string;
  initial?: string;
  onClose: () => void;
  inline?: boolean;
}) {
  const [value, setValue] = useState(initial === '' ? app.me.displayName : initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const original = useRef(initial);
  const input = useRef<HTMLInputElement>(null);
  const displayName = app.me.displayName;
  const ready = value !== undefined;
  useLayoutEffect(() => {
    const field = input.current;
    if (!ready || !field || !field.value) return;
    field.select();
  }, [ready]);
  const savingNow = useRef(false);
  const cancelled = useRef(false);
  const path = `/api/servers/${encodeURIComponent(serverId)}/nickname`;
  useEffect(() => {
    if (initial !== undefined) return;
    let active = true;
    void api<{ nickname: string }>(path).then(
      ({ nickname }) => {
        if (!active) return;
        original.current = nickname;
        setValue(nickname || displayName);
      },
      (err: Error) => { if (active) setError(err.message); },
    );
    return () => { active = false; };
  }, [initial, path, displayName]);
  const save = async () => {
    if (savingNow.current || cancelled.current) return;
    const nicknameDraft = inline ? value?.trim().replace(/\s+/g, ' ') : value;
    if ((original.current === '' && nicknameDraft === displayName) || (inline && (!nicknameDraft || nicknameDraft === original.current))) {
      cancelled.current = true;
      onClose();
      return;
    }
    if (nicknameDraft === undefined) return;
    savingNow.current = true;
    setSaving(true);
    setError('');
    try {
      const { nickname } = await api<{ nickname: string }>(path, { method: 'PUT', body: { nickname: nicknameDraft } });
      window.dispatchEvent(new CustomEvent<ServerNicknameChange>(SERVER_NICKNAME_CHANGED, {
        detail: { serverId, username: app.name, nickname },
      }));
      onClose();
    } catch (err) {
      const message = (err as Error).message;
      if (inline) app.notify(message, 'error');
      else setError(message);
      savingNow.current = false;
      setSaving(false);
    }
  };
  useEffect(() => {
    if (!inline) return;
    const outside = (e: MouseEvent) => {
      if (e.target !== input.current) void save();
    };
    document.addEventListener('click', outside, true);
    return () => document.removeEventListener('click', outside, true);
  });
  return (
    <form className={inline ? 'mc-nickname-form' : 'dialog-form'} onKeyDown={(e) => {
      if (inline && e.key === 'Escape') {
        e.stopPropagation();
        cancelled.current = true;
        onClose();
      }
    }} onSubmit={(e) => {
      e.preventDefault();
      void save();
    }}>
      {(inline || value !== undefined) && <input className={inline ? 'mc-nickname-input' : 'input'} aria-label={t('Ник на сервере')} placeholder={app.me.displayName}
        ref={input} onBlur={inline ? () => void save() : undefined}
        autoFocus maxLength={32} value={value ?? ''} onChange={(e) => setValue(e.target.value)} readOnly={saving || value === undefined} />}
      {!inline && <div className="dialog-actions">
        <button className="btn btn-secondary" type="button" onClick={onClose}>{t('Отмена')}</button>
        <button className="btn btn-primary" type="submit" disabled={saving || value === undefined}>{t('Сохранить')}</button>
      </div>}
      {error && <div className="field-hint error" role="alert">{error}</div>}
    </form>
  );
}

export function ServerNicknameDialog({ app }: { app: AppState }) {
  const server = app.nicknameServer;
  if (!server) return null;
  const close = () => app.setNicknameServer(null);
  return <Dialog title={t('Изменить ник на сервере')} onClose={close}>
    <div className="field-hint">{server.name}</div>
    <ServerNicknameForm key={server.id} app={app} serverId={server.id} onClose={close} />
  </Dialog>;
}
