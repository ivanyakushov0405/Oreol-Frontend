import { ServerAvatarPhoto } from '../servers/ServerImages';
import { useDirectChats } from '../chat/DirectChats';
import { directCallActivity } from '../voice/useDirectCall';
import { presenceLine } from '../account/status';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { paths } from '../../app/router';
import type { AppState } from '../../app/useAppState';
import { api, useUser, type Member } from '../../shared/api';
import { Icon, type IconName } from '../../shared/icons';
import { nameColor, serverBackground, SERVER_NICKNAME_CHANGED, type Server, type ServerNicknameChange } from '../../shared/model';
import { Avatar, Banner } from '../../shared/ui/Avatar';
import { MENTION_EVENT } from '../chat/mentions';
import { ZoomAvatar } from '../chat/Photos';
import type { SheetNickname } from '../members/MemberCard';
import { MemberRoles } from '../members/MemberRoles';
import { CopyUsername, openUserMenu } from '../members/userMenu';

import { dateFormat, t } from '../../shared/i18n';

// The collapsed row shows a few icons and a +N counter for the rest.
const SHARED_ICONS = 3;

let state: string | null = null;
const subs = new Set<() => void>();
const set = (v: string | null) => {
  state = v;
  subs.forEach((f) => f());
};
let opener: ((name: string) => void) | null = null;
export const setProfileOpener = (f: ((name: string) => void) | null) => {
  opener = f;
};
let fromChat = false;
let fromDirect = false;
export const profileFromChat = () => fromChat;
export const openProfile = (name: string, opts?: { inChat?: boolean; direct?: boolean }) => {
  fromChat = !!opts?.inChat;
  fromDirect = !!opts?.direct;
  if (opener) opener(name);
  else set(name);
};
export const EDIT_PROFILE_EVENT = 'oreol:edit-profile';

const dateFmt = dateFormat({ day: 'numeric', month: 'long', year: 'numeric' });
const fmt = (iso: string | null | undefined) => (iso ? dateFmt.format(new Date(iso)).replace(t(' г.'), '') : null);

export function ProfileHost({ app }: { app: AppState }) {
  const name = useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => state,
  );
  if (!name) return null;
  return <ProfileModal key={name} app={app} name={name} onClose={() => set(null)} />;
}

const membersCache = new Map<string, { at: number; list: Promise<Member[]> }>();
window.addEventListener(SERVER_NICKNAME_CHANGED, (event) => {
  membersCache.delete((event as CustomEvent<ServerNicknameChange>).detail.serverId);
});
function serverMembers(id: string) {
  const hit = membersCache.get(id);
  if (hit && Date.now() - hit.at < 30_000) return hit.list;
  const list = api<{ members: Member[] }>(`/api/servers/${encodeURIComponent(id)}/members`).then((r) => r.members);
  list.catch(() => membersCache.delete(id));
  membersCache.set(id, { at: Date.now(), list });
  return list;
}
type Shared = { server: Server; nickname: string };
function useSharedServers(servers: Server[], name: string) {
  const [list, setList] = useState<Shared[] | null>(null);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const changed = (event: Event) => {
      if ((event as CustomEvent<ServerNicknameChange>).detail.username === name) refresh((n) => n + 1);
    };
    window.addEventListener(SERVER_NICKNAME_CHANGED, changed);
    return () => window.removeEventListener(SERVER_NICKNAME_CHANGED, changed);
  }, [name]);
  useEffect(() => {
    let off = false;
    Promise.all(
      servers.map((server) =>
        serverMembers(server.id)
          .then((ms) => {
            const m = ms.find((x) => x.username === name);
            return m ? { server, nickname: m.serverNickname ?? '' } : null;
          })
          .catch(() => null),
      ),
    ).then((r) => !off && setList(r.filter((x): x is Shared => x !== null)));
    return () => {
      off = true;
    };
  }, [servers, name, revision]);
  return list;
}

function goServer(server: Server) {
  const mobile = !!document.querySelector('.m-app');
  const ch = server.channels.find((c) => c.kind === 'text') ?? server.channels[0];
  const to = !mobile && ch ? paths.channel(server.id, ch.id) : paths.server(server.id);
  if (location.pathname !== to) history.pushState({ prev: location.pathname }, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function ProfileDetails({ app, name, onClose, sheetSince, serverOwner, sheetNickname, chatActions, notificationAction, direct = fromDirect, callDisabled = false, hideActions }: {
  app: AppState; name: string; onClose?: () => void; direct?: boolean; chatActions?: React.ReactNode; notificationAction?: React.ReactNode; sheetSince?: string; serverOwner?: boolean; sheetNickname?: SheetNickname; callDisabled?: boolean; hideActions?: boolean;
}) {
  const profile = useUser(name);
  const me = name === app.name;
  const display = profile?.displayName || name;
  const { mobile, open: openDirect, startCall, call, callRooms } = useDirectChats();
  const callActivity = direct ? directCallActivity(Object.values(callRooms).find((item) => item.peer === name)) : null;
  const globalStatus = app.statusOf(name);
  const voiceAt = app.voiceWhere(name);
  const status = (callActivity || !direct && voiceAt) && globalStatus === 'offline' ? 'online' : globalStatus;
  const activity = callActivity ?? (voiceAt ? t('В голосовом · {0}', { 0: voiceAt.name }) : presenceLine(status, app.lastSeenOf(name) ?? profile?.lastSeen));
  const created = fmt(profile?.createdAt);
  const shared = useSharedServers(app.servers, name);
  const [sharedOpen, setSharedOpen] = useState(false);
  const sheet = sheetSince !== undefined;
  const bodyRef = useRef<HTMLDivElement>(null);
  const compactInfo = useRef<HTMLDivElement>(null);
  const fullInfo = useRef<HTMLDivElement>(null);
  const sharedInfo = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!sheet || !bodyRef.current || !compactInfo.current || !fullInfo.current || !sharedInfo.current) return;
    const body = bodyRef.current;
    const panels = [compactInfo.current, fullInfo.current, sharedInfo.current];
    const measure = () => panels.forEach((panel, index) => {
      body.style.setProperty(['--compact-info-h', '--full-info-h', '--shared-info-h'][index], `${panel.offsetHeight}px`);
    });
    measure();
    const observer = new ResizeObserver(measure);
    panels.forEach((panel) => observer.observe(panel));
    return () => observer.disconnect();
  }, [sheet]);
  const open = (server: Server) => {
    onClose?.();
    goServer(server);
  };
  const actionContent = (icon: IconName, label: string, size = 24) => {
    const content = <><Icon name={icon} size={size} /><span className="profile-action-label">{label}</span></>;
    return sheet ? <span className="pm-sheet-action-content">{content}</span> : content;
  };
  return (
    <div className={'pm-body' + (direct ? ' pm-direct' : '') + (sheet ? ' pm-sheet-body' : '')} ref={bodyRef}>
      <ZoomAvatar className="pm-avatar" url={profile?.avatar}>
        <Avatar name={name} size={96} />
      </ZoomAvatar>
      {sheet ? (
        <div className="pm-identity pm-sheet-identity">
          <div className="pm-sheet-swap" style={{ color: nameColor(name) }}>
            {sheetNickname ? <>
              <div className={'pm-sheet-nickname' + (sheetNickname.expandedName ? ' pm-sheet-title-compact' : '')}
                style={{ color: sheetNickname.color }}>
                {sheetNickname.editor}
              </div>
              {sheetNickname.expandedName && <h2 className="pm-sheet-title-expanded">{sheetNickname.expandedName}</h2>}
            </> : <h2>{display}</h2>}
          </div>
          <div className="pm-sheet-swap">
            <span className="mc-handle mc-handle-row pm-sheet-compact">
              <span className="mc-handle-name">{display}</span>
              <span aria-hidden="true">·</span>
              <CopyUsername name={name} notify={app.notify} />
            </span>
            <span className="mc-activity pm-sheet-presence">
              <i className={`pm-sheet-dot status-${status}`} aria-hidden="true" />
              <span className="pm-sheet-expanded">{activity}</span>
            </span>
          </div>
        </div>
      ) : <div className="pm-identity">
        <h2 style={{ color: nameColor(name) }}>{display}</h2>
        <span className="mc-activity">
          <i className={`status-${status}`} />
          {activity}
        </span>
      </div>}
      {!hideActions && <div className={'pm-actions' + (sheet ? ' pm-sheet-actions' : '')}>
        {me ? (
          <button
            type="button"
            className="mc-btn primary"
            onClick={() => {
              onClose?.();
              window.dispatchEvent(new Event(EDIT_PROFILE_EVENT));
            }}
          >
            {actionContent('pencil', t('Редактировать'))}
          </button>
        ) : (
          <>
            {!direct && <button type="button" className="mc-btn primary" onClick={() => { if (!mobile) onClose?.(); void openDirect(name).catch((err: Error) => app.notify(err.message, 'error')); }}>
              {actionContent('chats', t('Написать'))}
            </button>}
            {call?.peer !== name && <button type="button" className={direct ? 'mc-btn primary' : 'mc-btn'} disabled={callDisabled}
              onClick={callDisabled ? undefined : () => { if (!mobile) onClose?.(); void startCall(name); }}>
              {actionContent('phone', t('Позвонить'))}
            </button>}
            {notificationAction}
            {chatActions ?? <button
              type="button"
              className="mc-btn"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                openUserMenu(name, r.left, r.bottom + 6, true, profileFromChat(), direct);
              }}
            >
              {actionContent('more', t('Ещё'))}
            </button>}
          </>
        )}
      </div>}

      <div className={'mc-info' + (sheet ? ' pm-sheet-info' : '')}>
        <div className={sheet ? 'pm-sheet-info-window' : undefined}>
        {sheet && (
          <div className="pm-sheet-info-content pm-sheet-compact" ref={compactInfo}>
            <section>
              <div className="mc-over">{t('Роли')}</div>
              <MemberRoles name={name} roles={app.server.roles} owner={serverOwner} />
            </section>
            {sheetSince && <section>
              <div className="mc-over">{t('На сервере с')}</div>
              <div className="mc-value muted">{fmt(sheetSince)}</div>
            </section>}
          </div>
        )}
        <div className={sheet ? 'pm-sheet-info-content pm-sheet-expanded' : undefined} ref={fullInfo}>
        <section>
          <div className="mc-over">{t('Имя пользователя')}</div>
          <div className="mc-value"><CopyUsername name={name} notify={app.notify} /></div>
        </section>
        {profile?.bio && (
          <section>
            <div className="mc-over">{t('О себе')}</div>
            <p className="mc-bio">{profile.bio}</p>
          </section>
        )}
        {created && (
          <section>
            <div className="mc-over">{t('В Ореоле с')}</div>
            <div className="mc-value muted">{created}</div>
          </section>
        )}
        </div>
        </div>
      </div>

      <div className={sheet ? 'pm-sheet-shared' : undefined}>
      <div className={'mc-info pm-shared-card' + (sheet ? ' pm-sheet-expanded' : '')} ref={sharedInfo}>
        <section className={'pm-shared-wrap' + (sharedOpen ? ' open' : '')}>
          <button
            type="button"
            className="pm-shared"
            aria-expanded={sharedOpen}
            disabled={!shared?.length}
            onClick={() => setSharedOpen((x) => !x)}
          >
            <span className="mc-over">
              {me ? t('Серверы: ') : t('Общие серверы: ')}
              {shared ? shared.length : '…'}
            </span>
            <span className="pm-shared-icons">
              {shared?.slice(0, SHARED_ICONS).map(({ server }, i, list) => (
                <span
                  key={server.id}
                  className="mc-server-ico sm"
                  style={{ background: serverBackground(server), '--i': list.length - 1 - i + (shared.length > SHARED_ICONS ? 1 : 0) } as React.CSSProperties}
                >
                  {!server.avatar && server.short}
                  <ServerAvatarPhoto server={server} />
                </span>
              ))}
              {shared && shared.length > SHARED_ICONS && (
                <span className="mc-server-ico sm pm-shared-more" style={{ '--i': 0 } as React.CSSProperties}>
                  +{shared.length - SHARED_ICONS}
                </span>
              )}
              {!!shared?.length && <Icon name="chevron-down" size={16} />}
            </span>
          </button>
          <div className="pm-shared-list">
            <div>
              {shared?.map(({ server, nickname }) => (
                <div key={server.id} className="pm-server">
                  <button
                    type="button"
                    className="mc-server-ico pm-server-go"
                    style={{ background: serverBackground(server) }}
                    aria-hidden="true"
                    tabIndex={-1}
                    onClick={() => open(server)}
                  >
                    {!server.avatar && server.short}
                    <ServerAvatarPhoto server={server} />
                  </button>
                  <div className="pm-server-body">
                    <button type="button" className="pm-server-name" tabIndex={sharedOpen ? 0 : -1} onClick={() => open(server)}>
                      {server.name}
                    </button>
                    <span className="pm-server-nick">{nickname || display}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
      </div>
    </div>
  );
}

function ProfileModal({ app, name, onClose }: { app: AppState; name: string; onClose: () => void }) {
  const profile = useUser(name);
  const me = name === app.name;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    window.addEventListener(MENTION_EVENT, onClose);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(MENTION_EVENT, onClose);
    };
  }, [onClose]);

  return createPortal(
    <div className="dialog-backdrop profile-backdrop" onClick={onClose}>
      <div className="profile-modal" role="dialog" aria-label={t('Профиль {0}', { 0: profile?.displayName || name })} onClick={(e) => e.stopPropagation()}>
        {me && <button type="button" className="pm-close pm-edit" aria-label={t('Редактировать профиль')} title={t('Редактировать профиль')}
          onClick={() => {
            onClose();
            window.dispatchEvent(new Event(EDIT_PROFILE_EVENT));
          }}>
          <Icon name="pencil" size={18} />
        </button>}
        <button type="button" className="pm-close" aria-label={t('Закрыть')} onClick={onClose}>
          <Icon name="close" size={18} />
        </button>
        <Banner name={name} />
        <ProfileDetails app={app} name={name} onClose={onClose} hideActions={me} />
      </div>
    </div>,
    document.body,
  );
}
