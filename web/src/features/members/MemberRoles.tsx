import { t } from '../../shared/i18n';
import { EVERYONE_ROLE_DOT_COLOR, EVERYONE_ROLE_NAME, type ServerRole } from '../../shared/model';

export function MemberRoles({ name, roles, owner }: { name: string; roles?: ServerRole[]; owner?: boolean }) {
  return (
    <div className="mc-roles">
      {owner && <span className="mc-role owner-role">{t('Владелец')}</span>}
      {roles?.filter((role) => role.members.includes(name)).map((role) => (
        <span className="mc-role" key={role.id} style={{ color: role.color }}>
          <i />
          <span>{role.name}</span>
        </span>
      ))}
      <span className="mc-role">
        <i style={{ background: EVERYONE_ROLE_DOT_COLOR }} />
        {EVERYONE_ROLE_NAME}
      </span>
    </div>
  );
}
