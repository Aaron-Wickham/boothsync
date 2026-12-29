/** Show in preview: the Motion panel's view switch. */
import type { EditActions } from "../../lib/useEditActions";
import { useFxPreview } from "../../lib/useProgramEffects";
import { Switch } from "../../ui/Switch";

/** Show in preview (⇧E): a view switch, not a project change (nothing is sent, nothing to undo). */
export function PreviewSwitch({ actions }: { actions: EditActions }) {
  const fx = useFxPreview();
  const why = !fx.on && fx.reason === "reduced-motion" ? "Off because your Mac is set to reduce motion" : null;
  return (
    <div className="switch-item">
      <Switch
        label="Show in preview"
        title="Shift E"
        checked={fx.on}
        onChange={() => {
          fx.toggle();
          actions.say(fx.on ? "Effects in preview off." : "Effects in preview on.");
        }}
      />
      {why && <p className="t-caption">{why}</p>}
    </div>
  );
}
