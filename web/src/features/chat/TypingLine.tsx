import type { ReactNode } from 'react';
import { DisplayName } from '../members/Nick';
import { t } from '../../shared/i18n';

export function ActivityDots() {
  return <span className="typing-dots" aria-hidden="true"><i /><i /><i /></span>;
}

export function TypingLine({ users, fallback, anonymous }: { users: string[]; fallback?: ReactNode; anonymous?: boolean }) {
  if (!users.length) return <>{fallback}</>;
  const shown = users.slice(0, 2);
  return (
    <span className="typing-line">
      {!anonymous && <span className="typing-who">
        {shown.map((u, i) => (
          <span key={u}>
            {i > 0 && ', '}
            <DisplayName name={u} />
          </span>
        ))}
      </span>}
      <span className="typing-verb">{anonymous ? t('Печатает') : users.length === 1 ? t('печатает') : t('печатают')}</span>
      <ActivityDots />
    </span>
  );
}
