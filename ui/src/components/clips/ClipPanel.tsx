/**
 * One clip open (/p/:id/clips/:clipId, spec §5.2, mockup P6ClipOpen): ‹ All clips, the clip's name and
 * "0:42 · 24 bars · drop at 0:03", its Length on the beat, and its own Cuts and Motion (the ladder, trimmed
 * for clips), and Framing; then the fade out, the accent Export this clip (off with its reason shown while the clip
 * can't go) and a plain Export all clips (N), and what the export saved.
 */
import { presetName } from "../../lib/motionPresets";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { AnalysisData, Camera, Clip, EditNote, EditView } from "../../api/types";
import { BEATS_PER_BAR, tenths, type ClipEdge, type ClipSpanTimes } from "../../lib/clipHandles";
import {
  exportThisWhy,
  mmss,
  FADE_OUT_FLOOR,
} from "../../lib/clipsStep";
import { secs } from "../../lib/exportPanel";
import { effectiveMotion, effectiveRate, inScope, type Level } from "../../lib/ladder";
import type { ClipsHook } from "../../lib/useClips";
import { Button, IconButton } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { clipAutoName, RenameField } from "../ClipList";
import { Notice } from "../../ui/Notice";
import { Disclosure, Panel } from "../../ui/Panel";
import { Section } from "../../ui/Section";
import { Segmented, type RadioOption } from "../../ui/Segmented";
import { Why } from "../EditControls";
import { ClipsExportOutcome, useClipsExport } from "./ClipsExport";
import { useRenders } from "../../lib/useRenders";
import { RenderStatus } from "../ExportPanelOut";
import { useRevealExport } from "../ExportPanel";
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
  /** another panel on screen holds the accent: Export this clip goes plain */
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

/** "Every 4 beats" (at the whole clip, the rate its cuts run at: their median length) */
export function cutsLine(view: EditView, level: Level, data: Data): string {
  const l = inScope(level, "clip");
  const r = effectiveRate(l, view.settings, data);
  const median = view.edit ? Math.round(view.edit.stats.median_shot_beats) : null;
  if (l.kind === "set" && median) return `Every ${median} beats`;
  if (typeof r.beats === "number") return `Every ${r.beats} beats`;
  return r.beats === "ramp" && r.ramp ? `${r.ramp[0]} to ${r.ramp[1]} beats` : "Mixed";
}

/** "Medium" (the preset's word; a strength that is none of them reads "Custom") */
export function motionLine(view: EditView, level: Level, data: Data): string {
  const l = inScope(level, "clip");
  const r = effectiveMotion(l, view.effects, data, view.edit);
  return r.mixed ? "Mixed" : presetName(r.setting);
}

/** the Length choices, in bars (the current length joins them when it is none of these) */
const LENGTH_BARS = [8, 12, 16, 24];


/** The fade out's presets (s); the engine takes 0 to 4 s in half seconds. */
const FADE_OUT_PRESETS = [0, 1, 2, 3, 4];

/** "Fade out at the end": Off, 1–4 s (and a half-second value in use), each a clips op (one undo step). */
function FadeOut({ clip, hook, blockedId, off }: { clip: Clip; hook: ClipsHook; blockedId?: string; off: boolean }) {
  const [failed, setFailed] = useState(false);
  const fade = Math.round(clip.fade_out_s * 2) / 2;
  const choose = async (to: number) => {
    setFailed(false);
    if (!(await hook.setFadeOut(clip.id, to))) setFailed(true);
  };
  const values = [...new Set([...FADE_OUT_PRESETS, fade])].sort((x, y) => x - y);
  const options: RadioOption<number>[] = values.map((v) => (v === 0 ? { value: 0, label: "Off", title: FADE_OUT_FLOOR } : { value: v, label: secs(v) }));
  return (
    <Section title="Fade out" tip="At the end of the clip">
        <Segmented
          label="Fade out length"
          options={options}
          value={fade}
          onChange={(v) => {
            if (v !== fade) void choose(v);
          }}
          disabled={off}
          describedBy={blockedId}
        />
      {failed && (
        <p className="save-state danger-text" role="alert">
          Couldn't change the fade out. Try again.
        </p>
      )}
    </Section>
  );
}

export function ClipPanel(p: Props) {
  const uid = useId();
  const [open, setOpen] = useState<"cuts" | "motion" | null>(null);
  const exp = useClipsExport(p.projectId, p.hook);
  const renders = useRenders(p.projectId);
  const reveal = useRevealExport(p.projectId);
  const { clip, view } = p;
  // the clip's name is renamed here, in its own panel (the pencil beside it); focus goes back to the pencil after
  const [renaming, setRenaming] = useState(false);
  const renameBtn = useRef<HTMLButtonElement>(null);
  const refocusRename = useRef(false);
  useEffect(() => {
    if (renaming || !refocusRename.current) return;
    refocusRename.current = false;
    renameBtn.current?.focus();
  }, [renaming]);
  const clipId = clip?.id;
  useEffect(() => setRenaming(false), [clipId]);
  const back = (
    <Link className="btn ghost sm panel-back" to={`/p/${p.projectId}/clips`} aria-keyshortcuts="Escape">
      <Icon name="chevronLeft" />
      All clips
    </Link>
  );

  let body: ReactNode;
  let foot: ReactNode;
  if (!clip) {
    body =
      p.status === "failed" ? (
        <Notice tone="error" action={{ label: "Try again", onClick: p.onRetryClips }}>
          Couldn't load clips.
        </Notice>
      ) : p.status === "ready" ? (
        <p className="t-label">This clip is gone. It may have been deleted.</p>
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
    const bars = p.bars ?? clip.bars ?? null;
    const section = (which: "cuts" | "motion", title: string, line: string, ladder: ReactNode) => (
      <Disclosure title={title} summary={line} open={open === which} onOpenChange={(o) => setOpen(o ? which : null)}>
        {open === which && ladder}
      </Disclosure>
    );
    body = (
      <>
        {renaming && (
          <RenameField
            clip={clip}
            autoName={clipAutoName(clip)}
            hook={p.hook}
            onDone={() => {
              setRenaming(false);
              refocusRename.current = true;
            }}
          />
        )}
        {p.blocked && <Why id={blockedId!}>{p.blocked}</Why>}
        {p.loadFailed && (
          <Notice tone="error" id={`${uid}-loadfail`} action={{ label: "Try again", onClick: p.onRetryEdit }}>
            Couldn't load this clip's edit.
          </Notice>
        )}
        {p.making && !edit && (
          <p id={`${uid}-making`} className="t-label" role="status">
            Making this clip's cuts from your full set…
          </p>
        )}
        {p.failed && (
          <div className="notice error" role="alert">
            <div className="grow group">
              <p id={`${uid}-failed`}>{p.failed === "copy" ? "Couldn't make this clip's cuts." : "Couldn't re-cut this clip."}</p>
              {p.failDetail && (
                <details className="reason-why warn-more">
                  <summary>Details</summary>
                  <pre className="mono">{p.failDetail}</pre>
                </details>
              )}
            </div>
            <Button disabled={!!p.blocked || p.making || p.recutting} aria-describedby={blockedId} onClick={p.onRetry}>
              Try again
            </Button>
          </div>
        )}
        {stale && (
          <div className="notice warning">
            <p id={`${uid}-stale`} className="grow">
              {STALE_TEXT}
            </p>
            <Button disabled={!!p.blocked || p.recutting} aria-describedby={blockedId} onClick={p.onRecut}>
              {p.recutting ? "Re-cutting…" : "Re-cut this clip"}
            </Button>
          </div>
        )}
        {notes.map((n) => (
          <Notice key={`${n.code}:${n.text}`} tone="info">
            {n.text}
          </Notice>
        ))}
        <Section title="Length" tip="Or drag the clip's ends on the timeline; [ and ] move them a bar" action={<span className="t-data">{mmss(span.end - span.start)}</span>}>
          {bars !== null ? (
            <div className="seg-unit">
              <Segmented
                label="Length in bars"
                value={bars}
                disabled={off}
                describedBy={blockedId}
                options={[...new Set([...LENGTH_BARS, bars])].sort((x, y) => x - y).map((n) => ({ value: n, label: String(n), title: `${n} bars` }))}
                onChange={(n) => p.onLength("end", (n - bars) * BEATS_PER_BAR)}
              />
              <span className="t-label">bars</span>
            </div>
          ) : (
            <p className="t-data">{`${tenths(span.start)} – ${tenths(span.end)}`}</p>
          )}
          {p.stopNote && (
            <p className="t-caption" role="status">
              {p.stopNote}
            </p>
          )}
        </Section>
        {view && edit && p.data && (
          <div className="clip-ladders">
            {section("cuts", "Cuts", cutsLine(view, p.level, p.data), p.cuts)}
            {section("motion", "Motion", motionLine(view, p.level, p.data), p.motion)}
          </div>
        )}
        {edit && p.framing}
        <FadeOut clip={clip} hook={p.hook} blockedId={blockedId} off={!!p.blocked} />
        {p.cameras && (
          <ClipCrowdSection projectId={p.projectId} clip={clip} cameras={p.cameras} hook={p.hook} roomCameraId={p.roomCameraId ?? null} off={!!p.blocked} blockedId={blockedId} />
        )}
      </>
    );
    foot = (
      <>
        <div className="export-foot-info group">
          <ClipsExportOutcome projectId={p.projectId} exp={exp} crowdOn={p.hook.crowd.level !== "off"} />
          <RenderStatus projectId={p.projectId} state={renders.state(clip.id)} onCancel={() => renders.cancel(clip.id)} onReveal={reveal} />
          {thisWhy && <Why id={`${uid}-this`}>{thisWhy}</Why>}
          {waitWhy === `${uid}-loading` && <Why id={waitWhy}>Loading this clip's cuts…</Why>}
        </div>
        <Button
          variant={p.quiet ? "secondary" : "primary"}
          size="lg"
          busy={exp.exporting === "some"}
          busyLabel="Exporting…"
          disabled={!!reason || !edit || !!p.blocked || !!exp.exporting}
          aria-describedby={thisIds}
          onClick={() => void exp.run([clip.id])}
        >
          Export this clip
        </Button>
        <Button
          busy={renders.state(clip.id).starting || renders.active(clip.id)}
          busyLabel="Rendering…"
          disabled={!!reason || !edit || !!p.blocked}
          aria-describedby={thisIds}
          title="This clip as a 1080×1920 MP4, from your original files"
          onClick={() => void renders.start(clip.id)}
        >
          Save as MP4
        </Button>
      </>
    );
  }

  return (
    <Panel
      className="edit-panel clips-panel"
      title={clip?.name ?? "Clip"}
      label="Clip"
      icon="clips"
      actions={
        clip && (
          <IconButton ref={renameBtn} label="Rename this clip" disabled={!!p.blocked || renaming} aria-describedby={p.blocked ? `${uid}-blocked` : undefined} onClick={() => setRenaming(true)}>
            <Icon name="rename" />
          </IconButton>
        )
      }
      foot={foot}
    >
      {back}
      {body}
    </Panel>
  );
}
