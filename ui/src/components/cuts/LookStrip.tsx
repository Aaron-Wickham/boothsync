import type { LookSettings } from "../../api/types";
import { lookPattern } from "../../lib/looks";
import "../../styles/cutfeatures.css";

/** A Look's picture: its cuts as a strip, in Cuts and in Settings. */
export function LookStrip({ settings }: { settings: LookSettings }) {
  return (
    <span className="look-strip" aria-hidden="true">
      {lookPattern(settings).map((s, k) => (
        <span key={k} style={{ flexGrow: s.beats, background: `var(--cam-${s.cam})` }} />
      ))}
    </span>
  );
}
