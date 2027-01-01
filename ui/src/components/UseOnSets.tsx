import { useId, useState } from "react";
import type { CarryGroup, CarrySet } from "../api/types";
import { plural } from "../lib/editPanel";
import Thumb from "../screens/home/Thumb";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Switch } from "../ui/Switch";

const WHAT: { group: CarryGroup; name: string; holds: string }[] = [
  { group: "color", name: "Color", holds: "Grade, look and camera match" },
  { group: "cuts", name: "Cuts", holds: "Style, pace and camera balance" },
  { group: "motion", name: "Motion", holds: "Zooms, drops and pulse" },
  { group: "sound", name: "Sound", holds: "Crowd, loudness and fades" },
  { group: "export", name: "Export", holds: "Format, watermark and folder" },
  { group: "cameras", name: "Cameras", holds: "Names, roles, framing and sync" },
];

function about(s: CarrySet): string {
  if (s.offline) return "Drive offline";
  if (s.exported) return "Already saved";
  return s.has_cuts ? "Has cuts. They stay." : "No cuts yet";
}

interface Props {
  sets: CarrySet[];
  onApply: (to: string[], groups: CarryGroup[]) => Promise<void>;
  onClose: () => void;
  /** why it couldn't be done */
  error: string | null;
}

/** Which sets of the event get this set's settings, and which settings. All of it is on to begin with, but for a set that is finished. */
export function UseOnSets({ sets, onApply, onClose, error }: Props) {
  const id = useId();
  const [to, setTo] = useState(() => sets.filter((s) => !s.offline && !s.exported).map((s) => s.id));
  const [groups, setGroups] = useState<CarryGroup[]>(() => WHAT.map((w) => w.group));
  const [busy, setBusy] = useState(false);
  const flip = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);
  const apply = async () => {
    setBusy(true);
    await onApply(to, groups);
    setBusy(false);
  };
  return (
    <Dialog
      title="Use these settings on other sets"
      onClose={onClose}
      dismissible={!busy}
      actions={
        <>
          {error && (
            <p className="field-error grow" role="alert">
              {error}
            </p>
          )}
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!to.length || !groups.length} busy={busy} busyLabel="Applying…" onClick={() => void apply()}>
            {!to.length ? "Pick a set" : groups.length ? `Apply to ${plural(to.length, "set")}` : "Pick a setting"}
          </Button>
        </>
      }
    >
      <div className="use-on">
        <div className="ui-tiles" role="group" aria-label="Sets">
          {sets.map((s) => (
            <button key={s.id} type="button" className="ui-tile" aria-label={s.name} aria-pressed={to.includes(s.id)} aria-describedby={`${id}-${s.id}`} disabled={busy || s.offline} onClick={() => setTo((l) => flip(l, s.id))}>
              <Thumb p={{ id: s.id, home: { thumb_key: s.thumb_key } }} />
              <span className="ui-tile-text">
                <span className="ui-tile-name card-name">{s.name}</span>
                <span id={`${id}-${s.id}`} className="ui-tile-caption t-caption">
                  {about(s)}
                </span>
              </span>
            </button>
          ))}
        </div>
        <div className="use-on-what" role="group" aria-label="Settings">
          {WHAT.map((w) => (
            <div key={w.group} className="switch-item">
              <Switch label={w.name} checked={groups.includes(w.group)} disabled={busy} describedBy={`${id}-${w.group}`} onChange={() => setGroups((l) => flip(l, w.group))} />
              <p id={`${id}-${w.group}`} className="t-caption">
                {w.holds}
              </p>
            </div>
          ))}
        </div>
        <p className="t-label">Each set keeps its own songs, drops, cuts and clips.</p>
      </div>
    </Dialog>
  );
}
