export function Toggle({ on, onChange, disabled, labelledBy, describedBy }: {
  on: boolean; onChange?: (v: boolean) => void; disabled?: boolean; labelledBy?: string; describedBy?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      className={'toggle' + (on ? ' on' : '')}
      style={disabled ? { opacity: 0.5 } : undefined}
      onClick={() => onChange?.(!on)}
    />
  );
}
