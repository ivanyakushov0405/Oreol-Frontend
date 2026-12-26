import { useEffect, useState } from 'react';
import { api } from '../../shared/api';
import { t } from '../../shared/i18n';
import { Icon } from '../../shared/icons';
import { serverBackground, type Server } from '../../shared/model';
import { OPEN_SERVER_INVITE } from './inviteLink';
import { ServerAvatarPhoto } from './ServerImages';
import { ServerPresenceCounts } from './ServerCard';

type SearchServer = Pick<Server, 'id' | 'name' | 'short' | 'gradient' | 'avatar' | 'avatarFraming' | 'memberCount'> & {
  onlineCount?: number;
  voiceCount?: number;
};
type SearchResult = { term: string; servers: SearchServer[]; error?: string };

export function ServerSearchField({ value, onChange, autoFocus }: {
  value: string; onChange: (value: string) => void; autoFocus?: boolean;
}) {
  const label = t('Поиск серверов по названию');
  return <label className="direct-search">
    <Icon name="search" size={17} />
    <input type="search" aria-label={label} placeholder={label} maxLength={48} autoFocus={autoFocus}
      value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => {
        if (e.key === 'Enter') e.preventDefault();
      }} />
  </label>;
}

export function ServerSearchResults({ query, joinedServers, hasJoinedMatches, onOpen }: {
  query: string; joinedServers?: Server[]; hasJoinedMatches?: boolean; onOpen?: () => void;
}) {
  const term = query.trim();
  const excludeJoined = joinedServers !== undefined;
  const [result, setResult] = useState<SearchResult>();
  useEffect(() => {
    if (!term) return;
    let active = true;
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ q: term, exclude_joined: String(excludeJoined) });
      void api<{ servers: SearchServer[] }>(`/api/servers/search?${params}`).then(
        ({ servers }) => { if (active) setResult({ term, servers }); },
        (error) => { if (active) setResult({ term, servers: [], error: error.message || t('Не удалось найти серверы') }); },
      );
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [term, excludeJoined]);

  if (!term) return null;
  if (result?.term !== term) return <p className="server-search-status" role="status">{t('Ищем серверы…')}</p>;
  if (result.error) return <p className="server-search-status field-hint error" role="alert">{result.error}</p>;
  const servers = result.servers.filter((server) => !joinedServers?.some((joined) => joined.id === server.id));
  if (!servers.length) {
    return hasJoinedMatches ? null : <p className="server-search-status" role="status">{t('Серверы не найдены')}</p>;
  }

  return <section className="public-server-search" aria-label={t('Публичные серверы')}>
    {excludeJoined && <h4>{t('Публичные серверы')}</h4>}
    <ul>
      {servers.map((server) => <li key={server.id}>
        <button type="button" className="server-list-row" onClick={() => {
          onOpen?.();
          const path = `/api/servers/${encodeURIComponent(server.id)}/join`;
          window.dispatchEvent(new CustomEvent(OPEN_SERVER_INVITE, { detail: path }));
        }}>
          <span className="server-icon" style={{ background: serverBackground(server) }} aria-hidden="true">
            {!server.avatar && server.short}<ServerAvatarPhoto server={server} />
          </span>
          <span className="server-list-info">
            <span className="server-list-name"><span>{server.name}</span></span>
            <ServerPresenceCounts voice={server.voiceCount ?? 0} online={server.onlineCount} total={server.memberCount} />
          </span>
          <Icon name="chevron-right" size={18} />
        </button>
      </li>)}
    </ul>
  </section>;
}
