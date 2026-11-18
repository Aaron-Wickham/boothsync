/**
 * One clip open (/p/:id/clips/:clipId, spec §5.2, mockup P6ClipOpen): ‹ All clips, the clip's name and
 * "0:42 · 24 bars · drop at 0:03", its Length on the beat, and its own Cuts and Motion (the ladder, trimmed
 * for clips), and Framing; then the fade out, the amber Export this clip (off with its reason shown while the clip
 * can't go) and a plain Export all clips (N), and what the export saved.
 */
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { AnalysisData, Camera, Clip, EditNote, EditView } from "../../api/types";
import { BEATS_PER_BAR, clipOpenLine, tenths, type ClipEdge, type ClipSpanTimes } from "../../lib/clipHandles";
import {
  exportableClips,
  exportThisWhy,
  FADE_OUT_CEIL,
  FADE_OUT_FLOOR,
  FADE_OUT_MAX_S,
  FADE_OUT_STEP_S,
  NOTHING_TO_EXPORT,
} from "../../lib/clipsStep";
import { energyWord } from "../../lib/editPanel";
import { secs } from "../../lib/exportPanel";
import { effectiveMotion, effectiveRate, inScope, scopeWords, type Level } from "../../lib/ladder";
import type { ClipsHook } from "../../lib/useClips";
import { Button } from "../../ui/Button";
import { Notice } from "../../ui/Notice";
import { Why } from "../EditControls";
import { ClipsExportOutcome, useClipsExport } from "./ClipsExport";
import { ClipCrowdSection } from "./ClipCrowd";

type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;

/** The engine's notes a clip shows as notices: fresh cuts (the set had none there), a hand-set cut left outside. */
export const CLIP_NOTES = ["fresh_not_copied", "cut_dropped"];
/** Shown beside Re-cut this clip while the clip's edit is stale (Export this clip waits for it, pointing at these words). */
export const STALE_TEXT = "Re-cut it first: something in it changed.";

interface Props {
  projectId: string;
  /** the clip bank: the fade out, and which clips Export all takes */
  hook: ClipsHook;
  /** another panel on screen holds the amber: Export this clip goes plain */
  quiet?: boolean;
  clip: Clip | null;
  /** the clip bank's state: a failed read shows the list's notice, never "gone" */
  status: "loading" | "ready" | "failed";
  onRetryClips: () => void;
  /** the clip's own edit (null until it answers) and why it couldn't be read */
  view: EditView | null;
  loadFailed: boolean;
  onRetryEdit: () => void;
  /** the clip's span as its edit says (else as the bank says), its bars and the first drop inside */
  span: ClipSpanTimes | null;
  bars: number | null;
  dropT: number | null;
  /** a Length button: one beat or bar, earlier (−) or later (+) */
  onLength: (edge: ClipEdge, dBeats: number) => void;
  /** "A Reel is 60 s at most" when a handle stopped at a limit */
  stopNote: string | null;
  /** why the clip's edit can't change now (the engine is away, the edit is blocked) */
  blocked: string | null;
  /** its first edit is being made (copied from the set) */
  making: boolean;
  onRecut: () => void;
  recutting: boolean;
  /** making its first edit or the re-cut failed, with the engine's words (under Details) */
  failed: "copy" | "recut" | null;
  failDetail: string | null;
  onRetry: () => void;
  /** the ladder's level, for the Cuts › and Motion › lines */
  level: Level;
  data: Data | null;
  /** the clip's Cuts and Motion ladders (CutsPanel / MotionPanel with scope "clip") */
  cuts: ReactNode;
  motion: ReactNode;
  /** the Framing section for the camera on screen (or the cut picked) */
  framing?: ReactNode;
  /** the project's cameras and the full set's room camera, for the Crowd sound section */
  cameras?: Camera[];
  roomCameraId?: string | null;
}

/** where a ladder line says its value comes from, in the clip's words ("whole clip" for the set, a section type or a song) */
const fromIn = (text: string, data: Data) => /· from ([^·]+?)(?: · |$)/.exec(scopeWords(text, "clip", data))?.[1] ?? null;

/** "every 4 beats · Faster · from whole clip" (at the whole clip, the rate its cuts run at: their median length) */
export function cutsLine(view: EditView, level: Level, data: Data): string {
  const l = inScope(level, "clip");
  const r = effectiveRate(l, view.settings, data);
  const median = view.edit ? Math.round(view.edit.stats.median_shot_beats) : null;
  const rate =
    l.kind === "set" && median
      ? `every ${median} beats`
      : typeof r.beats === "number"
        ? `every ${r.beats} beats`
        : r.beats === "ramp" && r.ramp
          ? `speed up ${r.ramp[0]} → ${r.ramp[1]}`
          : "mixed";
  const from = l.kind === "cut" ? "this cut" : l.kind === "set" ? "whole clip" : fromIn(r.text, data);
  return [rate, energyWord(view.settings.energy), from && (from === "this cut" ? from : `from ${from}`)].filter(Boolean).join(" · ");
}

/** "on · strength 50 · from whole clip" */
export function motionLine(view: EditView, level: Level, data: Data): string {
  const l = inScope(level, "clip");
  const r = effectiveMotion(l, view.effects, data, view.edit);
  if (r.mixed) return "mixed";
  const what = r.setting.on ? `on · strength ${r.setting.intensity}` : "off";
  const from = l.kind === "set" ? "whole clip" : r.source === "cut" ? null : fromIn(r.text, data);
  return [what, r.source === "cut" ? "this cut" : from ? `from ${from}` : null].filter(Boolean).join(" · ");
}

const STEPS: { d: number; label: string; name: string }[] = [
  { d: -BEATS_PER_BAR, label: "− bar", name: "1 bar earlier" },
  { d: -1, label: "− beat", name: "1 beat earlier" },
  { d: 1, label: "+ beat", name: "1 beat later" },
  { d: BEATS_PER_BAR, label: "+ bar", name: "1 bar later" },
];

/** "Fade out at the end": − value + in half seconds, 0 to 4 s, each a clips op (one undo step). */
function FadeOut({ clip, hook, blockedId, off }: { clip: Clip; hook: ClipsHook; blockedId?: string; off: boolean }) {
  const uid = useId();
  const [failed, setFailed] = useState(false);
  const fade = clip.fade_out_s;
  const floor = fade <= 1e-6;
  const ceil = fade >= FADE_OUT_MAX_S - 1e-6;
  const step = async (d: number) => {
    setFailed(false);
    const to = Math.min(FADE_OUT_MAX_S, Math.max(0, Math.round((fade + d) / FADE_OUT_STEP_S) * FADE_OUT_STEP_S));
    if (!(await hook.setFadeOut(clip.id, to))) setFailed(true);
  };
  const why = (stopped: boolean, id: string) => [stopped ? id : null, blockedId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="stack-tight clip-section clip-fade" role="group" aria-label="Fade out at the end">
      <div className="row">
        <span className="strong grow">Fade out at the end</span>
        <button type="button" className="btn icon-btn export-step" aria-label="Half a second shorter" disabled={off || floor} aria-describedby={why(floor, `${uid}-floor`)} onClick={() => void step(-FADE_OUT_STEP_S)}>
          −
        </button>
        <span className="mono export-value">{secs(fade)}</span>
        <button type="button" className="btn icon-btn export-step" aria-label="Half a second longer" disabled={off || ceil} aria-describedby={why(ceil, `${uid}-ceil`)} onClick={() => void step(FADE_OUT_STEP_S)}>
          +
        </button>
      </div>
      {floor && <Why id={`${uid}-floor`}>{FADE_OUT_FLOOR}</Why>}
      {ceil && <Why id={`${uid}-ceil`}>{FADE_OUT_CEIL}</Why>}
      {failed && (
        <p className="save-state danger-text" role="alert">
          Couldn't change the fade out. Try again.
        </p>
      )}
    </div>
  );
}

export function ClipPanel(p: Props) {
  const uid = useId();
  const [open, setOpen] = useState<"cuts" | "motion" | null>(null);
  const exp = useClipsExport(p.projectId, p.hook);
  const { clip, view } = p;
  const back = (
    <Link className="next-step-link" to={`/p/${p.projectId}/clips`} aria-keyshortcuts="Escape">
      ‹ All clips
    </Link>
  );

  let body: ReactNode;
  if (!clip) {
    body =
      p.status === "failed" ? (
        <div className="notice error">
          <p className="grow">Couldn't load clips.</p>
          <button type="button" className="btn" onClick={p.onRetryClips}>
            Try again
          </button>
        </div>
      ) : p.status === "ready" ? (
        <p className="muted">This clip is gone. It may have been deleted.</p>
      ) : null;
  } else {
    const span = p.span ?? clip;
    const edit = view?.edit ?? null;
    const stale = view?.status === "stale" && !!edit;
    const notes: EditNote[] = edit?.notes.filter((n) => CLIP_NOTES.includes(n.code)) ?? [];
    const off = !!p.blocked || !edit;
    const blockedId = p.blocked ? `${uid}-blocked` : undefined;
    // Export this clip's reason, said once: the stale notice already says "Re-cut it first", and while the edit is
    // loading or being made the panel already says that, so the button points at those words; anything else is said under it
    const reason = exportThisWhy(clip, stale);
    const thisWhy = reason === STALE_TEXT && stale ? null : reason;
    const waitWhy = edit || p.blocked ? null : p.making ? `${uid}-making` : p.loadFailed ? `${uid}-loadfail` : p.failed ? `${uid}-failed` : `${uid}-loading`;
    const thisIds = [thisWhy ? `${uid}-this` : null, reason && !thisWhy ? `${uid}-stale` : null, waitWhy, blockedId].filter(Boolean).join(" ") || undefined;
    const goes = exportableClips(p.hook.clips).length;
    const row = (edge: ClipEdge) => {
      const name = edge === "start" ? "Start" : "End";
      return (
        <div className="row clip-length-row" role="group" aria-label={name}>
          <span className="muted clip-length-name">{name}</span>
          {STEPS.slice(0, 2).map((s) => (
            <button key={s.d} type="button" className="btn sm" aria-label={`${name} ${s.name}`} disabled={off} aria-describedby={blockedId} onClick={() => p.onLength(edge, s.d)}>
              {s.label}
            </button>
          ))}
          <span className="mono clip-length-time">{tenths(edge === "start" ? span.start : span.end)}</span>
          {STEPS.slice(2).map((s) => (
            <button key={s.d} type="button" className="btn sm" aria-label={`${name} ${s.name}`} disabled={off} aria-describedby={blockedId} onClick={() => p.onLength(edge, s.d)}>
              {s.label}
            </button>
          ))}
        </div>
      );
    };
    const section = (which: "cuts" | "motion", title: string, line: string | null, ladder: ReactNode) => (
      <div className="stack-tight">
        <button type="button" className="btn ghost clip-ladder-toggle" aria-expanded={open === which} aria-controls={`${uid}-${which}`} onClick={() => setOpen((o) => (o === which ? null : which))}>
          <span className="strong">{`${title} ${open === which ? "‹" : "›"}`}</span>
          {line && (
            <>
              {" "}
              <span className="muted">{line}</span>
            </>
          )}
        </button>
        {open === which && <div id={`${uid}-${which}`}>{ladder}</div>}
      </div>
    );
    body = (
      <>
        <div className="stack-tight">
          <h2 className="side-title" tabIndex={-1}>
            {clip.name}
          </h2>
          <p className="muted mono-times">{clipOpenLine(span, p.bars ?? clip.bars, p.dropT)}</p>
        </div>
        {p.blocked && <Why id={blockedId!}>{p.blocked}</Why>}
        {p.loadFailed && (
          <Notice tone="error" id={`${uid}-loadfail`} action={{ label: "Try again", onClick: p.onRetryEdit }}>
            Couldn't load this clip's edit.
          </Notice>
        )}
        {p.making && !edit && (
          <p id={`${uid}-making`} className="muted" role="status">
            Making this clip's cuts from your full set…
          </p>
        )}
        {p.failed && (
          <div className="notice error" role="alert">
            <div className="grow stack-tight">
              <p id={`${uid}-failed`}>{p.failed === "copy" ? "Couldn't make this clip's cuts." : "Couldn't re-cut this clip."}</p>
              {p.failDetail && (
                <details className="reason-why warn-more">
                  <summary>Details</summary>
                  <pre className="mono">{p.failDetail}</pre>
                </details>
              )}
            </div>
            <button type="button" className="btn" disabled={!!p.blocked || p.making || p.recutting} aria-describedby={blockedId} onClick={p.onRetry}>
              Try again
            </button>
          </div>
        )}
        {stale && (
          <div className="notice warning">
            <p id={`${uid}-stale`} className="grow">
              {STALE_TEXT}
            </p>
            <button type="button" className="btn" disabled={!!p.blocked || p.recutting} aria-describedby={blockedId} onClick={p.onRecut}>
              {p.recutting ? "Re-cutting…" : "Re-cut this clip"}
            </button>
          </div>
        )}
        {notes.map((n) => (
          <Notice key={`${n.code}:${n.text}`} tone="info">
            {n.text}
          </Notice>
        ))}
        <div className="stack-tight clip-section">
          <h3 className="side-sub">Length</h3>
          {row("start")}
          {row("end")}
          {p.stopNote && (
            <p className="muted help" role="status">
              {p.stopNote}
            </p>
          )}
        </div>
        {view && edit && p.data && (
          <div className="stack-tight clip-section">
            {section("cuts", "Cuts", cutsLine(view, p.level, p.data), p.cuts)}
            {section("motion", "Motion", motionLine(view, p.level, p.data), p.motion)}
          </div>
        )}
        {edit && p.framing}
        <FadeOut clip={clip} hook={p.hook} blockedId={blockedId} off={!!p.blocked} />
        {p.cameras && (
          <ClipCrowdSection projectId={p.projectId} clip={clip} cameras={p.cameras} hook={p.hook} roomCameraId={p.roomCameraId ?? null} off={!!p.blocked} blockedId={blockedId} />
        )}
        <div className="export-foot clips-foot clip-export stack-tight">
          <ClipsExportOutcome projectId={p.projectId} exp={exp} />
          {thisWhy && <Why id={`${uid}-this`}>{thisWhy}</Why>}
          {waitWhy === `${uid}-loading` && <Why id={waitWhy}>Loading this clip's cuts…</Why>}
          <Button
            variant={p.quiet ? "secondary" : "primary"}
            size="lg"
            className="export-go"
            busy={exp.exporting === "some"}
            busyLabel="Exporting…"
            disabled={!!reason || !edit || !!p.blocked || !!exp.exporting}
            aria-describedby={thisIds}
            onClick={() => void exp.run([clip.id])}
          >
            Export this clip
          </Button>
          {!goes && <Why id={`${uid}-none`}>{NOTHING_TO_EXPORT}</Why>}
          <Button
            busy={exp.exporting === "all"}
            busyLabel="Exporting…"
            disabled={!goes || !!p.blocked || !!exp.exporting}
            aria-describedby={[goes ? null : `${uid}-none`, blockedId].filter(Boolean).join(" ") || undefined}
            onClick={() => void exp.run("all")}
          >
            {`Export all clips (${goes})`}
          </Button>
        </div>
      </>
    );
  }

  return (
    <section className="panel edit-panel clips-panel clip-open-panel" aria-label="Clip">
      <div className="panel-head">{back}</div>
      <div className="panel-body stack">{body}</div>
    </section>
  );
}
