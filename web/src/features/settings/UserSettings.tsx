import { Icon } from '../../shared/icons';
import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { systemTheme, type AppState, type ThemePref } from '../../app/useAppState';
import { AccountEdit, AccountView } from './AccountSettings';
import { useDirectChats } from '../chat/DirectChats';
import { Avatar } from '../../shared/ui/Avatar';
import { Toggle } from './Toggle';
import { CameraSettings, SoundSettings, VoiceDevices } from './VoiceSettings';
import { VoiceShortcutSettings } from './VoiceShortcutSettings';
import { IS_MOBILE_DEVICE } from '../voice/useVoice';
import type { UserSection } from './nav';
import { lang, setLang, t, type Lang } from '../../shared/i18n';

// Each language is named in itself so it can be found from either one.
const LANGS: { id: Lang; label: string; hint: string }[] = [
  // each name in its own language, plus the name in the current interface language when it differs
  { id: 'ru', label: 'Русский', get hint() { return lang === 'ru' ? '' : 'Russian'; } },
  { id: 'en', label: 'English', get hint() { return lang === 'en' ? '' : 'Английский'; } },
];

const THEME_LABEL: Record<ThemePref, string> = { get system() { return t('Как в системе'); }, get dark() { return t('Тёмная'); }, get light() { return t('Светлая'); } };
const THEME_PREVIEW: Record<ThemePref, string> = {
  dark: 'linear-gradient(135deg, var(--dark-base), var(--dark-bubble) 60%, var(--brand-blue))',
  light: 'linear-gradient(135deg, var(--white), var(--light-base) 60%, var(--light-blue))',
  system: 'linear-gradient(135deg, var(--dark-base), var(--dark-bubble) 49.5%, var(--light-base) 50.5%, var(--light-blue))',
};

let activeThemeTransition: ViewTransition | null = null;

function switchTheme(app: AppState, pref: ThemePref, from: HTMLElement) {
  if (app.themePref === pref) return;
  const t = pref === 'system' ? systemTheme() : pref;
  // The visible theme does not change (e.g. "System" with a dark system and dark selected): no animation.
  if (app.theme === t) {
    app.setTheme(pref);
    return;
  }
  if (!document.startViewTransition || /firefox/i.test(navigator.userAgent)) {
    app.setTheme(pref);
    return;
  }
  const bounds = from.getBoundingClientRect();
  const x = bounds.left + bounds.width / 2;
  const y = bounds.top + bounds.height / 2;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const root = document.documentElement;
  let applied = false;
  const apply = () => {
    if (applied) return;
    applied = true;
    flushSync(() => app.setTheme(pref));
    root.dataset.theme = t;
  };
  activeThemeTransition?.skipTransition();
  root.setAttribute('data-vt', t);
  root.style.setProperty('--vt-x', `${x}px`);
  root.style.setProperty('--vt-y', `${y}px`);
  root.style.setProperty('--vt-end', `${Math.ceil(radius)}px`);
  const transition = document.startViewTransition(apply);
  activeThemeTransition = transition;
  const fallback = window.setTimeout(() => {
    if (activeThemeTransition === transition && !applied) {
      transition.skipTransition();
      apply();
    }
  }, 1200);
  const cleanup = () => {
    window.clearTimeout(fallback);
    if (activeThemeTransition !== transition) return;
    activeThemeTransition = null;
    delete root.dataset.vt;
    for (const key of ['--vt-x', '--vt-y', '--vt-end']) root.style.removeProperty(key);
  };
  void transition.ready.catch(() => undefined);
  void transition.finished.then(cleanup, cleanup);
}

export function Soon({ title, text }: { title: string; text?: string }) {
  return (
    <div className="card">
      <h3>{title}</h3>
      <p className="hint" style={{ margin: 0 }}>
        {text ?? t('Скоро будет')}
      </p>
    </div>
  );
}

function BlockedUsers({ notify }: { notify: AppState['notify'] }) {
  const { blockedUsers, blockedError, refreshFriends, setUserBlocked } = useDirectChats();
  const [unblocking, setUnblocking] = useState<string>();
  return <section className="card friend-card">
    <h2>{t('Список заблокированных')}</h2>
    {blockedError ? <div className="empty-state" role="alert">
      <span>{blockedError}</span>
      <button type="button" className="btn btn-secondary" onClick={refreshFriends}>{t('Повторить')}</button>
    </div> : !blockedUsers ? <p className="hint" role="status">{t('Загружаем список заблокированных…')}</p>
      : !blockedUsers.length ? <div className="blocked-users-empty" role="status">
        <span className="blocked-users-empty-icon"><Icon name="block" size={20} /></span>
        <span>{t('Нет заблокированных пользователей')}</span>
      </div> : <ul className="blocked-users-list" aria-label={t('Список заблокированных')}>
        {blockedUsers.map((user) => <li key={user.username} className="friend-row">
          <div className="direct-peer blocked-peer">
            <Avatar name={user.username} size={36} />
            <span className="direct-peer-info"><b>{user.displayName}</b><span className="direct-peer-preview">@{user.username}</span></span>
          </div>
          <button type="button" className="btn btn-secondary" disabled={unblocking !== undefined} onClick={async () => {
            setUnblocking(user.username);
            try {
              await setUserBlocked(user.username, false);
            } catch (error) {
              notify((error as Error).message, 'error');
            } finally { setUnblocking(undefined); }
          }}><Icon name="shield" size={20} />{t('Разблокировать')}</button>
        </li>)}
      </ul>}
  </section>;
}

function NotificationOption({ label, description, on = false, change, disabled }: {
  label: string;
  description: string;
  on?: boolean;
  change?: (on: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return <div className="row-between">
    <div>
      <h4 id={id}>{label}</h4>
      <p className="hint" id={`${id}-hint`}>{description}</p>
    </div>
    <Toggle on={on} onChange={change} disabled={disabled || !change} labelledBy={id} describedBy={`${id}-hint`} />
  </div>;
}

function NotificationSettings({ app }: { app: AppState }) {
  const id = useId();
  const [saving, setSaving] = useState(false);
  const doNotDisturb = app.status === 'dnd';
  const statusFlash = useRef({ on: doNotDisturb, count: 0 });
  if (statusFlash.current.on !== doNotDisturb) {
    statusFlash.current = { on: doNotDisturb, count: statusFlash.current.count + 1 };
  }
  const flash = statusFlash.current.count;
  const dotClass = 'acct-dot status-dnd' + (flash ? ' dot-pop' : '');
  const [hintStart, hintEnd] = t('Включает статус {status} и отключает звуки и плашки уведомлений.').split('{status}');
  const optionsClass = 'sub-settings' + (doNotDisturb ? ' off' : '');
  return <>
    <section className="card notification-settings">
      <div className="row-between">
        <div className="notification-dnd">
          <span key={flash} className={dotClass} aria-hidden="true" />
          <div>
            <h3 id={id}>{t('Отключить все уведомления')}</h3>
            <p className="hint" id={`${id}-hint`}>{hintStart}<span className="notification-dnd-status">
              <span key={flash} className={dotClass} aria-hidden="true" />{t('«Не беспокоить»')}
            </span>{hintEnd}</p>
          </div>
        </div>
        <Toggle on={doNotDisturb} disabled={saving} labelledBy={id} describedBy={`${id}-hint`} onChange={async (on) => {
          setSaving(true);
          try { await app.setDoNotDisturb(on); }
          finally { setSaving(false); }
        }} />
      </div>
      <div className={optionsClass} role="group" aria-label={t('Способы получения')}>
        <NotificationOption label={t('Плашки в приложении')} description={t('Показывать новые сообщения поверх открытого экрана.')}
          on={app.inAppAlerts} change={app.setInAppAlerts} disabled={doNotDisturb} />
        <NotificationOption label={t('На рабочем столе')} description={t('Системные уведомления, когда приложение свёрнуто. Скоро будет.')} />
        <NotificationOption label={t('По электронной почте')} description={t('Уведомления на почту вашего аккаунта. Скоро будет.')} />
      </div>
    </section>
    <section className="card notification-settings" aria-labelledby={`${id}-types`}>
      <h3 id={`${id}-types`}>{t('Типы уведомлений')}</h3>
      <p className="hint">{t('Скоро будет')}</p>
      <div className={optionsClass}>
        <NotificationOption label={t('Реакции на мои сообщения')} description={t('Когда кто-то ставит реакцию на ваше сообщение.')} />
        <NotificationOption label={t('Друзья начинают стрим на сервере')} description={t('Когда друг начинает демонстрацию экрана на сервере.')} />
        <NotificationOption label={t('Друзья собираются на сервере')} description={t('Когда друзья собираются в голосовом канале.')} />
      </div>
    </section>
  </>;
}

export function UserSettingsBody({
  app,
  section,
  onSection,
  desktop = false,
}: {
  app: AppState;
  section: UserSection;
  onSection?: (s: UserSection) => void;
  desktop?: boolean;
}) {
  const v = app.voice;
  const micNeedsCall = IS_MOBILE_DEVICE && v.state !== 'connected';
  switch (section) {
    case 'account':
    case 'profile':
      return <AccountView app={app} onEdit={() => onSection?.('account-edit')} />;
    case 'account-edit':
      return <AccountEdit app={app} onDone={() => onSection?.('account')} />;
    case 'voice':
      return (
        <>
        <VoiceDevices />
        <div className="card kv">
          <div className="row-between">
            <div>
              <h3>{t('Микрофон')}</h3>
              <p className="hint" style={{ margin: 0 }}>
                {micNeedsCall ? t('Микрофон можно включить после подключения') : v.state === 'connected' ? t('Вы в «Лобби»') : v.micOn ? t('Включится при входе в голосовой канал') : t('Останется выключенным при входе в канал')}
              </p>
            </div>
            <Toggle on={v.micOn} disabled={micNeedsCall} onChange={() => v.toggleMic()} />
          </div>
          <div className="row-between">
            <div>
              <h3>{t('Звук')}</h3>
              <p className="hint" style={{ margin: 0 }}>
                {t('Выключите, чтобы не слышать собеседников')}
              </p>
            </div>
            <Toggle on={!v.deafened} onChange={() => v.toggleDeafen()} />
          </div>
        </div>
        {desktop && <VoiceShortcutSettings />}
        <CameraSettings />
        <SoundSettings />
        </>
      );
    case 'language':
      return (
        <div className="card">
          <h3>{t('Язык интерфейса')}</h3>
          <p className="hint">{t('Сохраняется на этом устройстве')}</p>
          <div className="lang-list" role="radiogroup" aria-label={t('Язык')}>
            {LANGS.map((l) => (
              <button key={l.id} type="button" role="radio" aria-checked={lang === l.id} className={'lang-opt' + (lang === l.id ? ' on' : '')} onClick={() => setLang(l.id)}>
                <span>
                  <b>{l.label}</b>
                  {l.hint && <small>{l.hint}</small>}
                </span>
                {lang === l.id && <Icon name="check" size={20} />}
              </button>
            ))}
          </div>
        </div>
      );
    case 'appearance':
      return (
        <>
          <div className="card">
            <h3>{t('Тема')}</h3>
            <p className="hint">{t('Сохраняется на этом устройстве')}</p>
            <div className="theme-cards">
              {(['system', 'dark', 'light'] as const).map((t) => (
                <button key={t} className={'theme-card' + (app.themePref === t ? ' on' : '')} onClick={(e) => switchTheme(app, t, e.currentTarget)}>
                  <div className="preview" style={{ background: THEME_PREVIEW[t] }} />
                  {THEME_LABEL[t]}
                </button>
              ))}
            </div>
          </div>
          <div className="card">
            <div className="row-between">
              <div>
                <h3>{t('Прозрачность интерфейса')}</h3>
                <p className="hint" style={{ margin: 0 }}>
                  {t('Стеклянные панели, сквозь которые виден фон')}
                </p>
              </div>
              <Toggle on={app.glassUi} onChange={app.setGlassUi} />
            </div>
            <div className={'sub-settings' + (app.glassUi ? '' : ' off')}>
              <div className="row-between">
                <div>
                  <h4>{t('Прозрачный чат')}</h4>
                  <p className="hint" style={{ margin: 0 }}>
                    {t('Фон текстового чата становится стеклянным')}
                  </p>
                </div>
                <Toggle on={app.glassChat} onChange={app.setGlassChat} disabled={!app.glassUi} />
              </div>
              <div className="row-between">
                <div>
                  <h4>{t('Прозрачный войс')}</h4>
                  <p className="hint" style={{ margin: 0 }}>
                    {t('Фон голосового канала становится стеклянным')}
                  </p>
                </div>
                <Toggle on={app.glassVoice} onChange={app.setGlassVoice} disabled={!app.glassUi} />
              </div>
            </div>
          </div>
          <div className="card">
            <div className="row-between">
              <div>
                <h3>{t('Живой фон')}</h3>
                <p className="hint" style={{ margin: 0 }}>
                  {t('Кольцо и мягкие свечения за панелями')}
                </p>
              </div>
              <Toggle on={app.liveBg} onChange={app.setLiveBg} />
            </div>
            <div className={'sub-settings' + (app.liveBg ? '' : ' off')}>
              <div className="row-between">
                <div>
                  <h4>{t('Свечения по краям')}</h4>
                  <p className="hint" style={{ margin: 0 }}>
                    {t('Цветные пятна света в углах экрана')}
                  </p>
                </div>
                <Toggle on={app.bgGlows} onChange={app.setBgGlows} disabled={!app.liveBg} />
              </div>
            </div>
          </div>
          <div className="card">
            <div className="row-between">
              <div>
                <h3>{t('Узор в чате')}</h3>
                <p className="hint" style={{ margin: 0 }}>
                  {t('Фоновый рисунок за сообщениями')}
                </p>
              </div>
              <Toggle on={app.chatPattern} onChange={app.setChatPattern} />
            </div>
          </div>
        </>
      );
    case 'privacy':
      return <Soon title={t('Конфиденциальность')} />;
    case 'notifications':
      return <NotificationSettings app={app} />;
    case 'blocked':
      return <BlockedUsers notify={app.notify} />;
  }
}
