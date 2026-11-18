/**
 * One clip open (/p/:id/clips/:clipId, spec §5.2, mockup P6ClipOpen): ‹ All clips, the clip's name and
 * "0:42 · 24 bars · drop at 0:03", its Length on the beat, and its own Cuts and Motion (the ladder, trimmed
 * for clips), and Framing. The fade out and Export this clip follow (a later task). Nothing here is amber:
 * the screen's one amber is Export this clip.
 */
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { AnalysisData, Clip, EditNote, EditView } from "../../api/types";
import { BEATS_PER_BAR, clipOpenLine, tenths, type ClipEdge, type ClipSpanTimes } from "../../lib/clipHandles";
import { energyWord } from "../../lib/editPanel";
import { effectiveMotion, effectiveRate, inScope, scopeWords, type Level } from "../../lib/ladder";
import { Notice } from "../../ui/Notice";
import { Why } from "../EditControls";

type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;

/** The engine's notes a clip shows as notices: fresh cuts (the set had none there), a hand-set cut left outside. */
export const CLIP_NOTES = ["fresh_not_copied", "cut_dropped"];
/** Shown beside Re-cut this clip while the clip's edit is stale (Export this clip waits for it). */
export const STALE_TEXT = "Re-cut it first: something in it changed.";

interface Props {
  projectId: string;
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

export function ClipPanel(p: Props) {
  const uid = useId();
  const [open, setOpen] = useState<"cuts" | "motion" | null>(null);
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
          {line && <span className="muted">{line}</span>}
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
          <Notice tone="error" action={{ label: "Try again", onClick: p.onRetryEdit }}>
            Couldn't load this clip's edit.
          </Notice>
        )}
        {p.making && !edit && <p className="muted" role="status">Making this clip's cuts from your full set…</p>}
        {p.failed && (
          <div className="notice error" role="alert">
            <div className="grow stack-tight">
              <p>{p.failed === "copy" ? "Couldn't make this clip's cuts." : "Couldn't re-cut this clip."}</p>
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
            <p className="grow">{STALE_TEXT}</p>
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
