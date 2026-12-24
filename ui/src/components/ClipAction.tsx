import { useId } from "react";
import { existingClip, specKey, TOO_SHORT, tooShort, type ClipSpec } from "../lib/clipBank";
import type { ClipUi } from "../lib/useClipBank";
import { Button } from "../ui/Button";
import type { MenuItem } from "./SongMapActions";

// ---- Add as clip ---------------------------------------------------------------------------------------

/**
 * The button, or "In clips as {name}." with Show in clips. Disabled with its reason as text: a range under
 * 4 beats, the engine lost. A failed add says so under the button, with Retry.
 */
export function ClipAction({ spec, ui }: { spec: ClipSpec; ui: ClipUi }) {
  const uid = useId();
  const key = specKey(spec);
  const have = savedClip(spec, ui);
  if (have)
    return (
      <div className="group clip-action">
        <p className="t-caption">{`In clips as ${have.name}.`}</p>
        <Button onClick={() => ui.show(have.id)}>Show in Clips</Button>
      </div>
    );
  const short = tooShort(spec, ui.data?.grid ?? null);
  const reason = short ? TOO_SHORT : ui.blocked;
  const busy = ui.adding === key;
  const failed = ui.failed?.key === key ? ui.failed.text : null;
  return (
    <div className="group clip-action">
        <Button disabled={busy || !!reason} aria-describedby={reason ? uid : failed ? `${uid}-f` : undefined} onClick={() => ui.add(spec)}>
          {busy ? "Adding…" : "Add as clip"}
        </Button>
      {reason && (
        <p id={uid} className="t-caption disabled-reason">
          {reason}
        </p>
      )}
      {failed && (
        <p id={`${uid}-f`} className="save-state danger-text" role="alert">
          {failed}{" "}
          <Button variant="danger" size="sm" onClick={() => ui.add(spec)}>
            Try again
          </Button>
        </p>
      )}
    </div>
  );
}

/** The clip already saved for `spec`: by its time or ends, or (a span) the clip the selection was made from. */
function savedClip(spec: ClipSpec, ui: ClipUi) {
  return existingClip(ui.clips, spec, ui.data, ui.frame) ?? (spec.kind === "span" && ui.currentId ? (ui.clips.find((c) => c.id === ui.currentId) ?? null) : null);
}

/** Add as clip would do something now: not saved yet, long enough, not adding, the engine there. */
export function clipAddable(spec: ClipSpec | null, ui: ClipUi): spec is ClipSpec {
  return !!spec && !savedClip(spec, ui) && !tooShort(spec, ui.data?.grid ?? null) && !ui.blocked && ui.adding !== specKey(spec);
}

/** The menu entry: Add as clip, or Show in clips when it is already saved. */
export function clipMenuItem(spec: ClipSpec, ui: ClipUi): MenuItem {
  const have = existingClip(ui.clips, spec, ui.data, ui.frame);
  if (have) return { id: "clip", label: "Show in Clips", run: () => ui.show(have.id) };
  return { id: "clip", label: "Add as clip", disabled: !!ui.blocked, hint: ui.blocked ?? undefined, run: () => ui.add(spec) };
}
