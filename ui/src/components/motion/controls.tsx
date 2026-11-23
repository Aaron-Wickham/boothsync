/**
 * The pieces every level of the Motion panel shares: Motion as Off / Low / Medium / High, the zoom line,
 * and the Show in preview eye. A preset commits on click. It never regenerates the cut: the engine places
 * Motion again.
 */
import { useId, type ReactNode } from "react";
import type { EffectSetting } from "../../api/types";
import type { EditActions } from "../../lib/useEditActions";
import { useFxPreview } from "../../lib/useProgramEffects";
import { motionChoice, motionPick } from "../../lib/motionPresets";
import { Segmented } from "../../ui/Segmented";

/** Motion as Off / Low / Medium / High (a strength that is none of them shows as its own option), the zoom line under it, then the source line (`children`). */
export function MotionControl({
  label = "Motion",
  setting,
  zoom,
  onChange,
  disabled,
  describedBy,
  inherited,
  children,
}: {
  /** the row's name: "Motion", or "Motion on this cut" */
  label?: string;
  setting: EffectSetting;
  /** "Zoom in up to 6% on drops", "Zoom in 4%", "Motion off", "Mixed" */
  zoom: string;
  onChange: (next: EffectSetting) => void;
  /** kept for callers that flushed a pending slider change; presets commit on click */
  onFlush?: (next: EffectSetting) => void;
  disabled: boolean;
  describedBy?: string;
  actions?: EditActions;
  /** the preset shown is followed from a level above, not set here: marked quietly, not filled */
  inherited?: boolean;
  children?: ReactNode;
}) {
  const zoomId = useId();
  const mixed = zoom === "Mixed";
  const mc = motionChoice(setting);
  return (
    <div className="stack-tight">
      <div className={`row fx-row${setting.on ? "" : " off"}`} data-testid="fx-motion">
        <span className="muted term">Motion</span>
        <Segmented
          label={label}
          options={mc.options}
          value={mixed ? -1 : mc.value}
          onChange={(v) => onChange(motionPick(setting, v))}
          disabled={disabled}
          describedBy={disabled ? describedBy : zoomId}
          inherited={inherited && !mixed}
        />
      </div>
      <p id={zoomId} className="muted help motion-zoom">
        {zoom}
      </p>
      {children}
    </div>
  );
}

/** Show in preview (⇧E), an eye in the panel's head: a view switch, not a project change (nothing is sent, nothing to undo). */
export function PreviewSwitch({ actions }: { actions: EditActions }) {
  const fx = useFxPreview();
  const why = !fx.on && fx.reason === "reduced-motion" ? " · off because your Mac is set to reduce motion" : "";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={fx.on}
      aria-label="Show in preview"
      aria-keyshortcuts="Shift+E"
      title={`Show in preview (⇧E)${why}`}
      className={`btn ghost icon-btn preview-eye${fx.on ? " on" : ""}`}
      onClick={() => {
        fx.toggle();
        actions.say(fx.on ? "Effects in preview off." : "Effects in preview on.");
      }}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
        <circle cx="12" cy="12" r="3" />
        {!fx.on && <path d="M3 3l18 18" />}
      </svg>
    </button>
  );
}

export const Info = ({ children }: { children: string }) => (
  <p className="reason info">
    <span className="wi info" aria-hidden="true">
      ⓘ
    </span>
    <span className="sr-only">Note: </span>
    <span>{children}</span>
  </p>
);
