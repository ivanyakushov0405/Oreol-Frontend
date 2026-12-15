import { t } from '../i18n';

/** Placeholder layout shown while the session and servers load, instead of an empty screen. */
const ROWS = [62, 48, 70, 54];

export function AppSkeleton({ mobile }: { mobile: boolean }) {
  if (mobile) {
    return (
      <div className="skel-app skel-mobile" aria-busy="true" aria-label={t('Загружаем…')}>
        <div className="skel-head">
          <span className="skel skel-title" />
        </div>
        <div className="skel-row-list">
          <div className="skel-rail">
            {[0, 1, 2].map((i) => (
              <span key={i} className="skel skel-circle" />
            ))}
          </div>
          <div className="skel-panel">
            {ROWS.map((w, i) => (
              <span key={i} className="skel skel-line" style={{ width: `${w}%` }} />
            ))}
          </div>
        </div>
        <div className="skel skel-tabbar" />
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
