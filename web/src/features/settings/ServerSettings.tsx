import { useEffect, useId, useRef, useState } from 'react';
import type { AppState } from '../../app/useAppState';
import { api, ApiError } from '../../shared/api';
import { Icon } from '../../shared/icons';
import { EVERYONE_ROLE_NAME, handleOf, SERVER_DELETED, SERVER_LEFT, SERVER_UPDATED, type Server } from '../../shared/model';
import { Avatar } from '../../shared/ui/Avatar';
import { Dialog } from '../../shared/ui/Dialog';
import { HoldButton } from '../../shared/ui/HoldButton';
import { ServerInvites } from '../servers/ServerInvites';
import { DisplayName } from '../members/Nick';
import { ServerCard, ServerCardImages, SERVER_GRADIENTS } from '../servers/ServerCard';
import { ChannelsSettings } from './ChannelsSettings';
import { RolesEditor } from './RolesEditor';
import { Toggle } from './Toggle';
import { Soon } from './UserSettings';
import { canOpenServerSection, type ServerSection } from './nav';
import { t } from '../../shared/i18n';

export function ServerSettingsBody({ app, section, onSection }: { app: AppState; section: ServerSection; onSection: (value: ServerSection) => void }) {
  const canEdit = app.server.ownerId === app.me.id;
  const counts = { memberCount: app.members.length, onlineCount: app.membersOnline.length };
  switch (canOpenServerSection(section, app.server, app.me.id) ? section : 'overview') {
    case 'overview-edit':
      return <div className="server-overview"><ServerOverviewFields key={app.server.id} server={app.server} onDone={() => onSection('overview')} /></div>;
    case 'overview':
      return <ServerOverview key={app.server.id} server={app.server} canEdit={canEdit} {...counts} onEdit={() => onSection('overview-edit')} />;
    case 'roles':
      return <RolesEditor key={app.server.id} app={app} canEdit={canEdit} />;
    case 'members':
      return (
        <div className="card">
          <h3>{t('Участники: ')}{app.members.length}</h3>
          <p className="hint">{t('Все, кто состоит на сервере; ')}{app.membersOnline.length}{t(' сейчас в сети')}</p>
          {app.members.map((m) => (
            <div className="list-row" key={m.username}>
              <Avatar name={m.username} size={28} status={m.status} />
              <span className="grow" style={{ color: 'var(--text-primary)' }}>
                <DisplayName name={m.username} />
                {m.username === app.name ? t(' (вы)') : ''}
              </span>
              <span>{handleOf(m.username)}</span>
            </div>
          ))}
        </div>
      );
    case 'channels':
      return <ChannelsSettings app={app} />;
    case 'invites':
      return <ServerInvites key={app.server.id} serverId={app.server.id} />;
    case 'audit':
      return <Soon title={t('Журнал аудита')} />;
    case 'moderation':
      return <Soon title={t('Модерация')} />;
  }
}

function ServerOverview({ server, canEdit, memberCount, onlineCount, onEdit }: { server: Server; canEdit: boolean; memberCount: number; onlineCount: number; onEdit: () => void }) {
  return (
    <div className="server-overview">
      <ServerCard server={server} memberCount={memberCount} onlineCount={onlineCount} showPrivacy
        typeLabel={server.private === false ? t('Публичный') : t('Приватный')}>
        <b>{t('Роли')}</b>
        <div className="server-card-roles">
          {canEdit && <span className="owner-role">{t('Владелец')}</span>}
          <span>{EVERYONE_ROLE_NAME}</span>
        </div>
      </ServerCard>
      {canEdit && <div className="acc-actions-end server-overview-edit">
        <button type="button" className="btn btn-primary acc-edit-btn" onClick={onEdit}><Icon name="pencil" size={20} />{t('Редактировать')}</button>
      </div>}
      {canEdit && <DeleteServer server={server} />}
    </div>
  );
}

function useImagePreview(file: File | null) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!file) {
      setUrl(undefined);
      return;
    }
    const preview = URL.createObjectURL(file);
    setUrl(preview);
    return () => URL.revokeObjectURL(preview);
  }, [file]);
  return url;
}

function ServerOverviewFields({ server, onDone }: { server: Server; onDone: () => void }) {
  const [name, setName] = useState<string | null>(null);
  const [about, setAbout] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [bannerFile, setBannerFile] = useState<File | null>(null);
  const [removeAvatar, setRemoveAvatar] = useState(false);
  const [removeBanner, setRemoveBanner] = useState(false);
  const [privacy, setPrivacy] = useState<boolean>();
  const privacyLabel = useId();
  const avatarInput = useRef<HTMLInputElement>(null);
  const bannerInput = useRef<HTMLInputElement>(null);
  const avatarPreview = useImagePreview(avatarFile);
  const bannerPreview = useImagePreview(bannerFile);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const draftName = name ?? server.name;
  const draftAbout = about ?? server.about;
  const savedPrivacy = server.private !== false;
  const draftPrivacy = privacy ?? savedPrivacy;
  const savedBanner = server.bannerGradient ?? server.gradient;
  const draftBanner = banner ?? savedBanner;
  const draftAvatarGradient = banner ?? server.gradient;
  const hasAvatar = !!(avatarFile || (!removeAvatar && server.avatar));
  const hasBanner = !!(bannerFile || (!removeBanner && server.banner));
  const dirty = draftName.trim() !== server.name || draftAbout.trim() !== server.about || draftPrivacy !== savedPrivacy ||
    (banner !== null && (draftBanner !== savedBanner || draftAvatarGradient !== server.gradient)) || !!avatarFile || !!bannerFile ||
    (removeAvatar && !!server.avatar) || (removeBanner && !!server.banner);
  return (
    <form className="server-edit-form" onSubmit={async (e) => {
      e.preventDefault();
      if (!dirty || saving || !draftName.trim()) return;
      setSaving(true);
      setError('');
      try {
        const body = new FormData();
        if (name !== null) body.set('name', name);
        if (about !== null) body.set('about', about);
        if (draftPrivacy !== savedPrivacy) body.set('private', String(draftPrivacy));
        if (banner !== null) body.set('bannerGradient', banner);
        if (avatarFile) body.set('avatar', avatarFile);
        else if (removeAvatar) body.set('removeAvatar', 'true');
        if (bannerFile) body.set('banner', bannerFile);
        else if (removeBanner) body.set('removeBanner', 'true');
        const { server: fresh } = await api<{ server: Server }>(`/api/servers/${encodeURIComponent(server.id)}`, { method: 'PATCH', body });
        window.dispatchEvent(new CustomEvent<Server>(SERVER_UPDATED, { detail: fresh }));
        onDone();
      } catch (err) {
        setError(err instanceof ApiError ? err.fields.name || err.message : t('Не удалось сохранить настройки сервера'));
      } finally {
        setSaving(false);
      }
    }}>
      <div className="card profile-card server-overview-card server-edit-card">
        <ServerCardImages server={{ ...server, gradient: draftAvatarGradient, short: Array.from(draftName.trim()).slice(0, 2).join('').toUpperCase(),
          avatar: avatarPreview ?? (removeAvatar ? null : server.avatar),
          banner: bannerPreview ?? (removeBanner ? null : server.banner), bannerGradient: draftBanner }} />
        <div className="upload-actions server-edit-uploads">
          <input hidden type="file" ref={avatarInput} accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            if (file) setAvatarFile(file);
            e.currentTarget.value = '';
          }} />
          <input hidden type="file" ref={bannerInput} accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            if (file) setBannerFile(file);
            e.currentTarget.value = '';
          }} />
          <button type="button" className="btn btn-secondary btn-xs" disabled={saving} onClick={() => avatarInput.current?.click()}>
            {hasAvatar ? t('Сменить аватар') : t('Загрузить аватар')}
          </button>
          <button type="button" className="btn btn-secondary btn-xs" disabled={saving} onClick={() => bannerInput.current?.click()}>
            {hasBanner ? t('Сменить баннер') : t('Загрузить баннер')}
          </button>
          {hasAvatar && <button type="button" className="btn btn-secondary btn-xs" disabled={saving} onClick={() => {
            setAvatarFile(null);
            setRemoveAvatar(true);
          }}>{t('Убрать аватар')}</button>}
          {hasBanner && <button type="button" className="btn btn-secondary btn-xs" disabled={saving} onClick={() => {
            setBannerFile(null);
            setRemoveBanner(true);
          }}>{t('Убрать баннер')}</button>}
        </div>
      <div className="acc-list server-edit-fields">
        <fieldset className="server-banner-picker" disabled={saving}>
          <legend className="field-label">{t('Градиент фона')}</legend>
          <div className="server-avatar-options">
            {SERVER_GRADIENTS.map((gradient, index) => (
              <label className="server-gradient-option" key={gradient} style={{ background: gradient }}>
                <input type="radio" name="banner-gradient" checked={gradient === draftBanner && gradient === draftAvatarGradient} onChange={() => setBanner(gradient)}
                  aria-label={t('Градиент {0}', { 0: index + 1 })} />
              </label>
            ))}
          </div>
        </fieldset>
        <label className="acc-input">
          <span className="field-label">{t('Название сервера')}</span>
          <input className="input" value={draftName} maxLength={48} required disabled={saving} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="acc-input">
          <span className="field-label">{t('Описание')}</span>
          <textarea className="input textarea" rows={3} value={draftAbout} maxLength={190} disabled={saving} onChange={(e) => setAbout(e.target.value)} />
          <span className="field-hint">{draftAbout.length}/190</span>
        </label>
        <div className="server-privacy-row">
          <span id={privacyLabel}>{t('Приватный')}</span>
          <Toggle on={draftPrivacy} onChange={setPrivacy} disabled={saving} labelledBy={privacyLabel} />
        </div>
      </div>
      {error && <span className="field-hint error" role="alert">{error}</span>}
      </div>
      <div className="acc-actions-end">
        <button type="button" className="btn btn-secondary" disabled={saving} onClick={onDone}>{t('Отмена')}</button>
        <button type="submit" className="btn btn-primary" disabled={!dirty || saving || !draftName.trim()}>
          {saving ? t('Сохраняем…') : t('Сохранить')}
        </button>
      </div>
    </form>
  );
}

function DeleteServer({ server }: { server: Server }) {
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const confirmed = confirmation.trim() === server.name;
  const close = () => { if (!busy) setOpen(false); };
  const remove = async () => {
    if (busy || !confirmed) return;
    setBusy(true);
    setError('');
    try {
      await api(`/api/servers/${encodeURIComponent(server.id)}`, { method: 'DELETE', body: { name: confirmation.trim() } });
      window.dispatchEvent(new CustomEvent(SERVER_DELETED, { detail: server.id }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Не удалось удалить сервер'));
      setBusy(false);
    }
  };
  return (
    <div className="card danger-card server-delete-card" data-confirming={open || undefined}>
      <div className="danger-card-text">
        <b>{t('Удаление сервера')}</b>
        <p className="hint">{t('Каналы и сообщения удалятся у всех участников. Отменить это нельзя.')}</p>
      </div>
      <button className="btn btn-danger-solid btn-trash" onClick={() => {
        setConfirmation('');
        setError('');
        setOpen(true);
      }}>
        <Icon name="trash" size={20} />{t('Удалить сервер')}
      </button>
      {open && (
        <Dialog title={t('Удалить сервер «{0}»?', { 0: server.name })} onClose={close}>
          <form className="dialog-form" onSubmit={(e) => e.preventDefault()}>
            <p className="hint">{t('Каналы и сообщения удалятся у всех участников. Отменить это нельзя.')}</p>
            <label className="acc-input">
              <span className="field-label">{t('Введите название сервера для подтверждения')}</span>
              <input className="input" autoFocus autoComplete="off" disabled={busy} value={confirmation} onChange={(e) => {
                setConfirmation(e.target.value);
                setError('');
              }} />
            </label>
            {error && <span className="field-hint error" role="alert">{error}</span>}
            <div className="dialog-actions">
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={close}>{t('Отмена')}</button>
              <HoldButton onDone={remove} disabled={busy || !confirmed}>
                <Icon name="trash" size={20} />
                {t('Удалить навсегда')}
              </HoldButton>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}

export function LeaveServerButton({ app, mobile = false }: { app: AppState; mobile?: boolean }) {
  const [open, setOpen] = useState(false);
  if (app.server.ownerId === app.me.id) return null;
  return (
    <>
      <button type="button" className={mobile ? 'm-item danger' : 'nav-item danger'} data-ico="logout" onClick={() => setOpen(true)}>
        <span className="si"><Icon name="logout" size={18} /></span>
        {t('Выйти с сервера')}
      </button>
      {open && <LeaveServerDialog app={app} server={app.server} onClose={() => setOpen(false)} />}
    </>
  );
}

export function LeaveServerDialog({ app, server, onClose }: { app: AppState; server: Server; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const close = () => { if (!busy) onClose(); };
  const leave = async () => {
    if (busy) return;
    const id = server.id;
    setBusy(true);
    try {
      await api(`/api/servers/${encodeURIComponent(id)}/membership`, { method: 'DELETE' });
      onClose();
      window.dispatchEvent(new CustomEvent(SERVER_LEFT, { detail: id }));
    } catch (err) {
      app.notify(err instanceof Error ? err.message : t('Не удалось выйти с сервера'), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title={t('Выйти с сервера «{0}»?', { 0: server.name })} onClose={close}>
        <div className="dialog-actions">
          <button className="btn btn-secondary" disabled={busy} onClick={close}>{t('Отмена')}</button>
          <button className="btn btn-primary" disabled={busy} onClick={() => void leave()}>{t('Выйти с сервера')}</button>
        </div>
    </Dialog>
  );
}

/**
 * Icon press animation: the data-press attribute restarts it on every click (React does not own the attribute,
 * so className changes do not overwrite it).
 */
