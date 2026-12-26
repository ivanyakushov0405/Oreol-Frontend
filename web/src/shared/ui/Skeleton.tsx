import { t } from '../i18n';
import { Icon, LogoPeople } from '../icons';

/** Placeholder layout shown while the session and servers load, instead of an empty screen. */
const ROWS = [62, 48, 70, 54];
const SERVER_SLOTS = [0, 1, 2, 3];
const TABS = [
  { icon: 'servers', label: 'Серверы' },
  { icon: 'oreol', label: 'Чаты' },
  { icon: null, label: 'Настройки' },
] as const;

function SkeletonChannel({ width }: { width: number }) {
  return <div className="channel">
    <span className="skel skel-line" style={{ width }} />
  </div>;
}

function SkeletonCategory({ widths }: { widths: number[] }) {
  return <div className="ch-group">
    <div className="section-title overline ch-head">
      <div className="ch-fold"><Icon name="chevron-down" size={14} /><span className="skel skel-category-name" /></div>
    </div>
    <div className="ch-group-inner">
      {widths.map((width) => <div key={width} className="ch-item"><div><SkeletonChannel width={width} /></div></div>)}
    </div>
  </div>;
}

function SkeletonSidebar({ mobile = false }: { mobile?: boolean }) {
  return (
    <aside className="sidebar glass" aria-hidden="true">
      <div className="srv-body">
        <div className="sidebar-head">
          {mobile && <span className="icon-btn server-list-back"><Icon name="back" size={20} /></span>}
          <div className="srv-name">
            <span className="skel skel-server-name" />
            <Icon name="chevron-down" className="srv-arrow" size={18} />
          </div>
        </div>
        <div className="sidebar-scroll">
          <div className="srv-channels">
            <SkeletonChannel width={72} />
            <SkeletonChannel width={98} />
            <SkeletonCategory widths={[86, 66, 94]} />
            <SkeletonCategory widths={[76, 110]} />
          </div>
        </div>
      </div>
    </aside>
  );
}

export function AppSkeleton({ mobile, serverChannels }: { mobile: boolean; serverChannels?: boolean }) {
  if (mobile) {
    const serverLabel = serverChannels ? 'Серверы' : 'Главная';
    return (
      <div className="m-app skel-mobile" aria-busy="true" aria-label={t('Загружаем…')}>
        <div className="m-stage" aria-hidden="true">
          <div className="m-servers">
            <h2 className="m-tab-title">{t(serverLabel)}</h2>
            <div className="m-servers-row">
              <div className={'rail glass' + (serverChannels ? '' : ' rail-expanded')}>
                {!serverChannels && <div className="section-title overline ch-head">
                  <h3><Icon name="servers" size={20} />{t('Мои сервера')}</h3>
                  <span className="rail-add"><Icon name="plus" /></span>
                </div>}
                {!serverChannels && <div className="direct-search"><Icon name="search" size={17} />{t('Поиск по серверам')}</div>}
                <div className="rail-scroll">
                  {SERVER_SLOTS.map((i) => serverChannels ? <span key={i} className="server-icon skel" /> : <div key={i} className="server-list-row">
                    <span className="server-icon skel" />
                    <span className="skel skel-line skel-server-name" />
                  </div>)}
                </div>
                {serverChannels && <span className="rail-add"><Icon name="plus" /></span>}
              </div>
              {serverChannels && <div className="srv-stack">
                <SkeletonSidebar mobile />
              </div>}
            </div>
          </div>
          <div className="tabbar glass">
            <span className="tab-glider" />
            {TABS.map(({ icon, label }) => <div key={label} className="tab">
              <span className="tab-ico">{icon ? <Icon name={icon === 'servers' && !serverChannels ? 'home' : icon} size={28} /> : <span className="skel skel-tab-avatar" />}</span>
              {t(icon === 'servers' ? serverLabel : label)}
            </div>)}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="app skel-desktop" aria-busy="true" aria-label={t('Загружаем…')}>
      <div className="rail glass" aria-hidden="true">
        <span className="rail-home" title={t('Чаты')}><LogoPeople size={30} /></span>
        <span className="rail-sep" />
        <div className="rail-scroll">
          {SERVER_SLOTS.map((i) => <span key={i} className="server-icon skel" />)}
        </div>
        <span className="rail-add"><Icon name="plus" /></span>
      </div>
      <SkeletonSidebar />
      <div className="main glass" aria-hidden="true">
        <div className="main-head"><span className="skel skel-line" style={{ width: 140 }} /></div>
        <div className="skel-composer">
          <span className="skel-attach"><Icon name="attach" /></span>
          <span className="skel skel-composer-field" />
        </div>
      </div>
      <div className="members glass" aria-hidden="true">
        <div className="members-head"><span className="skel skel-line" style={{ width: 104 }} /></div>
        <div className="sidebar-scroll">
          {ROWS.map((w, i) => (
            <div className="member" key={i}>
              <span className="skel skel-member-avatar" />
              <span className="skel skel-line" style={{ width: `${w}%` }} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
