import type { ReactNode, Ref } from 'react';
import type { AppState } from '../../app/useAppState';
import { plural, t } from '../../shared/i18n';
import { serverBackground, type Server } from '../../shared/model';
import { Icon } from '../../shared/icons';
import { ServerAvatarPhoto, ServerBanner } from './ServerImages';

export const SERVER_GRADIENTS = [
  'linear-gradient(135deg,#ff6fd8,#7a5cff)',
  'linear-gradient(135deg,#ffb36b,#ff5c7a)',
  'linear-gradient(135deg,#3ddc97,#00a8cc)',
  'linear-gradient(135deg,#62b8ff,#6554ae)',
  'linear-gradient(135deg,#ffd269,#de6950)',
  'linear-gradient(135deg,#9ac968,#218c7d)',
];

export type ServerCardData = Pick<Server, 'name' | 'short' | 'gradient' | 'bannerGradient' | 'banner' | 'avatar' | 'avatarFraming' | 'bannerFraming' | 'about' | 'private'>;
export type ServerInvitePreview = { card: ServerCardData; memberCount: number; onlineCount?: number; voiceCount?: number; member: boolean; serverId?: string; expiresAt?: string };

type ServerPresence = { voice: number; online?: number; total?: number };

export function currentServerPresence(app: AppState): ServerPresence {
  const counts = app.serverMemberCounts[app.server.id];
  return {
    voice: app.serverVoiceCount,
    online: counts?.online ?? (app.membersReady ? app.membersOnline.length : undefined),
    total: counts?.total ?? (app.membersReady ? app.members.length : app.server.memberCount),
  };
}

export function ServerPresenceCounts({ voice, online, total }: ServerPresence) {
  return <span className="server-list-counts">
    {voice > 0 && <span className="in-voice">{t('{0} в войсе', { 0: voice })}</span>}
    <span className="online">{t('{0} в сети', { 0: online ?? '…' })}</span>
    {total !== undefined && <span>{plural(total, 'участник', 'участника', 'участников')}</span>}
  </span>;
}

export function hasInviteErrorCard(message: string) {
  return message === t('Приглашение истекло') ||
    message === t('Сервер недоступен по прямой ссылке') || message === t('Сервер был удален');
}

export function ServerInviteErrorCard({ message }: { message: string }) {
  const subtitle = message === t('Сервер недоступен по прямой ссылке') ? t('Этот сервер приватный')
    : message === t('Сервер был удален') ? null
    : t('Попросите отправить новое приглашение');
  return (
    <div className="card server-invite-status server-invite-expired">
      <span className="server-invite-expired-icon" aria-hidden="true"><Icon name="broken-torus" size={30} /></span>
      <div>
        <strong>{message}</strong>
        {subtitle && <p>{subtitle}</p>}
      </div>
    </div>
  );
}

export function ServerCardImages({ server, edit }: {
  server: ServerCardData;
  edit?: {
    disabled: boolean;
    onAvatar: () => void;
    onBanner: () => void;
    avatarImageRef?: Ref<HTMLImageElement>;
    bannerImageRef?: Ref<HTMLImageElement>;
  };
}) {
  const banner = <ServerBanner server={server} imageRef={edit?.bannerImageRef} />;
  const avatar = <span className="avatar server-card-avatar" aria-hidden="true" style={{ background: serverBackground(server) }}>
    {!server.avatar && server.short}
    <ServerAvatarPhoto server={server} imageRef={edit?.avatarImageRef} />
  </span>;
  if (!edit) return <>{banner}{avatar}</>;
  const bannerLabel = server.banner ? t('Сменить баннер') : t('Загрузить баннер');
  const avatarLabel = server.avatar ? t('Сменить аватар') : t('Загрузить аватар');
  return (
    <>
      <button type="button" className="banner-edit" aria-label={bannerLabel} title={bannerLabel} disabled={edit.disabled} onClick={edit.onBanner}>
        {banner}
        <span className="image-edit-camera" aria-hidden="true"><Icon name="camera" size={20} /></span>
      </button>
      <button type="button" className="avatar-edit" aria-label={avatarLabel} title={avatarLabel} disabled={edit.disabled} onClick={edit.onAvatar}>
        {avatar}
        <span className="image-edit-camera" aria-hidden="true"><Icon name="camera" size={20} /></span>
      </button>
    </>
  );
}

export function ServerPrivacyLock({ size = 22 }: { size?: number }) {
  return (
    <span className="server-card-lock" role="img" aria-label={t('Приватный')} title={t('Приватный')}>
      <Icon name="lock" size={size} />
    </span>
  );
}

export function ServerCard({ server, presence, typeLabel, showPrivacy, children }: { server: ServerCardData; presence: ServerPresence; typeLabel?: string; showPrivacy?: boolean; children?: ReactNode }) {
  return (
    <div className="card profile-card server-overview-card">
      <ServerCardImages server={server} />
      <h2 className={showPrivacy && server.private ? 'server-card-private-title' : undefined}>
        <span className="server-card-title">
          {showPrivacy && server.private && <ServerPrivacyLock />}
          {server.name}
        </span>
      </h2>
      <div className="handle">
        <ServerPresenceCounts {...presence} />
      </div>
      <div className="server-card-section">
        <b>{t('Описание')}</b>
        <p className="hint">{server.about || t('Не заполнено')}</p>
      </div>
      {typeLabel && <div className="server-card-section"><b>{t('Тип')}:</b> {typeLabel}</div>}
      {children && <div className="server-card-section">{children}</div>}
    </div>
  );
}

export function InviteServerCard({ preview }: { preview: ServerInvitePreview }) {
  return (
    <ServerCard server={preview.card} presence={{ voice: preview.voiceCount ?? 0, online: preview.onlineCount, total: preview.memberCount }} showPrivacy>
      <b>{t('Общие друзья')}</b>
      <p className="hint">{t('Список друзей пока недоступен')}</p>
    </ServerCard>
  );
}

export function InviteServerSkeleton() {
  return (
    <div className="card profile-card server-overview-card server-invite-skeleton" aria-busy="true" aria-label={t('Загружаем приглашение…')}>
      <div className="banner skel" />
      <span className="avatar server-card-avatar skel" />
      <span className="skel invite-skel-title" />
      <span className="skel invite-skel-count" />
      {[0, 1].map((section) => (
        <div className="server-card-section" key={section}>
          <span className="skel invite-skel-label" />
          <span className="skel invite-skel-copy" />
        </div>
      ))}
    </div>
  );
}
