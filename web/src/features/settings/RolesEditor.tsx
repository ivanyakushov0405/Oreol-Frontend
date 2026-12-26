import { useId, useRef, useState } from 'react';
import type { AppState } from '../../app/useAppState';
import { api, ApiError } from '../../shared/api';
import { Icon } from '../../shared/icons';
import { t } from '../../shared/i18n';
import { EVERYONE_ROLE_DOT_COLOR, EVERYONE_ROLE_NAME, handleOf, OWNER_ROLE_COLOR, SERVER_UPDATED, type Server, type ServerRole } from '../../shared/model';
import { Avatar } from '../../shared/ui/Avatar';
import { Dialog } from '../../shared/ui/Dialog';
import { HoldButton } from '../../shared/ui/HoldButton';
import { Toggle } from './Toggle';
import { useRoleDrag } from './useRoleDrag';

// Role colors are stored as hex values and stay the same when the theme changes.
const ROLE_SWATCHES = ['#00e5ff', '#ff5c7a', '#7a5cff', '#3ddc97', '#ffb840', '#7aa8ff', '#fa78d9', '#5c7590'];
const NEW_ROLE = { name: '', color: ROLE_SWATCHES[0] };
const NO_ROLES: ServerRole[] = [];

function RoleRow({ name, color, dotColor = color, detail, selected, onClick }: {
  name: string;
  color?: string;
  dotColor?: string;
  detail: string;
  selected?: boolean;
  onClick?: () => void;
}) {
  const Row = onClick ? 'button' : 'div';
  return (
    <Row
      type={onClick ? 'button' : undefined}
      className={'role-row' + (selected ? ' on' : '')}
      aria-pressed={onClick ? !!selected : undefined}
      onClick={onClick}
    >
      <span className="role-label">
        <span className="role-color"><i style={{ background: dotColor }} /></span>
        <span className="role-name" style={{ color }}>{name}</span>
      </span>
      <span className="role-meta">
        <span className="role-detail">{detail}</span>
        {onClick && <Icon name="chevron-right" size={18} />}
      </span>
    </Row>
  );
}

export function RolesEditor({ app, canEdit }: { app: AppState; canEdit: boolean }) {
  const [pendingOrder, setPendingOrder] = useState<ServerRole[] | null>(null);
  const roles = pendingOrder ?? app.server.roles ?? NO_ROLES;
  const [selected, setSelected] = useState<number | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const role = roles.find((item) => item.id === selected);
  const creating = selected === 'new' && canEdit;
  const hasOwner = app.server.ownerId != null;
  const ownerName = canEdit ? app.name : app.members.find((member) => member.serverOwner)?.username;
  const canReorder = canEdit && roles.length > 1;

  const reorder = async (from: number, to: number) => {
    if (busy || !canReorder || from === to || to < 0 || to >= roles.length) return;
    const order = [...roles];
    order.splice(to, 0, ...order.splice(from, 1));
    setBusy(true);
    setPendingOrder(order);
    try {
      const { server } = await api<{ server: Server }>(`/api/servers/${encodeURIComponent(app.server.id)}/roles/order`, {
        method: 'PUT',
        body: { roles: order.map((item) => item.id) },
      });
      window.dispatchEvent(new CustomEvent<Server>(SERVER_UPDATED, { detail: server }));
    } catch (err) {
      app.notify(err instanceof ApiError ? err.message : t('Не удалось изменить порядок ролей'), 'error');
    } finally {
      setPendingOrder(null);
      setBusy(false);
    }
  };
  const drag = useRoleDrag(roles, (from, to) => void reorder(from, to));

  const select = (next: number | 'new') => {
    if (busy) return;
    setSelected(next);
    requestAnimationFrame(() => heading.current?.focus());
  };

  return (
    <div className="roles-layout">
      <section className="roles-panel">
        <div className="roles-head">
          <h3>{t('Роли: {0}', { 0: roles.length + Number(hasOwner) + 1 })}</h3>
          <p className="role-hint">
            {canEdit ? t('Чем выше в списке, тем главнее. Перетаскивайте, чтобы изменить порядок.') : t('Чем выше роль в списке, тем она важнее.')}
          </p>
        </div>
        {canEdit && (
          <button type="button" className="btn btn-primary role-action" disabled={busy} onClick={() => select('new')}>
            <Icon name="plus" size={16} />
            {t('Создать роль')}
          </button>
        )}
        <div className={'roles-list' + (roles.length ? ' has-custom-roles' : '') + (canReorder ? ' has-role-grips' : '')} ref={drag.list}>
          {hasOwner && <RoleRow name={t('Владелец')} color={OWNER_ROLE_COLOR} detail={ownerName ? handleOf(ownerName) : ''} />}
          {roles.map((item, index) => (
            <div className="role-line" key={item.id} data-role-row="">
              {canReorder && (
                <button type="button" className="role-grip" title={t('Перетащить')}
                  aria-label={t('Изменить позицию роли «{0}»', { 0: item.name })} aria-keyshortcuts="ArrowUp ArrowDown"
                  aria-disabled={busy} onPointerDown={(event) => { if (!busy) drag.start(event, index); }} onPointerMove={drag.move}
                  onPointerUp={(event) => drag.finish(event, true)} onPointerCancel={(event) => drag.finish(event, false)}
                  onLostPointerCapture={(event) => drag.finish(event, false)} onKeyDown={(event) => {
                    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                    event.preventDefault();
                    const grip = event.currentTarget;
                    void reorder(index, index + (event.key === 'ArrowUp' ? -1 : 1)).finally(() => grip.focus({ preventScroll: true }));
                  }}>
                  <Icon name="grip" size={16} />
                </button>
              )}
              <RoleRow name={item.name} color={item.color} detail={t('{0} уч.', { 0: item.members.length })}
                selected={selected === item.id} onClick={() => select(item.id)} />
            </div>
          ))}
          <RoleRow name={EVERYONE_ROLE_NAME} dotColor={EVERYONE_ROLE_DOT_COLOR} detail={t('все')} />
        </div>
      </section>

      {(creating || role) && (
        <div className="roles-editor" key={selected}>
          {canEdit && <RoleForm app={app} role={role} heading={heading} busy={busy} setBusy={setBusy} onSelect={setSelected} />}
          {role && <RoleMembers app={app} role={role} canEdit={canEdit} busy={busy} setBusy={setBusy} heading={canEdit ? undefined : heading} />}
        </div>
      )}
    </div>
  );
}

function RoleForm({ app, role, heading, busy, setBusy, onSelect }: {
  app: AppState;
  role?: ServerRole;
  heading: React.RefObject<HTMLHeadingElement>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onSelect: (id: number | null) => void;
}) {
  const [draft, setDraft] = useState<Partial<typeof NEW_ROLE>>({});
  const name = draft.name ?? role?.name ?? NEW_ROLE.name;
  const color = draft.color ?? role?.color ?? NEW_ROLE.color;
  const [error, setError] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const path = `/api/servers/${encodeURIComponent(app.server.id)}/roles`;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || confirmingDelete || !name.trim()) return;
    setBusy(true);
    setError('');
    try {
      const { server, roleId } = await api<{ server: Server; roleId: number }>(role ? `${path}/${role.id}` : path, {
        method: role ? 'PATCH' : 'POST',
        body: { name, color },
      });
      window.dispatchEvent(new CustomEvent<Server>(SERVER_UPDATED, { detail: server }));
      setDraft({});
      onSelect(roleId);
      app.notify(t('Роль сохранена'), 'success');
    } catch (err) {
      setError(err instanceof ApiError ? err.fields.name || err.message : t('Не удалось сохранить роль'));
    } finally {
      setBusy(false);
    }
  };

  const closeDelete = () => {
    if (busy) return;
    setConfirmingDelete(false);
    setDeleteError('');
  };
  const remove = async () => {
    if (!role || busy) return;
    setBusy(true);
    setDeleteError('');
    try {
      const { server } = await api<{ server: Server }>(`${path}/${role.id}`, { method: 'DELETE' });
      window.dispatchEvent(new CustomEvent<Server>(SERVER_UPDATED, { detail: server }));
      onSelect(null);
      app.notify(t('Роль удалена'), 'success');
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : t('Не удалось удалить роль'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="roles-panel" onSubmit={(event) => void save(event)}>
      <h3 ref={heading} tabIndex={-1}>{role ? t('Редактировать роль') : t('Создать роль')}</h3>
      <label className="auth-field">
        <span className="field-label">{t('Название роли')}</span>
        <input className="input role-input" value={name} maxLength={32} required disabled={busy} style={{ color }}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
      </label>
      <div className="role-colors">
        <span className="field-label">{t('Цвет')}</span>
        <div className="swatches">
          {ROLE_SWATCHES.map((swatch) => (
            <button type="button" key={swatch} aria-label={t('Цвет ') + swatch} aria-pressed={color === swatch}
              className={'swatch' + (color === swatch ? ' on' : '')} style={{ background: swatch }}
              disabled={busy} onClick={() => setDraft({ ...draft, color: swatch })} />
          ))}
        </div>
      </div>
      {error && <p className="role-error" role="alert">{error}</p>}
      <div className="role-form-actions">
        <button type="submit" className="btn btn-primary"
          disabled={busy || confirmingDelete || !name.trim() || (role?.name === name && role.color === color)}>
          {role ? t('Сохранить') : t('Создать')}
        </button>
        {role && (
          <button type="button" className="btn btn-danger btn-trash" disabled={busy || confirmingDelete} onClick={() => setConfirmingDelete(true)}>
            <Icon name="trash" size={20} />
            {t('Удалить роль')}
          </button>
        )}
      </div>
      {role && confirmingDelete && (
        <Dialog title={t('Удалить роль «{0}»?', { 0: role.name })} onClose={closeDelete}>
          <div className="dialog-form">
            <p className="hint">{t('Роль будет снята со всех участников сервера.')}</p>
            {deleteError && <p className="field-hint error" role="alert">{deleteError}</p>}
            <div className="dialog-actions">
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={closeDelete}>{t('Отмена')}</button>
              <HoldButton onDone={remove} disabled={busy}>
                <Icon name="trash" size={20} />
                {t('Удалить роль')}
              </HoldButton>
            </div>
          </div>
        </Dialog>
      )}
    </form>
  );
}

function RoleMembers({ app, role, canEdit, busy, setBusy, heading }: {
  app: AppState;
  role: ServerRole;
  canEdit: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  heading?: React.RefObject<HTMLHeadingElement>;
}) {
  const memberLabel = useId();
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [titleBefore, titleAfter] = t('Участники роли {0}').split('{0}');
  const assigned = new Set(role.members);
  const search = query.trim().toLowerCase();
  const members = app.members.filter((member) => (
    (canEdit || assigned.has(member.username)) &&
    [member.displayName, member.serverNickname ?? '', handleOf(member.username)].some((value) => value.toLowerCase().includes(search))
  ));
  const change = async (username: string, on: boolean) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const { server } = await api<{ server: Server }>(
        `/api/servers/${encodeURIComponent(app.server.id)}/roles/${role.id}/members/${encodeURIComponent(username)}`,
        { method: on ? 'PUT' : 'DELETE' },
      );
      window.dispatchEvent(new CustomEvent<Server>(SERVER_UPDATED, { detail: server }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Не удалось изменить роли участника'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="roles-panel">
      <h3 ref={heading} tabIndex={heading ? -1 : undefined}>
        {titleBefore}<span style={{ color: role.color }}>{role.name}</span>{titleAfter}
      </h3>
      {canEdit && (
        <input className="input" type="search" aria-label={t('Поиск участников')} placeholder={t('Поиск участников')}
          value={query} onChange={(event) => setQuery(event.target.value)} />
      )}
      {error && <p className="role-error" role="alert">{error}</p>}
      {!app.membersReady && <p className="role-hint" role="status">{t('Загружаем участников…')}</p>}
      {app.membersReady && !members.length && (
        <p className="role-hint">{canEdit ? t('Участники не найдены') : t('Роль пока никому не выдана')}</p>
      )}
      {members.length > 0 && (
        <ul className="role-members">
          {members.map((member, index) => {
            const label = `${memberLabel}-${index}`;
            return (
              <li className="role-member" key={member.username}>
                <Avatar name={member.username} size={32} status={member.status} />
                <span id={label} className="role-member-name">
                  <b style={{ color: app.serverNames.colors.get(member.username) }}>{member.serverNickname || member.displayName}</b>
                  <span>{handleOf(member.username)}</span>
                </span>
                {canEdit && (
                  <Toggle on={assigned.has(member.username)} disabled={busy}
                    labelledBy={label} onChange={(on) => void change(member.username, on)} />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
