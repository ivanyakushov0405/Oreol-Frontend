import { DirectChatList, DirectChatsProvider, DirectConversation, directSelectionKey, useDirectChats } from '../features/chat/DirectChats';
import { AppSkeleton } from '../shared/ui/Skeleton';
import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { Login } from '../features/auth/Login';
import { SettingsScreen } from '../features/settings/SettingsScreen';
import { UserSettingsBody } from '../features/settings/UserSettings';
import { USER_NAV, isUserSection, userNavOf, userSectionTitle, type UserSection } from '../features/settings/nav';
import { UserMenuHost } from '../features/members/userMenu';
import { ServerNamesContext } from '../features/members/Nick';
import { ServerNicknameDialog } from '../features/members/ServerNickname';
import { MessageAlerts } from '../features/notifications/notifications';
import { ProfileHost } from '../features/profile/profile';
import { useVoiceShortcuts } from '../features/voice/voiceShortcuts';
import { VoiceStatus } from '../features/voice/VoiceStatus';
import { AcceptServerInvite, CreateServerDialog } from '../features/servers/ServerInvites';
import { OPEN_SERVER_INVITE } from '../features/servers/inviteLink';
import { Desktop } from '../layout/desktop/Desktop';
import { initialMobileServerChannelsOpen, Mobile } from '../layout/mobile/Mobile';
import { api, clearUsers, hasSession, putUsers, SESSION_EXPIRED, setSession, type Me } from '../shared/api';
import { localizeServer, SERVER_DELETED, SERVER_LEFT, SERVER_REMOVED, SERVER_UPDATED, type Server } from '../shared/model';
import { ConnBanner, useToast, type ToastKind } from '../shared/ui/Toast';
import { Icon } from '../shared/icons';
import { installSlidePick } from '../shared/slidePick';
import { Backdrop } from './Backdrop';
import { authServerDestination, parseRoute, paths, useUrlSync } from './router';
import { animateSurfaces, LS_NAME, LS_SERVER, LS_THEME, lsGet, lsSet, useAppState, useIsMobile, useSystemTheme, type InitialMembers, type Theme, type ThemePref } from './useAppState';
import { lang, onLang, t } from '../shared/i18n';

function WithoutServers({ app, children }: { app: ReturnType<typeof useAppState>; children: React.ReactNode }) {
  const [section, setSection] = useState<UserSection | null>(null);
  useUrlSync(section ? paths.settings(section) : paths.chats(), (path) => {
    const route = parseRoute(path);
    setSection(route.name === 'settings' ? (isUserSection(route.section) ? route.section : 'account') : null);
  }, false, true);
  if (!section) return <>{children}</>;
  return <SettingsScreen title={userSectionTitle(section)} overline={t('Настройки пользователя')}
    nav={USER_NAV}
    section={section} active={userNavOf(section)} onSection={setSection} onClose={() => setSection(null)}>
    <UserSettingsBody app={app} section={section} desktop onSection={setSection} />
  </SettingsScreen>;
}

function StandaloneVoiceStatus({ app }: { app: ReturnType<typeof useAppState> }) {
  const { call, open } = useDirectChats();
  if (!call || call.id !== app.voice.server) return null;
  return <VoiceStatus app={app} peer={call.peer}
    onOpen={() => void open(call.peer).catch((err: Error) => app.notify(err.message, 'error'))} />;
}

function Shell(props: {
  me: Me;
  servers: Server[];
  initialMembers?: InitialMembers;
  setMe: (u: Me) => void;
  logout: () => void;
  theme: Theme;
  themePref: ThemePref;
  setTheme: (t: ThemePref) => void;
  onCreateServer: () => void;
  notify: (text: string, kind?: ToastKind) => void;
}) {
  const app = useAppState(props.me, props.servers, props.setMe, props.logout, props.theme, props.themePref, props.setTheme, props.notify, props.initialMembers);
  const mobile = useIsMobile();
  useVoiceShortcuts(app.voice, !mobile);
  // A language switch re-renders everything below in place, so every label is read again.
  const [, setShownLang] = useState(lang);
  useEffect(() => onLang(() => flushSync(() => setShownLang(lang))), []);
  return (
    <DirectChatsProvider app={app} mobile={mobile}>
      <ServerNamesContext.Provider value={app.serverNames}>
        {mobile ? <Mobile app={app} onCreateServer={props.onCreateServer} /> : !props.servers.length ? <WithoutServers app={app}><main className="main glass direct-standalone">
          <div className="direct-standalone-actions">
            <button className="btn btn-primary" onClick={props.onCreateServer}>{t('Создать сервер')}</button>
            <button className="btn btn-secondary" onClick={props.logout}>{t('Выйти')}</button>
          </div>
          <DirectChatList app={app} />
          <StandaloneVoiceStatus app={app} />
          <div className="direct-standalone-room"><DirectConversation app={app} /></div>
        </main></WithoutServers> : <Desktop app={app} onCreateServer={props.onCreateServer} />}
        <UserMenuHost app={app} />
      </ServerNamesContext.Provider>
      <ProfileHost app={app} />
      <ServerNicknameDialog app={app} />
      <MessageAlerts app={app} />
      {app.connBanner && <ConnBanner text={app.connBanner} tone={app.connBanner.startsWith(t('Нет')) ? 'error' : 'warn'} />}
    </DirectChatsProvider>
  );
}

function ErrorScreen({ text, retry, onLogout }: { text: string; retry: () => void; onLogout?: () => void }) {
  return (
    <main className="error-screen">
      <div className="card error-screen-notice">
        <div className="error-screen-message" role="alert">
          <span className="server-invite-expired-icon" aria-hidden="true"><Icon name="broken-torus" size={30} /></span>
          <div className="error-screen-copy">
            <strong>{t('Не удалось загрузить Ореол')}</strong>
            <p>{text}</p>
          </div>
        </div>
        <div className="error-screen-actions">
          <button type="button" className="btn btn-primary" onClick={retry}>
            {t('Повторить')}
          </button>
          {onLogout && (
            <button type="button" className="btn btn-secondary" onClick={onLogout}>
              {t('Выйти')}
            </button>
          )}
        </div>
      </div>
    </main>
  );
}

/** One backdrop for the whole app: remounting it per screen restarted the glows and made them flicker. */
export default function App() {
  const mobile = useIsMobile();
  return (
    <>
      <Backdrop mobile={mobile} />
      <AppScreens />
    </>
  );
}

function AppScreens() {
  const mobile = useIsMobile();
  const { toast, show } = useToast();
  const [linkedServer, setLinkedServer] = useState(() => authServerDestination()?.id);
  const [creating, setCreating] = useState(false);
  const [openedInvite, setOpenedInvite] = useState<string>();
  useEffect(() => {
    const open = (e: Event) => setOpenedInvite((e as CustomEvent<string>).detail);
    window.addEventListener(OPEN_SERVER_INVITE, open);
    return () => window.removeEventListener(OPEN_SERVER_INVITE, open);
  }, []);
  const [me, setMe] = useState<Me | null>(null);
  // Hold the login screen while the stored session is being checked, so it does not flash.
  const [checking, setChecking] = useState(() => hasSession());
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootTry, setBootTry] = useState(0);
  useEffect(installSlidePick, []);
  // A file dropped outside a chat must not make the browser open it in place of the app.
  useEffect(() => {
    const stop = (e: DragEvent) => e.dataTransfer?.types.includes('Files') && e.preventDefault();
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);
  useEffect(() => {
    lsSet(LS_NAME, null);
    if (!hasSession()) return;
    api<{ user: Me }>('/api/auth/me')
      .then((r) => {
        const route = parseRoute(location.pathname);
        if (route.name === 'login' || route.name === 'register') {
          const target = authServerDestination();
          setLinkedServer(target?.id);
          history.replaceState(null, '', target?.path ?? paths.chats());
        }
        setSession(true);
        setMe(r.user);
      })
      .catch((e) => {
        if (e?.status === 401) setSession(false);
        else setBootError(e?.message || t('Не удалось связаться с сервером'));
      })
      .finally(() => setChecking(false));
  }, [bootTry]);
  // The server rejected the session (signed out elsewhere, account deleted): back to the login screen.
  useEffect(() => {
    const expired = () => {
      show(null);
      setSession(false);
      clearUsers();
      setMe(null);
    };
    window.addEventListener(SESSION_EXPIRED, expired);
    return () => window.removeEventListener(SESSION_EXPIRED, expired);
  }, [show]);
  const [servers, setServers] = useState<Server[] | null>(null);
  const [shellVersion, setShellVersion] = useState(0);
  const [serversError, setServersError] = useState<string | null>(null);
  const [initialMembers, setInitialMembers] = useState<InitialMembers>();
  const [serversTry, setServersTry] = useState(0);
  const showingSkeleton = checking || (me !== null && servers === null && !serversError);
  useLayoutEffect(() => {
    if (!showingSkeleton) document.documentElement.classList.remove('boot');
  }, [showingSkeleton]);
  const meId = me?.id;
  useEffect(() => {
    setServers(null);
    setServersError(null);
    setInitialMembers(undefined);
    if (!meId) return;
    let active = true;
    const route = parseRoute(location.pathname);
    const preferred = route.name === 'server' ? route.sid : lsGet(LS_SERVER) ?? '';
    api<{ servers: Server[]; initialMembers?: InitialMembers }>(`/api/servers?members_for=${encodeURIComponent(preferred)}`)
      .then((r) => {
        if (!active) return;
        if (r.initialMembers) putUsers(r.initialMembers.members);
        setLinkedServer((id) => r.servers.some((server) => server.id === id) ? undefined : id);
        setInitialMembers(r.initialMembers);
        setServers(r.servers.map(localizeServer));
      })
      .catch((e) => { if (active) setServersError(e?.message || t('Не удалось загрузить серверы')); });
    return () => { active = false; };
  }, [meId, serversTry]);
  useEffect(() => {
    const updated = (e: Event) => {
      const srv = localizeServer((e as CustomEvent<Server>).detail);
      setServers((list) => list && list.map((s) => (s.id === srv.id ? srv : s)));
    };
    window.addEventListener(SERVER_UPDATED, updated);
    const removeServer = (id: string) => {
      setLinkedServer((linked) => linked === id ? undefined : linked);
      setOpenedInvite((path) => path === `/api/servers/${id}/join` ? undefined : path);
      const route = parseRoute(location.pathname);
      if (route.name === 'server' && route.sid === id) {
        history.replaceState(null, '', '/');
        setShellVersion((version) => version + 1);
      }
      setServers((list) => list && list.filter((s) => s.id !== id));
    };
    const deleted = (event: Event) => removeServer((event as CustomEvent<string>).detail);
    window.addEventListener(SERVER_DELETED, deleted);
    window.addEventListener(SERVER_LEFT, deleted);
    const removed = (event: Event) => {
      const { serverId, banned } = (event as CustomEvent<{ serverId: string; banned: boolean }>).detail;
      removeServer(serverId);
      show(banned ? t('Вы заблокированы на этом сервере') : t('Вас исключили с сервера'), 'error');
    };
    window.addEventListener(SERVER_REMOVED, removed);
    return () => {
      window.removeEventListener(SERVER_UPDATED, updated);
      window.removeEventListener(SERVER_DELETED, deleted);
      window.removeEventListener(SERVER_LEFT, deleted);
      window.removeEventListener(SERVER_REMOVED, removed);
    };
  }, [show]);
  const sysTheme = useSystemTheme();
  const [themePref, setThemePref] = useState<ThemePref>(() => {
    const v = lsGet(LS_THEME);
    return v === 'light' || v === 'dark' ? v : 'system';
  });
  // While the session is being checked, use the user's theme already, otherwise the system theme flashes on reload.
  const theme: Theme = (me || checking) && themePref !== 'system' ? themePref : sysTheme;

  useEffect(() => {
    const d = document.documentElement.dataset;
    if (d.theme && d.theme !== theme) animateSurfaces();
    d.theme = theme;
  }, [theme]);

  // The login screen always has glass and the live backdrop; after login useAppState applies the user's settings.
  useEffect(() => {
    if (me || checking) return;
    const d = document.documentElement.dataset;
    d.glass = 'on';
    d.backdrop = 'on';
    d.glows = 'off';
  }, [me, checking]);

  const setTheme = useCallback((t: ThemePref) => {
    setThemePref(t);
    lsSet(LS_THEME, t === 'system' ? null : t);
  }, []);

  const login = (user: Me) => {
    const target = authServerDestination();
    if (!target) {
      lsSet(directSelectionKey(user.id), 'friends');
    }
    setLinkedServer(target?.id);
    history.replaceState(null, '', target?.path ?? paths.chats());
    setSession(true);
    setMe(user);
  };
  const logout = () => {
    void api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    show(null);
    setSession(false);
    clearUsers();
    setMe(null);
  };

  if (checking) return <AppSkeleton mobile={mobile} serverChannels={mobile && initialMobileServerChannelsOpen()} />;
  if (bootError && !me) {
    return (
      <ErrorScreen
        text={bootError}
        retry={() => {
          setBootError(null);
          setChecking(true);
          setBootTry((n) => n + 1);
        }}
      />
    );
  }
  if (!me) return <Login onLogin={login} returnTo={authServerDestination()?.path} />;
  if (serversError) return <ErrorScreen text={serversError} retry={() => setServersTry((n) => n + 1)} onLogout={logout} />;
  if (!servers) return <AppSkeleton mobile={mobile} serverChannels={mobile && initialMobileServerChannelsOpen()} />;
  const direct = linkedServer && !servers.some((s) => s.id === linkedServer);
  const joinPath = openedInvite ?? (direct ? `/api/servers/${linkedServer}/join` : null);
  const openServer = (server: Server) => {
    const path = paths.server(server.id);
    const shellMounted = servers.length > 0;
    if (shellMounted) history.pushState({ prev: location.pathname }, '', path);
    else history.replaceState(null, '', path);
    flushSync(() => {
      setServers((list) => {
        const next = localizeServer(server);
        return list?.some((s) => s.id === server.id)
          ? list.map((s) => s.id === server.id ? next : s)
          : [...(list ?? []), next];
      });
      setOpenedInvite(undefined);
      setLinkedServer(undefined);
      setCreating(false);
    });
    if (shellMounted || mobile) window.dispatchEvent(new PopStateEvent('popstate'));
  };
  return (
    <>
      <Shell key={`${me.id}-${shellVersion}`} me={me} servers={servers} initialMembers={shellVersion === 0 ? initialMembers : undefined} setMe={setMe} logout={logout} theme={theme} themePref={themePref} setTheme={setTheme} notify={show} onCreateServer={() => setCreating(true)} />
      {toast}
      {creating && <CreateServerDialog onCreated={openServer} onClose={() => setCreating(false)} allowSearch={!mobile} />}
      {joinPath && <AcceptServerInvite key={joinPath} path={joinPath} onJoined={openServer} onClose={() => {
        if (!servers.length && !openedInvite) history.replaceState(null, '', mobile ? paths.servers() : '/');
        setOpenedInvite(undefined);
        setLinkedServer(undefined);
      }} />}
    </>
  );
}
