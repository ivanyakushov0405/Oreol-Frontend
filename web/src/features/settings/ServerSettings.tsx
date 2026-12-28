import { useEffect, useId, useRef, useState } from 'react';
import type { AppState } from '../../app/useAppState';
import { api, ApiError, type ImageFraming } from '../../shared/api';
import { Icon } from '../../shared/icons';
import { EVERYONE_ROLE_NAME, handleOf, SERVER_DELETED, SERVER_LEFT, SERVER_UPDATED, type Server } from '../../shared/model';
import { Avatar, DEFAULT_IMAGE_FRAMING } from '../../shared/ui/Avatar';
import { Dialog } from '../../shared/ui/Dialog';
import { HoldButton } from '../../shared/ui/HoldButton';
import { ImageFramingFields } from '../../shared/ui/ImageFramingFields';
import { ServerInvites } from '../servers/ServerInvites';
import { DisplayName } from '../members/Nick';
import { ModerationDialog, ServerBans } from '../members/Moderation';
import { currentServerPresence, ServerCard, ServerCardImages } from '../servers/ServerCard';
import { ChannelsSettings } from './ChannelsSettings';
import { RolesEditor } from './RolesEditor';
import { Toggle } from './Toggle';
import { Soon } from './UserSettings';
import { canOpenServerSection, type ServerSection } from './nav';
import { t } from '../../shared/i18n';

export function ServerSettingsBody({ app, section, onSection }: { app: AppState; section: ServerSection; onSection: (value: ServerSection) => void }) {
  const canEdit = app.server.ownerId === app.me.id;
  const [moderate, setModerate] = useState<{ username: string; serverId: string } | null>(null);
  switch (canOpenServerSection(section, app.server, app.me.id) ? section : 'overview') {
    case 'overview-edit':
      return <div className="server-overview"><ServerOverviewFields key={app.server.id} server={app.server} onDone={() => onSection('overview')} /></div>;
    case 'overview':
      return <ServerOverview key={app.server.id} app={app} canEdit={canEdit} onEdit={() => onSection('overview-edit')} />;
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
              {canEdit && m.username !== app.name && <button type="button" className="round" title={t('Модерация')}
                aria-label={t('Модерация: {0}', { 0: m.displayName || m.username })}
                onClick={() => setModerate({ username: m.username, serverId: app.server.id })}>
                <Icon name="shield" size={18} />
              </button>}
            </div>
          ))}
          {moderate?.serverId === app.server.id && <ModerationDialog app={app} username={moderate.username} onClose={() => setModerate(null)} />}
        </div>
      );
    case 'channels':
      return <ChannelsSettings app={app} />;
    case 'invites':
      return <ServerInvites key={app.server.id} server={app.server} />;
    case 'audit':
      return <Soon title={t('Журнал аудита')} />;
    case 'moderation':
      return <ServerBans key={app.server.id} app={app} />;
  }
}

function ServerOverview({ app, canEdit, onEdit }: { app: AppState; canEdit: boolean; onEdit: () => void }) {
  const { server } = app;
  return (
    <div className="server-overview">
      <ServerCard server={server} presence={currentServerPresence(app)} showPrivacy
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
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [bannerFile, setBannerFile] = useState<File | null>(null);
  const [avatarFraming, setAvatarFraming] = useState<ImageFraming>();
  const [bannerFraming, setBannerFraming] = useState<ImageFraming>();
  const [removeAvatar, setRemoveAvatar] = useState(false);
  const [removeBanner, setRemoveBanner] = useState(false);
  const [privacy, setPrivacy] = useState<boolean>();
  const privacyLabel = useId();
  const avatarInput = useRef<HTMLInputElement>(null);
  const bannerInput = useRef<HTMLInputElement>(null);
  const avatarPreview = useImagePreview(avatarFile);
  const bannerPreview = useImagePreview(bannerFile);
  const [avatarImage, setAvatarImage] = useState<HTMLImageElement | null>(null);
  const [bannerImage, setBannerImage] = useState<HTMLImageElement | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const draftName = name ?? server.name;
  const draftAbout = about ?? server.about;
  const savedPrivacy = server.private !== false;
  const draftPrivacy = privacy ?? savedPrivacy;
  const hasAvatar = !!(avatarFile || (!removeAvatar && server.avatar));
  const hasBanner = !!(bannerFile || (!removeBanner && server.banner));
  const draftAvatarFraming = avatarFraming ?? (avatarFile ? DEFAULT_IMAGE_FRAMING : server.avatarFraming ?? DEFAULT_IMAGE_FRAMING);
  const draftBannerFraming = bannerFraming ?? (bannerFile ? DEFAULT_IMAGE_FRAMING : server.bannerFraming ?? DEFAULT_IMAGE_FRAMING);
  const dirty = draftName.trim() !== server.name || draftAbout.trim() !== server.about || draftPrivacy !== savedPrivacy ||
    !!avatarFile || !!bannerFile || !!avatarFraming || !!bannerFraming ||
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
        if (avatarFile) body.set('avatar', avatarFile);
        else if (removeAvatar) body.set('removeAvatar', 'true');
        if (bannerFile) body.set('banner', bannerFile);
        else if (removeBanner) body.set('removeBanner', 'true');
        if (avatarFraming && hasAvatar) {
          body.set('avatarFraming', JSON.stringify(avatarFraming));
          if (!avatarFile && server.avatar) body.set('avatarSource', server.avatar);
        }
        if (bannerFraming && hasBanner) {
          body.set('bannerFraming', JSON.stringify(bannerFraming));
          if (!bannerFile && server.banner) body.set('bannerSource', server.banner);
        }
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
        <ServerCardImages server={{ ...server,
          short: draftName.trim().replace(/\s+/g, ' ') === server.name ? server.short : (Array.from(draftName.trim())[0] ?? '').toUpperCase(),
          avatar: avatarPreview ?? (removeAvatar ? null : server.avatar),
          banner: bannerPreview ?? (removeBanner ? null : server.banner),
          avatarFraming: draftAvatarFraming, bannerFraming: draftBannerFraming }}
          edit={{ disabled: saving, onAvatar: () => avatarInput.current?.click(), onBanner: () => bannerInput.current?.click(),
            avatarImageRef: setAvatarImage, bannerImageRef: setBannerImage }} />
        <input hidden type="file" ref={avatarInput} accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          if (file) {
            setAvatarFile(file);
            setAvatarFraming(undefined);
            setRemoveAvatar(false);
          }
          e.currentTarget.value = '';
        }} />
        <input hidden type="file" ref={bannerInput} accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          if (file) {
            setBannerFile(file);
            setBannerFraming(undefined);
            setRemoveBanner(false);
          }
          e.currentTarget.value = '';
        }} />
        <div className="acc-list server-edit-fields">
          {hasAvatar && <section className="acc-input">
            <span className="field-label">{t('Аватар')}</span>
            <ImageFramingFields kind="avatar" image={avatarImage} framing={draftAvatarFraming} disabled={saving} onChange={setAvatarFraming} />
            <button type="button" className="btn btn-secondary btn-xs" disabled={saving} onClick={() => {
              setAvatarFile(null);
              setAvatarFraming(undefined);
              setRemoveAvatar(true);
            }}>{t('Убрать аватар')}</button>
          </section>}
          {hasBanner && <section className="acc-input">
            <span className="field-label">{t('Баннер')}</span>
            <ImageFramingFields kind="banner" image={bannerImage} framing={draftBannerFraming} disabled={saving} onChange={setBannerFraming} />
            <button type="button" className="btn btn-secondary btn-xs" disabled={saving} onClick={() => {
              setBannerFile(null);
              setBannerFraming(undefined);
              setRemoveBanner(true);
            }}>{t('Убрать баннер')}</button>
          </section>}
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
