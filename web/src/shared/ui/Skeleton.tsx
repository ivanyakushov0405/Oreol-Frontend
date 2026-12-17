import { t } from '../i18n';
import { Icon } from '../icons';

/** Placeholder layout shown while the session and servers load, instead of an empty screen. */
const ROWS = [62, 48, 70, 54];

function SkeletonChannel({ width, voice }: { width: number; voice?: boolean }) {
  return <div className="channel">
    <Icon name={voice ? 'voice' : 'chats'} />
    <span className="skel skel-line" style={{ width }} />
  </div>;
}

function SkeletonCategory({ widths, voice }: { widths: number[]; voice?: boolean }) {
  return <div className="ch-group">
    <div className="section-title overline ch-head">
      <div className="ch-fold"><Icon name="chevron-down" size={14} /><span className="skel skel-category-name" /></div>
      <span className="icon-btn ch-add"><Icon name="plus" size={22} /></span>
    </div>
    <div className="ch-group-inner">
      {widths.map((width) => <div key={width} className="ch-item"><div><SkeletonChannel width={width} voice={voice} /></div></div>)}
    </div>
  </div>;
}

export function AppSkeleton({ mobile }: { mobile: boolean }) {
  if (mobile) {
    return (
      <div className="m-app skel-mobile" aria-busy="true" aria-label={t('Загружаем…')}>
        <div className="m-stage" aria-hidden="true">
          <div className="m-servers">
            <h2 className="m-tab-title"><span className="skel skel-title">{t('Серверы')}</span></h2>
            <div className="m-servers-row">
              <div className="rail glass">
                <div className="rail-scroll">
                  {[0, 1, 2, 3].map((i) => <span key={i} className="server-icon skel" />)}
                </div>
                <span className="rail-add"><Icon name="plus" /></span>
              </div>
              <div className="srv-stack">
                <aside className="sidebar glass">
                  <div className="srv-body">
                    <div className="sidebar-head">
                      <div className="grow srv-name">
                        <span className="skel skel-server-name" />
                        <span className="icon-btn srv-arrow"><Icon name="chevron-down" size={18} /></span>
                      </div>
                      <span className="icon-btn srv-members"><Icon name="users" /></span>
                    </div>
                    <div className="sidebar-scroll">
                      <div className="srv-channels">
                        <SkeletonChannel width={72} />
                        <SkeletonChannel width={98} />
                        <SkeletonCategory widths={[86, 66, 94]} />
                        <SkeletonCategory widths={[76, 110]} voice />
                      </div>
                    </div>
                  </div>
                </aside>
              </div>
            </div>
          </div>
          <div className="tabbar glass">
            <span className="tab-glider" />
            {(['servers', 'oreol', 'users'] as const).map((icon, i) => <div key={icon} className="tab">
              <span className="tab-ico">{i === 2 ? <span className="skel skel-tab-avatar" /> : <Icon name={icon} size={28} />}</span>
              <span className="skel skel-tab-label" style={{ width: [44, 36, 48][i] }} />
            </div>)}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="app skel-desktop" aria-busy="true" aria-label={t('Загружаем…')}>
      <div className="rail glass" aria-hidden="true">
        <span className="rail-home skel" />
        <span className="rail-sep" />
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className="skel skel-circle" />
        ))}
        <span className="rail-add skel" />
      </div>
      <div className="sidebar glass" aria-hidden="true">
        <div className="sidebar-head"><span className="skel skel-line" style={{ width: '70%' }} /></div>
        <div className="sidebar-scroll">
          {ROWS.map((w, i) => (
            <div className="channel" key={i}><span className="skel skel-line" style={{ width: `${w}%` }} /></div>
          ))}
        </div>
      </div>
      <div className="main glass" aria-hidden="true">
        <div className="main-head"><span className="skel skel-line" style={{ width: 140 }} /></div>
        <span className="skel skel-composer" />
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
