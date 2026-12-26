import { useRef, useState, type ReactNode } from 'react';
import type { AppState } from '../../app/useAppState';
import { api, ApiError, type ImageFraming, type Me } from '../../shared/api';
import { Icon, StrikeIcon } from '../../shared/icons';
import { handleOf } from '../../shared/model';
import { Avatar, Banner, DEFAULT_IMAGE_FRAMING } from '../../shared/ui/Avatar';
import { Dialog } from '../../shared/ui/Dialog';
import { ImageFramingFields } from '../../shared/ui/ImageFramingFields';
import { HoldButton } from '../../shared/ui/HoldButton';
import { STATUS_ITEMS } from '../account/AccountMenu';
import { pressIcon } from './SettingsScreen';
import { springPress } from '../../shared/ui/press';
import { t } from '../../shared/i18n';

function maskEmail(email: string) {
  const [user, domain] = email.split('@');
  return `${user?.[0] ?? ''}•••••@${domain ?? ''}`;
}

function formatPhone(phone: string | null | undefined) {
  if (!phone) return '';
  return phoneInput(phone);
}

function phoneInput(raw: string) {
  let d = raw.replace(/\D/g, '').slice(0, 15);
  if (!d) return '';
  if (d[0] === '8') d = '7' + d.slice(1);
  if (d[0] !== '7') return '+' + d;
  const p = d.slice(1, 11);
  let out = '+7';
  if (p.length) out += ' (' + p.slice(0, 3);
  if (p.length > 3) out += ') ' + p.slice(3, 6);
  if (p.length > 6) out += '-' + p.slice(6, 8);
  if (p.length > 8) out += '-' + p.slice(8, 10);
  return out;
}

function errText(e: unknown, fallback: string) {
  return e instanceof Error && e.message ? e.message : fallback;
}

function PasswordDialog({ app, onClose }: { app: AppState; onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next.length < 8) return setErrs({ password: t('Минимум 8 символов') });
    if (next !== repeat) return setErrs({ repeat: t('Пароли не совпадают') });
    setBusy(true);
    setErrs({});
    try {
      await api('/api/account/password', { method: 'POST', body: { current, password: next } });
      app.notify(t('Пароль изменён. Другие сессии завершены'), 'success');
      onClose();
    } catch (err) {
      setErrs(err instanceof ApiError && Object.keys(err.fields).length ? err.fields : { _: errText(err, t('Не удалось сменить пароль')) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title={t('Сменить пароль')} onClose={onClose}>
      <form className="dialog-form" onSubmit={submit}>
        <AccField label={t('Текущий пароль')} error={errs.current}>
          <PasswordInput autoComplete="current-password" autoFocus value={current} onChange={setCurrent} />
        </AccField>
        <AccField label={t('Новый пароль')} error={errs.password}>
          <PasswordInput value={next} onChange={setNext} />
        </AccField>
        <AccField label={t('Повторите новый пароль')} error={errs.repeat}>
          <PasswordInput value={repeat} onChange={setRepeat} />
        </AccField>
        {errs._ && <p className="field-hint error">{errs._}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {t('Отмена')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !current || !next}>
            {busy ? t('Сохраняем…') : t('Сменить пароль')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function PasswordInput({
  value,
  onChange,
  autoComplete = 'new-password',
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  autoComplete?: string;
  autoFocus?: boolean;
}) {
  const [show, setShow] = useState(false);
  return (
    <span className="pw-wrap">
      <input
        className="input"
        type={show ? 'text' : 'password'}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <button
        type="button"
        className="pw-eye"
        title={show ? t('Скрыть пароль') : t('Показать пароль')}
        aria-label={show ? t('Скрыть пароль') : t('Показать пароль')}
        aria-pressed={show}
        onClick={(e) => {
          e.preventDefault();
          setShow((x) => !x);
        }}
      >
        <StrikeIcon name="eye" off={show} size={18} />
      </button>
    </span>
  );
}

function DeleteDialog({ app, onClose }: { app: AppState; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api('/api/account', { method: 'DELETE', body: { password } });
      app.logout();
    } catch (er) {
      setErr(errText(er, t('Не удалось удалить аккаунт')));
      setBusy(false);
    }
  };
  return (
    <Dialog title={t('Удалить аккаунт?')} onClose={onClose}>
      {/* Enter in the password field does nothing: deleting takes holding the button. */}
      <form className="dialog-form" onSubmit={(e) => e.preventDefault()}>
        <p className="hint" style={{ margin: 0 }}>
          {t('Аккаунт будет удалён без возможности восстановления. Для подтверждения введите пароль.')}
        </p>
        <AccField label={t('Пароль')} error={err ?? undefined} reserve>
          <PasswordInput autoComplete="new-password" autoFocus value={password} onChange={setPassword} />
        </AccField>
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {t('Отмена')}
          </button>
          <HoldButton onDone={submit} disabled={busy || !password}>
            <Icon name="trash" size={20} />
            {/* The label stays put while deleting: a different text changed the width and the full button jerked. */}
            {t('Удалить навсегда')}
          </HoldButton>
        </div>
      </form>
    </Dialog>
  );
}

/** `reserve` keeps the error line's space while there is no error, so the buttons below do not jump when it appears. */
function AccField({ label, error, reserve, children }: { label: string; error?: string; reserve?: boolean; children: ReactNode }) {
  return (
    <label className="acc-input">
      <span className="field-label">{label}</span>
      {children}
      {(error || reserve) && <span className={'field-hint error' + (error ? '' : ' empty')}>{error || ' '}</span>}
    </label>
  );
}

function StatusPicker({ app }: { app: AppState }) {
  return (
    <div className="status-picker" role="radiogroup" aria-label={t('Статус')}>
      {STATUS_ITEMS.map((s) => (
        <button
          key={s.id}
          type="button"
          role="radio"
          aria-checked={app.status === s.id}
          className={'status-chip' + (app.status === s.id ? ' on' : '')}
          onClick={(e) => {
            pressIcon(e.currentTarget);
            springPress(e.currentTarget);
            app.setStatus(s.id);
          }}
        >
          <i className={`acct-dot status-${s.id}`} />
          {s.label}
        </button>
      ))}
    </div>
  );
}

function AccountHead({
  app,
  children,
  onAvatar,
  onBanner,
  avatarFraming,
  bannerFraming,
  avatarImageRef,
  bannerImageRef,
  imageControlsDisabled,
}: {
  app: AppState;
  children: ReactNode;
  onAvatar?: () => void;
  onBanner?: () => void;
  avatarFraming?: ImageFraming;
  bannerFraming?: ImageFraming;
  avatarImageRef?: React.Ref<HTMLImageElement>;
  bannerImageRef?: React.Ref<HTMLImageElement>;
  imageControlsDisabled?: boolean;
}) {
  const banner = <Banner name={app.name} framing={bannerFraming} fallbackBanner={app.me.banner ?? undefined} imageRef={bannerImageRef} />;
  const avatar = <Avatar name={app.name} size={80} status={app.status} framing={avatarFraming} imageRef={avatarImageRef}
    overlay={onAvatar && <span className="image-edit-camera" aria-hidden="true"><Icon name="camera" size={20} /></span>} />;
  const bannerLabel = app.me.banner ? t('Сменить баннер') : t('Загрузить баннер');
  const avatarLabel = app.me.avatar ? t('Сменить аватар') : t('Загрузить аватар');
  return (
    <div className="card profile-card account-head">
      {onBanner ? (
        <button type="button" className="banner-edit" aria-label={bannerLabel} title={bannerLabel}
          disabled={imageControlsDisabled} onClick={onBanner}>
          {banner}
          {app.me.banner
            ? <span className="image-edit-camera" aria-hidden="true"><Icon name="camera" size={20} /></span>
            : <span className="account-banner-upload" aria-hidden="true">
                <span className="btn btn-secondary btn-xs"><Icon name="camera" size={16} />{bannerLabel}</span>
              </span>}
        </button>
      ) : banner}
      {onAvatar ? (
        <button type="button" className="avatar-edit" aria-label={avatarLabel} title={avatarLabel}
          disabled={imageControlsDisabled} onClick={onAvatar}>
          {avatar}
        </button>
      ) : avatar}
      <h2>{app.me.displayName}</h2>
      {children}
    </div>
  );
}

function useImages(app: AppState) {
  const [busy, setBusy] = useState<'avatar' | 'banner' | null>(null);
  const avatarInput = useRef<HTMLInputElement>(null);
  const bannerInput = useRef<HTMLInputElement>(null);
  const image = async (kind: 'avatar' | 'banner', file?: File) => {
    setBusy(kind);
    try {
      const r = await api<{ user: Me }>(`/api/profile/${kind}`, file ? { method: 'PUT', body: file } : { method: 'DELETE' });
      app.updateMe(r.user);
    } catch (e) {
      app.notify(errText(e, t('Не удалось обновить изображение')), 'error');
    } finally {
      setBusy(null);
    }
  };
  const input = (kind: 'avatar' | 'banner', ref: React.RefObject<HTMLInputElement>) => (
    <input
      ref={ref}
      type="file"
      accept="image/png,image/jpeg,image/webp,image/gif"
      hidden
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (f) void image(kind, f);
      }}
    />
  );
  return {
    busy,
    pick: (kind: 'avatar' | 'banner') => (kind === 'avatar' ? avatarInput : bannerInput).current?.click(),
    remove: (kind: 'avatar' | 'banner') => void image(kind),
    inputs: (
      <>
        {input('avatar', avatarInput)}
        {input('banner', bannerInput)}
      </>
    ),
  };
}

const MAX_BIO = 190;

export function AccountView({ app, onEdit }: { app: AppState; onEdit: () => void }) {
  const [showEmail, setShowEmail] = useState(false);
  const [pw, setPw] = useState(false);
  const [del, setDel] = useState(false);
  const me = app.me;
  return (
    <>
      <AccountHead app={app}>
        <StatusPicker app={app} />
        <div className="acc-list acc-head-list">
          <div className="acc-field">
            <div className="overline">{t('О себе')}</div>
            <div className={'v' + (me.bio ? ' bio' : ' muted')}>{me.bio || t('Не заполнено')}</div>
          </div>
        </div>
      </AccountHead>
      <div className="card acc-card">
        <h3>{t('Данные аккаунта')}</h3>
        <div className="acc-list">
          <div className="acc-field">
            <div className="overline">{t('Имя пользователя')}</div>
            <div className="v">{handleOf(me.username)}</div>
          </div>
          <div className="acc-row">
            <div className="acc-field">
              <div className="overline">Email</div>
              <div className="v">{showEmail ? me.email : maskEmail(me.email)}</div>
            </div>
            <button type="button" className="btn btn-secondary btn-xs" onClick={() => setShowEmail((x) => !x)}>
              {showEmail ? t('Скрыть') : t('Показать')}
            </button>
          </div>
          <div className="acc-field">
            <div className="overline">{t('Телефон')}</div>
            <div className="v">{formatPhone(me.phone) || t('Не добавлен')}</div>
          </div>
        </div>
      </div>
      <div className="acc-actions-end">
        <button type="button" className="btn btn-primary acc-edit-btn" onClick={onEdit}>
          <Icon name="pencil" size={20} />
          {t('Редактировать')}
        </button>
      </div>
      <div className="card account-security">
        <h3>{t('Пароль и безопасность')}</h3>
        <div className="acc-actions">
          <button type="button" className="btn btn-primary" onClick={() => setPw(true)}>
            {t('Сменить пароль')}
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => app.notify(t('Двухфакторная аутентификация скоро будет'))}>
            {t('Включить 2FA (двухфакторная аутентификация)')}
          </button>
        </div>
      </div>
      <div className="card danger-card">
        <div className="grow">
          <b>{t('Удаление аккаунта')}</b>
          <p>{t('Аккаунт и все данные будут удалены без возможности восстановления.')}</p>
        </div>
        <button type="button" className="btn btn-danger-solid" onClick={() => setDel(true)}>
          <Icon name="trash" size={20} />
          {t('Удалить аккаунт')}
        </button>
      </div>
      {pw && <PasswordDialog app={app} onClose={() => setPw(false)} />}
      {del && <DeleteDialog app={app} onClose={() => setDel(false)} />}
    </>
  );
}

type ImageFramingDraft = { source: string; framing: ImageFraming };

function activeFraming(source: string | null, saved: ImageFraming | null | undefined, draft?: ImageFramingDraft) {
  const base = saved ?? DEFAULT_IMAGE_FRAMING;
  const framing = draft?.source === source ? draft.framing : base;
  return {
    framing,
    dirty: Boolean(source) && (framing.x !== base.x || framing.y !== base.y || framing.zoom !== base.zoom),
  };
}

export function AccountEdit({ app, onDone }: { app: AppState; onDone: () => void }) {
  const me = app.me;
  const initial = { username: me.username, email: me.email, phone: formatPhone(me.phone), displayName: me.displayName, bio: me.bio };
  const [form, setForm] = useState(initial);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const img = useImages(app);
  const [avatarDraft, setAvatarDraft] = useState<ImageFramingDraft>();
  const [bannerDraft, setBannerDraft] = useState<ImageFramingDraft>();
  const [avatarImage, setAvatarImage] = useState<HTMLImageElement | null>(null);
  const [bannerImage, setBannerImage] = useState<HTMLImageElement | null>(null);
  const avatar = activeFraming(me.avatar, me.avatarFraming, avatarDraft);
  const banner = activeFraming(me.banner, me.bannerFraming, bannerDraft);
  const set = (k: keyof typeof initial) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: k === 'phone' ? phoneInput(e.target.value) : e.target.value }));
  const changed = (k: keyof typeof initial) => form[k].trim() !== initial[k];
  const accDirty = (['username', 'email', 'phone', 'displayName'] as const).some(changed);
  const bioDirty = changed('bio');
  const profileDirty = bioDirty || avatar.dirty || banner.dirty;
  const dirty = accDirty || profileDirty;
  const imageControlsDisabled = saving || img.busy !== null;

  const save = async () => {
    setSaving(true);
    setErrs({});
    try {
      if (accDirty) {
        const r = await api<{ user: Me }>('/api/account', {
          method: 'PATCH',
          body: { displayName: form.displayName, username: form.username, email: form.email, phone: form.phone },
        });
        app.updateMe(r.user);
      }
      if (profileDirty) {
        const r = await api<{ user: Me }>('/api/profile', {
          method: 'PATCH',
          body: {
            ...(bioDirty && { bio: form.bio.trim() }),
            ...(avatar.dirty && { avatarSource: me.avatar, avatarFraming: avatar.framing }),
            ...(banner.dirty && { bannerSource: me.banner, bannerFraming: banner.framing }),
          },
        });
        app.updateMe(r.user);
      }
      app.notify(t('Изменения сохранены'), 'success');
      onDone();
    } catch (e) {
      setErrs(e instanceof ApiError && Object.keys(e.fields).length ? e.fields : { _: errText(e, t('Не удалось сохранить')) });
    } finally {
      setSaving(false);
    }
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (dirty && !saving && !img.busy) void save();
  };

  return (
    <>
      <AccountHead app={app} avatarFraming={avatar.framing} bannerFraming={banner.framing} imageControlsDisabled={imageControlsDisabled}
        avatarImageRef={setAvatarImage} bannerImageRef={setBannerImage}
        onAvatar={() => img.pick('avatar')} onBanner={() => img.pick('banner')}>
        {img.inputs}
        <div className="account-edit-sections">
          {me.avatar && <section>
            <span className="field-label">{t('Аватар')}</span>
            <ImageFramingFields kind="avatar" image={avatarImage} framing={avatar.framing} disabled={imageControlsDisabled}
              onChange={(framing) => me.avatar && setAvatarDraft({ source: me.avatar, framing })} />
            <button type="button" className="btn btn-secondary btn-xs" disabled={imageControlsDisabled} onClick={() => img.remove('avatar')}>
              {t('Убрать аватар')}
            </button>
          </section>}
          <section>
            <span className="field-label">{t('Статус')}</span>
            <StatusPicker app={app} />
          </section>
          {me.banner && <section>
            <span className="field-label">{t('Баннер')}</span>
            <ImageFramingFields kind="banner" image={bannerImage} framing={banner.framing} disabled={imageControlsDisabled}
              onChange={(framing) => me.banner && setBannerDraft({ source: me.banner, framing })} />
            <button type="button" className="btn btn-secondary btn-xs" disabled={imageControlsDisabled} onClick={() => img.remove('banner')}>
              {t('Убрать баннер')}
            </button>
          </section>}
        </div>
        {img.busy && <span className="field-hint" role="status">{t('Загрузка…')}</span>}
      </AccountHead>

      <form className="card acc-card" onSubmit={submit}>
        <h3>{t('Данные профиля')}</h3>
        <div className="acc-list">
          <AccField label={t('Отображаемое имя')} error={errs.displayName}>
            <input className="input" value={form.displayName} maxLength={32} onChange={set('displayName')} />
          </AccField>
          <label className="acc-input">
            <span className="field-label">{t('О себе')}</span>
            <textarea
              className="input textarea"
              rows={3}
              value={form.bio}
              maxLength={MAX_BIO}
              placeholder={t('Пара слов о себе для карточки участника')}
              onChange={set('bio')}
            />
            <span className="field-hint">
              {form.bio.length}/{MAX_BIO}
            </span>
          </label>
        </div>
        <button type="submit" hidden />
      </form>

      <form className="card acc-card" onSubmit={submit}>
        <h3>{t('Данные аккаунта')}</h3>
        <div className="acc-list">
          <AccField label={t('Имя пользователя')} error={errs.username}>
            <span className="input-at">
              <span className="at" aria-hidden="true">@</span>
              <input className="input" value={form.username} maxLength={32} autoComplete="username" onChange={(e) => setForm((f) => ({ ...f, username: e.target.value.replace(/^@+/, '') }))} />
            </span>
          </AccField>
          <AccField label="Email" error={errs.email}>
            <input className="input" type="email" value={form.email} autoComplete="email" onChange={set('email')} />
          </AccField>
          <AccField label={t('Телефон')} error={errs.phone}>
            <input className="input" type="tel" value={form.phone} placeholder="+7 (___) ___-__-__" autoComplete="tel" onChange={set('phone')} />
          </AccField>
        </div>
        {errs._ && <p className="field-hint error">{errs._}</p>}
        <button type="submit" hidden />
      </form>

      <div className="acc-actions-end">
        <button type="button" className="btn btn-secondary" onClick={onDone}>
          {t('Отмена')}
        </button>
        <button type="button" className="btn btn-primary" disabled={!dirty || saving || img.busy !== null} onClick={() => void save()}>
          {saving ? t('Сохраняем…') : t('Сохранить')}
        </button>
      </div>
    </>
  );
}
