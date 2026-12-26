import type { AppState } from '../../app/useAppState';
import { Icon } from '../../shared/icons';
import { t } from '../../shared/i18n';
import { Dialog } from '../../shared/ui/Dialog';
import type { Roster } from '../voice/useVoice';
import { ChannelList } from './ChannelList';
import { ServerPrivacyLock } from './ServerCard';
import { ServerBanner } from './ServerImages';

export function ServerPreview({ app, roster, onOpen, onClose }: {
  app: AppState;
  roster?: Roster;
  onOpen: () => void;
  onClose: () => void;
}) {
  const { server } = app;
  const header = <>
    {server.banner && <ServerBanner server={server} className="server-channel-banner" />}
    <div className="sidebar-head">
      <span className="srv-name">
        {server.private && <ServerPrivacyLock size={18} />}
        <span className="srv-name-text">{server.name}</span>
      </span>
      <button type="button" className="icon-btn server-preview-close" aria-label={t('Закрыть')} onClick={onClose} autoFocus>
        <Icon name="close" size={18} />
      </button>
    </div>
  </>;
  return <Dialog title={server.name} onClose={onClose}>
    <div className="sidebar server-preview">
      <ChannelList app={app} active={null} roster={roster} header={header} />
      <div className="server-preview-actions">
        <button type="button" className="btn btn-primary" onClick={onOpen}>{t('Открыть сервер')}</button>
      </div>
    </div>
  </Dialog>;
}
