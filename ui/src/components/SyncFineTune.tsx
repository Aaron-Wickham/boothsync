import type { SyncWindow } from "../api/types";
import { jumpPoint, ZOOMS, type Zoom } from "../lib/syncReview";
import type { WaveMode } from "../lib/waveMode";
import { Segmented, type RadioOption } from "../ui/Segmented";
import { Icon } from "../ui/Icon";
import CheckPointStrip, { TimeBar } from "./CheckPointStrip";

export const ZOOM_LABEL: Record<Zoom, string> = { 4: "4 s", 1: "1 s", 0.25: "¼ s" };
const MODE_OPTIONS: RadioOption<WaveMode>[] = [
  { value: "beats", label: "Beats", title: "Beats (B)" },
  { value: "waveform", label: "Waveform", title: "Waveform (B)" },
];
const ZOOM_OPTIONS: RadioOption<Zoom>[] = ZOOMS.map((z) => ({ value: z, label: ZOOM_LABEL[z], title: `Listen to ${ZOOM_LABEL[z]} around the spot (Z switches)` }));

interface Props {
  windows: SyncWindow[];
  residuals: number[];
  frameS: number;
  durationS: number;
  pointIdx: number;
  visited: ReadonlySet<number>;
  onSelectPoint: (i: number) => void;
  /** No spots (an offset set by hand): a plain bar along the recording instead. */
  timeBar: { value: number; bigStep: number; onPick: (recT: number) => void };
  mode: WaveMode;
  onMode: (m: WaveMode) => void;
  zoom: Zoom;
  onZoom: (z: Zoom) => void;
  loop: boolean;
  onLoop: () => void;
}

/**
 * Where to look and how to look: the spots along the recording (always shown, with Start / Middle / End),
 * then Beats / Waveform, the span and Loop. The rare actions (reset moves, line up by hand, sync again)
 * are in the inspector's ⋯ menu; their shortcuts still work.
 */
export default function SyncFineTune(p: Props) {
  const { windows } = p;
  return (
    <div className="stack fine-tune">
      <div title={windows.length ? "On the line: agrees · above or below: doesn't · faded: you've listened" : undefined}>
        <div className="row sub-row">
          <h4 className="t-label grow">Spots</h4>
          {windows.length > 0 && (
            <span className="row jump">
              {(["first", "middle", "last"] as const).map((w, i) => (
                <button key={w} type="button" className="btn ghost sm" title={w === "first" ? "⇧[" : w === "last" ? "⇧]" : undefined} onClick={() => p.onSelectPoint(jumpPoint(windows, w))}>
                  {["Start", "Middle", "End"][i]}
                </button>
              ))}
            </span>
          )}
        </div>
        {windows.length ? (
          <CheckPointStrip windows={windows} residuals={p.residuals} frameS={p.frameS} durationS={p.durationS} selected={p.pointIdx} visited={p.visited} onSelect={p.onSelectPoint} />
        ) : (
          <TimeBar value={p.timeBar.value} durationS={p.durationS} label="Point in the recording" bigStep={p.timeBar.bigStep} onPick={p.timeBar.onPick} />
        )}
      </div>
      <div className="row sub-row">
        <Segmented<WaveMode> label="Show" dataSpace="audition" options={MODE_OPTIONS} value={p.mode} onChange={p.onMode} />
        <Segmented<Zoom> label="Span" dataSpace="audition" options={ZOOM_OPTIONS} value={p.zoom} onChange={p.onZoom} />
        <button type="button" className="btn ghost" data-space="audition" aria-pressed={p.loop} onClick={p.onLoop}>
          <Icon name="loop" /> Loop
        </button>
      </div>
    </div>
  );
}
