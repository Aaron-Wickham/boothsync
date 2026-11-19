/** `.switch`: a role="switch" button with its visible label inside (the whole row is the hit area). */
export function Switch({ label, checked, onChange, disabled, describedBy, ariaLabel, title }: { label: string; checked: boolean; onChange: () => void; disabled?: boolean; describedBy?: string; /** a fuller name than the visible label */ ariaLabel?: string; title?: string }) {
  return (
    <button type="button" role="switch" className="switch" aria-checked={checked} aria-label={ariaLabel} title={title} disabled={disabled} aria-describedby={describedBy} onClick={onChange}>
      <span className="switch-track" aria-hidden="true">
        <span className="switch-knob" />
      </span>
      <span className="switch-label">{label}</span>
    </button>
  );
}
