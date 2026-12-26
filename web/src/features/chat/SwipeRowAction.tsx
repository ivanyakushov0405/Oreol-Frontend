import { Icon, type IconName } from '../../shared/icons';

export function SwipeRowAction({ icon, label, title = label, tone, onClick }: {
  icon: IconName;
  label: string;
  title?: string;
  tone?: 'read' | 'delete';
  onClick: () => void;
}) {
  return <div className="direct-swipe-item">
    <button type="button" className={'direct-swipe-action' + (tone ? ` ${tone}` : '')}
      title={title} aria-label={title} onClick={onClick}>
      <Icon name={icon} size={20} />
    </button>
    <span aria-hidden="true">{label}</span>
  </div>;
}
