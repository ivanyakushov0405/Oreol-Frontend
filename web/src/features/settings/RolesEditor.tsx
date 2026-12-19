import { Fragment, useState } from 'react';
import type { AppState } from '../../app/useAppState';
import { Icon } from '../../shared/icons';
import { Toggle } from './Toggle';
import { t } from '../../shared/i18n';

const ROLE_SWATCHES = ['#00e5ff', '#ff5c7a', '#7a5cff', '#3ddc97', '#ffb840', '#548fff', '#fa78d9', '#5c7590'];
const PERMISSIONS = [
  { id: 'channels', get title() { return t('Управлять каналами'); }, get text() { return t('Создавать, менять и удалять каналы'); } },
  { id: 'messages', get title() { return t('Удалять сообщения'); }, get text() { return t('Чужие сообщения в любом канале'); } },
  { id: 'kick', get title() { return t('Выгонять участников'); }, get text() { return t('Можно вернуться по приглашению'); } },
  { id: 'ban', get title() { return t('Банить участников'); }, get text() { return t('Блокировка без возможности войти'); } },
  { id: 'everyone', get title() { return t('Упоминать @everyone'); }, get text() { return t('Уведомление всем участникам'); } },
] as const;
type PermId = (typeof PERMISSIONS)[number]['id'];
interface RoleState {
  id: string;
  name: string;
  color: string;
  perms: Record<PermId, boolean>;
}
const allPerms = (on: boolean): Record<PermId, boolean> => ({ channels: on, messages: on, kick: on, ban: on, everyone: on });
const OWNER_ROLE: RoleState = { id: 'owner', get name() { return t('Владелец'); }, color: '#ffb840', perms: allPerms(true) };
const INITIAL_ROLES: RoleState[] = [
  { id: 'admin', get name() { return t('Админ'); }, color: '#ff5c7a', perms: allPerms(true) },
  { id: 'mod', get name() { return t('Модератор'); }, color: '#00e5ff', perms: { channels: true, messages: true, kick: true, ban: false, everyone: false } },
  { id: 'raid', get name() { return t('Рейд-лид'); }, color: '#7a5cff', perms: { channels: false, messages: false, kick: false, ban: false, everyone: true } },
  { id: 'healer', get name() { return t('Хилер'); }, color: '#3ddc97', perms: allPerms(false) },
  { id: 'everyone', name: '@everyone', color: '#5c7590', perms: allPerms(false) },
];

function RoleRow({ role, count, on, onClick }: { role: RoleState; count: string; on: boolean; onClick: () => void }) {
  return (
    <button type="button" className={'role-row' + (on ? ' on' : '')} onClick={onClick}>
      <span className="role-color">
        <i style={{ background: role.color }} />
      </span>
      <span className="role-name" style={{ color: role.color }}>
        {role.name || t('Без названия')}
      </span>
      <span className="role-count">{count}</span>
      <Icon name="chevron-right" size={18} />
    </button>
  );
}

export function RolesEditor({ app }: { app: AppState }) {
  const [roles, setRoles] = useState(INITIAL_ROLES);
  const [selected, setSelected] = useState('mod');
  const owner = app.server.ownerId != null ? OWNER_ROLE : null;
  const role = (selected === 'owner' && owner) || roles.find((r) => r.id === selected) || roles[0];
  const update = (patch: Partial<RoleState>) => setRoles((rs) => rs.map((r) => (r.id === selected ? { ...r, ...patch } : r)));
  const custom = [...(owner ? [owner] : []), ...roles.filter((r) => r.id !== 'everyone')];
  const everyone = roles.find((r) => r.id === 'everyone')!;
  const locked = role.id === 'everyone' || role.id === 'owner';
  const countOf = (r: RoleState) => (r.id === 'everyone' ? t('все {0}', { 0: app.members.length }) : t('{0} уч.', { 0: r.id === 'owner' || r.id === 'admin' ? 1 : 0 }));

  return (
    <div className="roles-layout">
      <section className="roles-panel">
        <div className="roles-head">
          <h3>{t('Роли: ')}{custom.length}</h3>
          <p>{t('Чем выше в списке, тем главнее. Перетаскивайте, чтобы изменить порядок.')}</p>
        </div>
        <div className="roles-list">
          {custom.map((r, i) => (
            <Fragment key={r.id}>
              {i > 0 && <div className="roles-divider" />}
              <RoleRow role={r} count={countOf(r)} on={r.id === selected} onClick={() => setSelected(r.id)} />
            </Fragment>
          ))}
        </div>
        <button type="button" className="btn-chip" onClick={() => app.notify(t('Создание ролей скоро будет'))}>
          <Icon name="plus" size={16} />
          {t('Создать роль')}
        </button>
        <div className="overline roles-overline">{t('По умолчанию')}</div>
        <div className="roles-list">
          <RoleRow role={everyone} count={countOf(everyone)} on={role.id === 'everyone'} onClick={() => setSelected('everyone')} />
        </div>
      </section>

      <div className="roles-editor">
        <section className="roles-panel">
          <h3>{t('Роль')}</h3>
          <label className="auth-field">
            <span className="field-label">{t('Название роли')}</span>
            <input
              className="input role-input"
              style={{ color: role.color }}
              value={role.name}
              maxLength={32}
              disabled={locked}
              onChange={(e) => update({ name: e.target.value })}
            />
          </label>
          <div className="role-colors">
            <span className="field-label">{t('Цвет')}</span>
            <div className="swatches">
              {ROLE_SWATCHES.map((c) => (
                <button
                  type="button"
                  key={c}
                  aria-label={t('Цвет ') + c}
                  className={'swatch' + (role.color === c ? ' on' : '')}
                  style={{ background: c }}
                  disabled={locked}
                  onClick={() => update({ color: c })}
                />
              ))}
            </div>
          </div>
        </section>
        <div className="overline roles-overline">{t('Права')}</div>
        <section className="perms-panel">
          {PERMISSIONS.map((p, i) => (
            <Fragment key={p.id}>
              {i > 0 && <div className="roles-divider" />}
              <div className="perm-row">
                <div className="perm-text">
                  <b>{p.title}</b>
                  <span>{p.text}</span>
                </div>
                <Toggle on={role.perms[p.id]} disabled={role.id === 'owner'} onChange={(v) => update({ perms: { ...role.perms, [p.id]: v } })} />
              </div>
            </Fragment>
          ))}
        </section>
      </div>
    </div>
  );
}
