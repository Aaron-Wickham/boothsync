/**
 * One clip's own panel (/p/:id/clips/:clipId), beside its picture and its timeline, a summary row per setting:
 * Framing (open), its Cuts and its Motion (each its own ladder), Length, Video, Crowd sound, Loudness, Fade out,
 * Poster and Watermark; then the white Save clip (its upright video), with Add to queue and a Premiere file under it. What stops a save is said above the button. Its name and the way back are in ClipHead.
 */
import { presetName } from "../../lib/motionPresets";
import { useMotionPreset } from "../../lib/useMotionCatalogue";
import { useId, useState, type ReactNode } from "react";
import type { AnalysisData, Camera, Clip, EditNote, EditView, RoomSound } from "../../api/types";
import { beatsTo, tenths, type ClipEdge, type ClipSpanTimes } from "../../lib/clipHandles";
import {
  exportThisWhy,
  mmss,
  FADE_OUT_FLOOR,
} from "../../lib/clipsStep";
import { exportErrorText, fileName, secs } from "../../lib/exportPanel";
import { effectiveMotion, effectiveRate, inScope, type Level } from "../../lib/ladder";
import type { ClipsHook } from "../../lib/useClips";
import { Button } from "../../ui/Button";
import { Notice } from "../../ui/Notice";
import { Panel } from "../../ui/Panel";
import { Rows } from "../../ui/Rows";
import { Section, WarnValue } from "../../ui/Section";
import { Segmented, type RadioOption } from "../../ui/Segmented";
import { Why } from "../EditControls";
import { ClipsExportOutcome, useClipsExport } from "./ClipsExport";
import { useExportVideo } from "../../lib/useExportVideo";
import { queuedText, useRefetchWhenSaved, useRenders } from "../../lib/useRenders";
import { AllSettings } from "../AllSettings";
import { VideoSection } from "../VideoPresets";
import { WatermarkSection } from "../WatermarkSettings";
import { RenderStatus } from "../ExportPanelOut";
import { useRevealExport } from "../ExportRows";
import { ClipCrowdSection } from "./ClipCrowd";
import { savePoster } from "../../api/client";
import { PosterSection } from "../PosterSection";
import { SavedLine } from "../SavedLine";
import { useToast } from "../../ui/Toast";

type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;

/** The engine's notes a clip shows as notices: fresh cuts (the set had none there), a hand-set cut left outside. */
export const CLIP_NOTES = ["fresh_not_copied", "cut_dropped"];
/** Shown beside Re-cut this clip while the clip's edit is stale (Save clip waits for it, pointing at these words). */
export const STALE_TEXT = "Re-cut it first: the song map or sync changed.";

interface Props {
  projectId: string;
  /** the clip bank: the fade out, and which clips Export all takes */
  hook: ClipsHook;
  /** another panel on screen holds the accent: Save clip goes plain */
  quiet?: boolean;
  clip: Clip | null;
  /** the clip bank's state: a failed read shows the list's notice, never "gone" */
  status: "loading" | "ready" | "failed";
  /** the playhead now (master s), for the poster */
  now?: () => number;
  onRetryClips: () => void;
  /** the clip's own edit (null until it answers) and why it couldn't be read */
  view: EditView | null;
  loadFailed: boolean;
  onRetryEdit: () => void;
  /** the clip's span as its edit says (else as the bank says), its bars and the first drop inside */
  span: ClipSpanTimes | null;
  bars: number | null;
  dropT: number | null;
  /** the lengths it can be, in bars, its own among them (lib/clipHandles lengthChoices) */
  lengths: number[];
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
  rooms?: RoomSound[];
  /** the clip is playing, and what stops it when Hear starts: one sound at a time */
  setPlays?: boolean;
  onHear?: () => void;
  /** changes when what the full set's sound is made from does */
  soundVersion?: string;
}

/** "Every 4 beats" (at the whole clip, the rate its cuts run at: their median length) */
export function cutsLine(view: EditView, level: Level, data: Data): string {
  const l = inScope(level, "clip");
  const r = effectiveRate(l, view.settings, data);
  const median = view.edit ? Math.round(view.edit.stats.median_shot_beats) : null;
  if (l.kind === "set" && median) return `Every ${median === 1 ? "beat" : `${median} beats`}`;
  if (typeof r.beats === "number") return `Every ${r.beats} beats`;
  return r.beats === "ramp" && r.ramp ? `${r.ramp[0]} to ${r.ramp[1]} beats` : "Mixed";
}

/** "Club" (the preset's name; numbers that are none of them read "Custom") */
export function motionLine(view: EditView, level: Level, data: Data, preset?: string): string {
  const l = inScope(level, "clip");
  if (l.kind === "set" && preset) return preset;
  const r = effectiveMotion(l, view.effects, data, view.edit);
  return r.mixed ? "Mixed" : presetName(r.setting);
}

/** The fade out's presets (s); the engine takes 0 to 4 s in half seconds. */
export const FADE_OUT_PRESETS = [0, 1, 2, 3, 4];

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
    <Section title="Fade out" value={failed ? <WarnValue>Not changed</WarnValue> : fade ? secs(fade) : "Off"} tip="At the end of the clip">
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

/** The frame picked for the clip's cover, saved on its own or beside its video. */
function ClipPoster({ projectId, clip, span, hook, view, now, off }: { projectId: string; clip: Clip; span: ClipSpanTimes; hook: ClipsHook; view: EditView; now: () => number; off: boolean }) {
  const toast = useToast();
  const reveal = useRevealExport(projectId);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const save = async () => {
    setSaving(true);
    setSaved(null);
    try {
      setSaved((await savePoster(projectId, "both", clip.id)).path);
    } catch (e) {
      toast(exportErrorText(e).text);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <PosterSection projectId={projectId} clipId={clip.id} t={clip.poster_t ?? null} span={span} now={now} onPick={(t) => hook.setPoster(clip.id, t)} onSave={() => void save()} saving={saving} disabled={off} from={view} />
      {saved && <SavedLine name={fileName(saved)} onReveal={() => reveal(saved)} />}
    </>
  );
}

export function ClipPanel(p: Props) {
  const uid = useId();
  const exp = useClipsExport(p.projectId, p.hook);
  const toast = useToast();
  const renders = useRenders(p.projectId);
  const reveal = useRevealExport(p.projectId);
  useRefetchWhenSaved(renders, p.clip ? [p.clip.id] : [], p.hook.refetch);
  const { clip, view } = p;
  const video = useExportVideo(p.projectId, "clip", { from: clip ? `${clip.start}-${clip.end}` : undefined });
  const save = async (id: string) => {
    if (await video.settled()) await renders.start(id);
  };
  const addToQueue = async (id: string) => {
    if (!(await video.settled())) return;
    const got = await renders.queue(id);
    if (got === true || got === "waiting") toast(queuedText(got));
  };
  const [all, setAll] = useState(false);
  const motionPreset = useMotionPreset(view);
  let body: ReactNode;
  let foot: ReactNode;
  if (!clip) {
    body =
      p.status === "failed" ? (
        <Notice tone="error" action={{ label: "Try again", onClick: p.onRetryClips }}>
          Couldn't load clips.
        </Notice>
      ) : null; // read, and not there: the screen says so in place of all this
  } else {
    const span = p.span ?? clip;
    const edit = view?.edit ?? null;
    const stale = view?.status === "stale" && !!edit;
    const notes: EditNote[] = edit?.notes.filter((n) => CLIP_NOTES.includes(n.code)) ?? [];
    const off = !!p.blocked || !edit;
    const blockedId = p.blocked ? `${uid}-blocked` : undefined;
    // Save clip's reason, said once: the stale notice already says "Re-cut it first", and while the edit is
    // loading or being made the panel already says that, so the button points at those words; anything else is said under it
    const reason = exportThisWhy(clip, stale);
    const thisWhy = reason === STALE_TEXT && stale ? null : reason;
    const waitWhy = edit || p.blocked ? null : p.making ? `${uid}-making` : p.loadFailed ? `${uid}-loadfail` : p.failed ? `${uid}-failed` : `${uid}-loading`;
    const thisIds = [thisWhy ? `${uid}-this` : null, reason && !thisWhy ? `${uid}-stale` : null, waitWhy, blockedId].filter(Boolean).join(" ") || undefined;
    const bars = p.bars ?? clip.bars ?? null;
    body = (
      <>
        {p.blocked && <Why id={blockedId!}>{p.blocked}</Why>}
        {p.loadFailed && (
          <Notice tone="error" id={`${uid}-loadfail`} action={{ label: "Try again", onClick: p.onRetryEdit }}>
            Couldn't load this clip's cuts.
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
        <Rows first="Framing" storageKey="boothsync:clip:row">
          {edit && p.framing}
          {view && edit && p.data && (
            <>
              <Section title="Cuts" value={cutsLine(view, p.level, p.data)} lazy>
                {p.cuts}
              </Section>
              <Section title="Motion" value={motionLine(view, p.level, p.data, motionPreset?.name)} lazy>
                {p.motion}
              </Section>
            </>
          )}
          <Section title="Length" tip="Or drag the clip's ends on the timeline; [ and ] move them a bar" value={[bars !== null && `${bars} bars`, mmss(span.end - span.start)].filter(Boolean).join(" · ")}>
            {bars !== null ? (
              <div className="seg-unit">
                <Segmented
                  label="Length in bars"
                  value={bars}
                  disabled={off}
                  describedBy={blockedId}
                  options={p.lengths.map((n) => ({ value: n, label: String(n), title: `${n} bars` }))}
                  onChange={(n) => p.onLength("end", beatsTo(n, bars))}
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
          <VideoSection projectId={p.projectId} video={video} onAll={() => setAll(true)} tip="All your clips are saved this way." length={span.end - span.start} disabled={!!p.blocked} />
          {p.cameras && (
            <ClipCrowdSection projectId={p.projectId} clip={clip} cameras={p.cameras} rooms={p.rooms} hook={p.hook} roomCameraId={p.roomCameraId ?? null} off={!!p.blocked} blockedId={blockedId} setPlays={p.setPlays} onHear={p.onHear} soundVersion={p.soundVersion} />
          )}
          <FadeOut clip={clip} hook={p.hook} blockedId={blockedId} off={!!p.blocked} />
          {view && edit && !stale && p.now && <ClipPoster projectId={p.projectId} clip={clip} span={span} hook={p.hook} view={view} now={p.now} off={!!p.blocked} />}
          <WatermarkSection video={video} onAll={() => setAll(true)} disabled={!!p.blocked} />
        </Rows>
        {all && <AllSettings projectId={p.projectId} which="clip" name="All your clips" clipId={clip.id} length={span.end - span.start} start={p.now ? p.now() - span.start : undefined} video={video} renders={renders} onReveal={reveal} onClose={() => setAll(false)} disabled={!!p.blocked} />}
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
          className="export-go"
          variant={p.quiet ? "secondary" : "primary"}
          size="lg"
          busy={renders.state(clip.id).starting || renders.active(clip.id)}
          busyLabel="Saving…"
          disabled={!!reason || !edit || !!p.blocked}
          aria-describedby={thisIds}
          title={`A ${video.view ? `${video.view.made.w}×${video.view.made.h} ` : ""}video, from your original files`}
          onClick={() => void save(clip.id)}
        >
          Save clip
        </Button>
        <div className="btn-row">
          <Button busy={renders.state(clip.id).adding} busyLabel="Adding…" disabled={!!reason || !edit || !!p.blocked} aria-describedby={thisIds} title="Saves the clip as it is now, after the videos already in line" onClick={() => void addToQueue(clip.id)}>
            Add to queue
          </Button>
          <Button
            busy={exp.exporting === "some"}
            busyLabel="Exporting…"
            disabled={!!reason || !edit || !!p.blocked || !!exp.exporting}
            aria-describedby={thisIds}
            title="This clip as a Premiere file"
            onClick={() => void exp.run([clip.id])}
          >
            Premiere file
          </Button>
        </div>
      </>
    );
  }

  return (
    <Panel
      className="edit-panel clips-panel"
      title="This clip"
      label="Clip"
      icon="clips"
      foot={foot}
    >
      {body}
    </Panel>
  );
}
