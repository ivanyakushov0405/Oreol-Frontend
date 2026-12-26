import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../icons';
import { t } from '../i18n';

/** Open dialogs, newest last: Escape closes only the top one. */
const open: { current: () => void }[] = [];
/**
 * Caught on the document in capture, wherever the focus is: after a Select's list (window capture) and before the
 * window handlers that close settings.
 */
const onKey = (e: KeyboardEvent) => {
  if (e.key !== 'Escape' || !open.length) return;
  e.stopPropagation();
  open[open.length - 1].current();
};

/** Dialog over the app or settings: Escape closes only the dialog, not the settings screen under it. */
export function Dialog({ title, children, onClose, profile = false }: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  profile?: boolean;
}) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open.length) document.addEventListener('keydown', onKey, true);
    open.push(close);
    return () => {
      open.splice(open.indexOf(close), 1);
      if (!open.length) document.removeEventListener('keydown', onKey, true);
    };
  }, []);
  return createPortal(
    <div className={profile ? 'dialog-backdrop profile-backdrop' : 'dialog-backdrop'} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={profile ? 'profile-modal profile-form-dialog' : 'dialog'} role="dialog" aria-modal="true" aria-label={title}>
        {profile ? <>
          <div className="profile-form-head">
            <h2>{title}</h2>
            <button type="button" className="pm-close" aria-label={t('Закрыть')} onClick={onClose} autoFocus>
              <Icon name="close" size={18} />
            </button>
          </div>
          <div key={title} className="profile-form-body">{children}</div>
        </> : <>
          <h3>{title}</h3>
          {children}
        </>}
      </div>
    </div>,
    document.body,
  );
}
