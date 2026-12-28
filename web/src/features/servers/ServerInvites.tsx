import { useDirectChats } from '../chat/DirectChats';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../shared/api';
import { Icon } from '../../shared/icons';
import { t } from '../../shared/i18n';
import { paths } from '../../app/router';
import { handleOf, serverBackground, type Server } from '../../shared/model';
import { Avatar } from '../../shared/ui/Avatar';
import { Dialog } from '../../shared/ui/Dialog';
import { SearchField } from '../../shared/ui/SearchField';
import { ServerInviteErrorCard, InviteServerCard, InviteServerSkeleton, hasInviteErrorCard, SERVER_GRADIENTS as gradients, type ServerInvitePreview } from './ServerCard';
import { cachedInvitePreview, loadInvitePreview, reportInviteUnavailable } from './inviteLink';
import { ServerSearchResults } from './ServerSearch';

export function CreateServerDialog({ onClose, onCreated, allowSearch }: {
  onClose: () => void; onCreated: (server: Server) => void; allowSearch: boolean;
}) {
  const [screen, setScreen] = useState<'intro' | 'details' | 'privacy'>('intro');
  const [finding, setFinding] = useState(false);
  const [serverQuery, setServerQuery] = useState('');
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [gradient] = useState(() => Math.floor(Math.random() * gradients.length));
  const [avatar, setAvatar] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [isPrivate, setIsPrivate] = useState(false);
  const aboutId = useId();
  const aboutCountId = `${aboutId}-count`;
  const aboutLimit = 190;
  const selectedPrivacy = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const sizeAnimation = useRef<Animation>();
  const stepTransition = useRef<{ height: number; forward: boolean }>();
  const leavingScreen = useRef(false);
  const trimmedName = name.trim();
  const intro = screen === 'intro';
  const details = screen === 'details';
  const title = intro ? t('Что такое сервер?') : details ? t('Название и аватарка') : t('Доступ к серверу');

  const changeScreen = async (next: typeof screen, forward: boolean) => {
    const body = form.current;
    const dialog = body?.parentElement;
    if (leavingScreen.current) return;
    if (body && dialog) {
      leavingScreen.current = true;
      await new Promise<void>((resolve) => {
        const finish = () => {
          window.clearTimeout(timer);
          body.removeEventListener('animationend', onEnd);
          resolve();
        };
        const onEnd = (event: AnimationEvent) => {
          if (event.target === body && event.animationName === 'create-server-step-out') finish();
        };
        const timer = window.setTimeout(finish, 260);
        body.addEventListener('animationend', onEnd);
        body.dataset.stepDirection = forward ? 'forward' : 'back';
        body.dataset.stepMotion = 'out';
      });
      leavingScreen.current = false;
      if (form.current !== body) return;
      stepTransition.current = { height: dialog.offsetHeight, forward };
    }
    setScreen(next);
  };

  useLayoutEffect(() => {
    const transition = stepTransition.current;
    const dialog = form.current?.parentElement;
    if (!transition || !dialog || !form.current) return;
    stepTransition.current = undefined;
    sizeAnimation.current?.cancel();
    form.current.dataset.stepDirection = transition.forward ? 'forward' : 'back';
    form.current.dataset.stepMotion = 'in';
    const height = dialog.offsetHeight;
    if (height !== transition.height && typeof dialog.animate === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      sizeAnimation.current = dialog.animate({ height: [`${transition.height}px`, `${height}px`] }, {
        duration: 360, easing: 'cubic-bezier(.22,.61,.36,1)',
      });
    }
  }, [screen]);

  useEffect(() => {
    if (screen === 'privacy') selectedPrivacy.current?.focus();
  }, [screen]);

  useEffect(() => {
    if (!avatar) {
      setPreviewUrl('');
      return;
    }
    const url = URL.createObjectURL(avatar);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [avatar]);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy || leavingScreen.current || (!intro && !trimmedName)) return;
    setError('');
    if (screen !== 'privacy') {
      void changeScreen(intro ? 'details' : 'privacy', true);
      return;
    }
    setBusy(true);
    try {
      const body = new FormData();
      body.set('name', trimmedName);
      body.set('about', about.trim());
      body.set('gradient', String(gradient));
      body.set('private', String(isPrivate));
      if (avatar) body.set('avatar', avatar);
      const { server } = await api<{ server: Server }>('/api/servers', { body });
      onCreated(server);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.fields.name || err.fields.about) void changeScreen('details', false);
        setError(err.fields.name || err.fields.about || err.message);
      } else setError(t('Не удалось создать сервер'));
      setBusy(false);
    }
  };

  return (
    <Dialog title={title} onClose={() => !busy && onClose()}>
      <form ref={form} className="dialog-form create-server-form" data-intro={intro || undefined} onSubmit={submit}>
        {intro && <p className="hint create-server-intro">{t('Сервера это сообщества, через которые можно гибко общаться через голосовые комнаты, в которые можно легко подключаться и отключаться без нужды в звонке, или через чаты, разделённые по темам.')}</p>}
        {details && <>
          <div className="acc-input">
            <span className="create-server-name">
              <input className="input" autoFocus maxLength={48} placeholder={t('Название сервера')} aria-label={t('Название сервера')} value={name} onChange={(e) => {
                setName(e.target.value);
                setError('');
              }} />
              {trimmedName && <label className="server-avatar-preview server-avatar-upload" style={{ background: serverBackground({ avatar: previewUrl, gradient: gradients[gradient] }) }}>
                {!previewUrl && <span aria-hidden="true">{Array.from(trimmedName)[0].toUpperCase()}</span>}
                <span className="server-avatar-camera" aria-hidden="true"><Icon name="camera" size={20} /></span>
                <input type="file" aria-label={t('Загрузить аватарку сервера')} accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  if (!file) return;
                  setAvatar(file);
                  setError('');
                  e.currentTarget.value = '';
                }} />
              </label>}
            </span>
          </div>
          {trimmedName && avatar && <div className="server-avatar-actions">
            <button type="button" className="btn btn-secondary" onClick={() => {
              setAvatar(null);
              setError('');
            }}>{t('Убрать аватарку')}</button>
          </div>}
          <div className="acc-input">
            <label htmlFor={aboutId} className="field-label">{t('Описание')}</label>
            <textarea id={aboutId} className="input textarea" maxLength={aboutLimit} rows={3} placeholder={t('Расскажите, о чём этот сервер (необязательно)')}
              aria-describedby={aboutCountId} value={about} onChange={(e) => {
                setAbout(e.target.value);
                setError('');
              }} />
            <span id={aboutCountId} className="hint create-server-about-count" aria-label={t('Символов: {0} из {1}', { 0: about.length, 1: aboutLimit })}>
              {about.length} / {aboutLimit}
            </span>
          </div>
        </>}
        {screen === 'privacy' && <fieldset className="create-server-privacy" aria-label={title} disabled={busy}>
          <label>
            <input ref={isPrivate ? undefined : selectedPrivacy} type="radio" name="privacy" checked={!isPrivate} onChange={() => setIsPrivate(false)} />
            <span><b>{t('Публичный')}</b><span className="hint">{t('Пользователи Ореола могут вступить на сервер через поиск по названию или по постоянной ссылке.')}</span></span>
          </label>
          <label>
            <input ref={isPrivate ? selectedPrivacy : undefined} type="radio" name="privacy" checked={isPrivate} onChange={() => setIsPrivate(true)} />
            <span><b>{t('Приватный')}</b><span className="hint">{t('Владелец отправляет приглашения в личные сообщения. В течение 7 дней вступить сможет только получатель.')}</span></span>
          </label>
        </fieldset>}
        {error && <span className="field-hint error" role="alert">{error}</span>}
        <div className="dialog-actions">
          {!intro && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => {
            setError('');
            void changeScreen(details ? 'intro' : 'details', false);
          }}>{t('Назад')}</button>}
          <button className="btn btn-primary" disabled={busy || (details && !trimmedName)}>
            {busy ? t('Создаём…') : details ? t('Далее') : t('Создать')}
          </button>
          {intro && allowSearch && <>
            <div className="create-server-divider">{t('или')}</div>
            <button type="button" className="btn btn-secondary create-server-find" aria-expanded={finding}
              onClick={() => setFinding((open) => !open)}>{t('Найти')}</button>
          </>}
        </div>
        {intro && allowSearch && finding && <div className="create-server-search">
          <SearchField label={t('Поиск серверов по названию')} maxLength={48} value={serverQuery} onChange={setServerQuery} autoFocus />
          <ServerSearchResults query={serverQuery} onOpen={onClose} />
        </div>}
      </form>
    </Dialog>
  );
}

export function ServerInvites({ server }: { server: Server }) {
  return server.private === false ? <PublicInvites serverId={server.id} /> : <PersonalInvite serverId={server.id} />;
}

function PublicInvites({ serverId }: { serverId: string }) {
  const link = new URL(paths.server(serverId), location.origin).href;
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timeout);
  }, [copied]);

  return <section className="card kv server-invite-manager">
    <p className="hint">{t('Постоянная ссылка на публичный сервер')}</p>
    <div className="server-invite-actions">
      <span className="server-invite-address">{link}</span>
      <button type="button" className="btn btn-secondary invite-copy"
        aria-label={copied ? t('Скопировано') : t('Копировать ссылку')} data-copied={copied || undefined}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(link);
            setCopied(true);
            setError('');
          } catch {
            setError(t('Выделите ссылку и скопируйте её вручную'));
          }
        }}>
        <span className="invite-copy-face" aria-hidden="true"><Icon name="copy" size={18} />{t('Копировать ссылку')}</span>
        <span className="invite-copy-face invite-copy-done" aria-hidden="true"><Icon className="invite-action-check" name="check" size={18} />{t('Скопировано')}</span>
      </button>
    </div>
    <span className="field-hint">{t('Без срока действия')}</span>
    {error && <span className="field-hint error" role="alert">{error}</span>}
    <InviteFriendsButton serverId={serverId} />
  </section>;
}

function sendServerInvite(serverId: string, username: string) {
  return api(`/api/servers/${encodeURIComponent(serverId)}/invites`, { body: { username } });
}

function PersonalInvite({ serverId }: { serverId: string }) {
  return <section className="card kv server-invite-manager">
    <p className="hint">{t('Приглашение придёт в личные сообщения. Вступить по ссылке сможет только получатель в течение 7 дней.')}</p>
    <InviteByUsername serverId={serverId} />
    <div className="server-invite-divider">{t('ИЛИ')}</div>
    <InviteFriendsButton serverId={serverId} />
  </section>;
}

function InviteByUsername({ serverId }: { serverId: string }) {
  const { chats, friends } = useDirectChats();
  const suggestions = new Set([
    ...chats.filter((chat) => !chat.messagingBlocked).map(({ user }) => user.username),
    ...(friends ?? []).map(({ username }) => username),
  ]);
  const listId = useId();
  const [username, setUsername] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState('');
  const [error, setError] = useState('');
  const recipient = username.trim();

  return <form className="kv" autoComplete="off" onSubmit={async (e) => {
    e.preventDefault();
    if (sending || !recipient) return;
    setSending(true);
    setError('');
    setSent('');
    try {
      await sendServerInvite(serverId, recipient);
      setSent(t('Приглашение отправлено пользователю @{0}', { 0: recipient }));
      setUsername('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Не удалось отправить приглашение'));
    } finally {
      setSending(false);
    }
  }}>
    <label className="acc-input">
      <span className="field-label">{t('Юзернейм получателя')}</span>
      <span className="input-at">
        <span className="at" aria-hidden="true">@</span>
        <input className="input" type="text" name="invite-recipient" list={listId} value={username}
          placeholder="username" autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={sending}
          onChange={(e) => { setUsername(e.target.value.replace(/^\s*@+/, '')); setError(''); setSent(''); }} />
      </span>
      <datalist id={listId}>
        {Array.from(suggestions, (name) => <option key={name} value={name} />)}
      </datalist>
    </label>
    {error && <span className="field-hint error" role="alert">{error}</span>}
    {sent && <span className="field-hint" role="status">{sent}</span>}
    <div className="server-invite-actions">
      <button type="submit" className="btn btn-primary" disabled={sending || !recipient}>
        <Icon name="mail" size={18} />{t('Отправить приглашение')}
      </button>
    </div>
  </form>;
}

type FriendInviteState = { kind: 'sending' | 'sent' } | { kind: 'error'; message: string };

function InviteFriendsButton({ serverId }: { serverId: string }) {
  const { friends, friendsError, refreshFriends } = useDirectChats();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [statuses, setStatuses] = useState<Partial<Record<string, FriendInviteState>>>({});
  const send = async (username: string) => {
    setStatuses((current) => ({ ...current, [username]: { kind: 'sending' } }));
    try {
      await sendServerInvite(serverId, username);
      setStatuses((current) => ({ ...current, [username]: { kind: 'sent' } }));
    } catch (err) {
      const message = err instanceof Error ? err.message : t('Не удалось отправить приглашение');
      setStatuses((current) => ({ ...current, [username]: { kind: 'error', message } }));
    }
  };
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return <>
    <button ref={trigger} type="button" className="btn btn-secondary" aria-haspopup="dialog" aria-expanded={open}
      onClick={() => setOpen(true)}>
      <Icon name="user-plus" size={18} />{t('Пригласить друзей')}
    </button>
    {open && <Dialog title={t('Пригласить друзей')} onClose={close}>
      {friendsError && <div className="dialog-form">
        <span className="field-hint error" role="alert">{friendsError}</span>
        <button type="button" className="btn btn-secondary" onClick={refreshFriends}>{t('Повторить')}</button>
      </div>}
      {!friendsError && !friends && <p className="hint" role="status">{t('Загружаем список друзей…')}</p>}
      {!friendsError && friends?.length === 0 && <p className="hint">{t('Пока нет друзей')}</p>}
      {friends && friends.length > 0 && <div className="fwd-list invite-friend-list">
        {friends.map(({ username, displayName }) => {
          const status = statuses[username];
          const sent = status?.kind === 'sent';
          const sending = status?.kind === 'sending';
          return <div key={username}>
            <div className="fwd-item">
              <Avatar name={username} size={34} />
              <span className="fwd-text"><b><span>{displayName}</span></b><span>{handleOf(username)}</span></span>
              <button type="button" className="btn btn-secondary invite-friend-button"
                disabled={sending || sent} aria-busy={sending || undefined} data-sent={sent || undefined}
                aria-label={sent ? t('Приглашение отправлено') : undefined}
                onClick={() => void send(username)}>
                <span className="invite-friend-icon" aria-hidden="true">
                  <Icon name="mail" size={18} />
                  <Icon name="check" size={18} className="invite-action-check" />
                </span>
                {t('Пригласить')}
              </button>
              <span className="sr-only" role="status">
                {sent && t('Приглашение отправлено пользователю @{0}', { 0: username })}
              </span>
            </div>
            {status?.kind === 'error' && <p className="field-hint error invite-friend-error" role="alert">{status.message}</p>}
          </div>;
        })}
      </div>}
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={close} autoFocus>{t('Закрыть')}</button>
      </div>
    </Dialog>}
  </>;
}

export function AcceptServerInvite({ path, onClose, onJoined }: { path: string; onClose: () => void; onJoined: (server: Server) => void }) {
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
    <Dialog title={t('Вступить на сервер')} onClose={() => !busy && onClose()}>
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
