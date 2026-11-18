import type { SyncWindow } from "../api/types";
import { jumpPoint, ZOOMS, type Zoom } from "../lib/syncReview";
import type { WaveMode } from "../lib/waveMode";
import { Disclosure } from "../ui/Panel";
import { Segmented, type RadioOption } from "../ui/Segmented";
import CheckPointStrip, { TimeBar } from "./CheckPointStrip";

export const ZOOM_LABEL: Record<Zoom, string> = { 4: "4 s", 1: "1 s", 0.25: "¼ s" };
const MODE_OPTIONS: RadioOption<WaveMode>[] = [
  { value: "beats", label: "Beats", title: "Beats (B)" },
  { value: "waveform", label: "Waveform", title: "Waveform (B)" },
];
const ZOOM_OPTIONS: RadioOption<Zoom>[] = ZOOMS.map((z) => ({ value: z, label: ZOOM_LABEL[z], title: "Z" }));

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
  canReset: boolean;
  onReset: () => void;
  /** null hides "Sync this recording again…" (a camera that has to be lined up by hand). */
  rerun: { disabled: boolean; busy: boolean; onClick: () => void } | null;
  /** "Line up by hand" (M) for a camera with audio; null while the flow is already showing. */
  lineUp: { disabled: boolean; onClick: () => void } | null;
}

/**
 * The folded tools: where to look, how to look, and the undo-all for moves. Always mounted (the
 * Disclosure only hides it), so every shortcut works with it closed.
 */
export default function SyncFineTune(p: Props) {
  const { windows } = p;
  return (
    <Disclosure title="Fine-tune">
      <div className="stack fine-tune">
        <div>
          <div className="row sub-row">
            <h3 className="sub-head grow">Spots to check along this recording</h3>
            {windows.length > 0 && (
              <span className="row jump">
                {(["first", "middle", "last"] as const).map((w, i) => (
                  <button key={w} type="button" className="btn ghost" title={w === "first" ? "⇧[" : w === "last" ? "⇧]" : undefined} onClick={() => p.onSelectPoint(jumpPoint(windows, w))}>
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
          {windows.length > 0 && <p className="hint">On the line = agrees · above or below = doesn't · faded = you've listened</p>}
          <p className="hint">[ ] next or previous spot · ⇧[ ⇧] first, last · Z span · B beats or waveform · Space play</p>
        </div>
        <div className="row sub-row">
          <Segmented<WaveMode> label="Show" dataSpace="audition" options={MODE_OPTIONS} value={p.mode} onChange={p.onMode} />
          <Segmented<Zoom> label="Span" dataSpace="audition" options={ZOOM_OPTIONS} value={p.zoom} onChange={p.onZoom} />
          <button type="button" className="btn ghost" data-space="audition" aria-pressed={p.loop} onClick={p.onLoop}>
            <span aria-hidden="true">⟲</span> Loop
          </button>
        </div>
        <div className="row actions">
          <button type="button" className="btn ghost" title="Reset my moves (⌥0)" disabled={!p.canReset} onClick={p.onReset}>
            Reset my moves
          </button>
          {p.lineUp && (
            <button type="button" className="btn ghost" title="Line up by hand (M)" disabled={p.lineUp.disabled} onClick={p.lineUp.onClick}>
              Line up by hand
            </button>
          )}
          {p.rerun && (
            <button type="button" className="btn ghost" disabled={p.rerun.disabled} onClick={p.rerun.onClick}>
              {p.rerun.busy ? "Starting…" : "Sync this recording again…"}
            </button>
          )}
        </div>
      </div>
    </Disclosure>
  );
}
