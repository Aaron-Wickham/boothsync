/**
 * The Motion panel's levels (Phase 4c): the whole set, a section type, a song, a section, a range and
 * one cut. Each shows Motion on/off, its strength, the zoom line and where the value comes from, with
 * ↺ Reset where the level has its own. A change with more specific Motion beneath it asks first
 * (cuts/Ask, Review Focus 3); a cut's own Motion locks it (Review Focus 4).
 */
import { useId, type ReactNode } from "react";
import { PART_KINDS } from "../../api/types";
import type { AnalysisData, Edit, EditRange, EditView, EffectSetting, EffectSettings, PartKind, Shot } from "../../api/types";
import { plural } from "../../lib/editPanel";
import { cutLabel, effectiveMotion, kindName, kindPlural, motionBeneath, rangeTargets, sectionName, type Level, type MotionResult } from "../../lib/ladder";
import { motionQuestion } from "../../lib/motionEdit";
import { fmtRange, kindWord, partSong, songName } from "../../lib/songMap";
import { shotsIn, type EditActions } from "../../lib/useEditActions";
import type { SaveDefaults } from "../../lib/useSaveDefaults";
import { Why } from "../EditControls";
import { Asked, type Asker } from "../cuts/Ask";
import { Refused, Source, useLadderScope } from "../cuts/controls";
import { Info, MotionControl, PreviewSwitch } from "./controls";

type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;

/** What every level reads. */
export interface MotionCtx {
  view: EditView;
  fx: EffectSettings;
  data: Data;
  /** null: no edit yet (only the whole set shows, disabled) */
  edit: Edit | null;
  shots: Shot[];
  actions: EditActions;
  asker: Asker;
  /** the controls can't change anything now (no edit, the engine is away, the edit is blocked) */
  disabled: boolean;
  /** the visible reason they can't */
  describedBy?: string;
  onLevel: (l: Level) => void;
}

const KIND_ORDER: PartKind[] = PART_KINDS;
const EPS = 1e-6;
const span = (x: { start: number; end: number }): EditRange => ({ start: x.start, end: x.end });
const words = (s: EffectSetting) => (s.on ? `Motion ${s.intensity}` : "Motion off");
const ASK_ID = "motion";

/** The level's result, as `effectiveMotion` reads it now. */
const resultAt = (c: MotionCtx, level: Level) => effectiveMotion(level, c.fx, c.data, c.edit);

const questionAt = (c: MotionCtx, level: Level) => motionQuestion(motionBeneath(level, c.fx, c.data, c.edit), level);

/** Send `next` at once when nothing more specific is beneath `level`; otherwise hold it and ask. */
function askAt(c: MotionCtx, level: Level, next: EffectSetting, send: (cover: boolean) => void) {
  c.asker.ask({ id: ASK_ID, value: next, preview: words(next), question: questionAt(c, level), send });
}

/**
 * A pending arrow-key strength flushed after its level went (no blur): there is no level left to ask
 * on, so it is sent only when nothing is beneath; otherwise it is dropped, and said.
 */
function flushAt(c: MotionCtx, level: Level, send: (cover: boolean) => void) {
  if (questionAt(c, level)) c.actions.say("Motion change cancelled.");
  else send(false);
}

/** The switch and strength (with the pending value while it is asked about), the zoom line and the source line. */
function LevelControl({ c, r, label, onChange, onFlush, source }: { c: MotionCtx; r: MotionResult; label?: string; onChange: (next: EffectSetting) => void; onFlush?: (next: EffectSetting) => void; source?: ReactNode }) {
  const shown = c.asker.shown<EffectSetting>(ASK_ID, r.setting);
  return (
    <Asked id={ASK_ID} asker={c.asker}>
      <MotionControl label={label} setting={shown} zoom={r.zoom} onChange={onChange} onFlush={onFlush} disabled={c.disabled} describedBy={c.describedBy} actions={c.actions}>
        {source}
      </MotionControl>
    </Asked>
  );
}

/** A level whose change asks first when more specific Motion is beneath it. */
function AskedControl({ c, r, level, send, source }: { c: MotionCtx; r: MotionResult; level: Level; send: (next: EffectSetting, cover: boolean) => void; source?: ReactNode }) {
  return (
    <LevelControl
      c={c}
      r={r}
      onChange={(next) => askAt(c, level, next, (cover) => send(next, cover))}
      onFlush={(next) => flushAt(c, level, (cover) => send(next, cover))}
      source={source}
    />
  );
}

/** "All drops · zoom in 6%", "All builds · Motion off · custom" */
function kindRowText(k: PartKind, c: MotionCtx): string {
  const r = resultAt(c, { kind: "kind", part: k });
  const z = r.zoom.startsWith("Zoom") ? `z${r.zoom.slice(1)}` : r.zoom;
  return `${kindName(k)} · ${z}${c.fx.kinds[k] ? " · custom" : ""}`;
}

// ---- whole set ----------------------------------------------------------------------------------------

export function SetLevel({ c, defaults, engineDown, noEdit }: { c: MotionCtx; defaults: SaveDefaults; engineDown: boolean; noEdit?: ReactNode }) {
  const uid = useId();
  const level: Level = { kind: "set" };
  const r = resultAt(c, level);
  // a clip's ladder has no section type level, and its settings are its own (not what new projects start from)
  const clip = useLadderScope() === "clip";
  const kinds = c.edit && !clip ? KIND_ORDER.filter((k) => c.data.parts.some((p) => p.kind === k)) : [];
  const stale = c.view.status === "stale" && !!c.edit && !clip;
  return (
    <div className="stack cuts-level motion-level">
      <AskedControl c={c} r={r} level={level} send={(next, cover) => c.actions.motionSet(next, cover)} />
      {noEdit}
      {stale && <Info>Motion already follows the song map. Cuts update when you click Update edit.</Info>}
      {kinds.length > 0 && (
        <div className="stack-tight">
          <h3 className="side-sub" id={`${uid}-types`}>
            Section types
          </h3>
          <ul className="rows kind-list" aria-labelledby={`${uid}-types`}>
            {kinds.map((k) => (
              <li key={k}>
                <button type="button" className="btn ghost kind-row" onClick={() => c.onLevel({ kind: "kind", part: k })}>
                  {kindRowText(k, c)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <PreviewSwitch actions={c.actions} />
      {!clip && (
        <div className="stack-tight">
          <button type="button" className="btn ghost" disabled={engineDown || defaults.state === "saving"} aria-describedby={`${uid}-defaults`} onClick={defaults.save}>
            Use these settings for new projects
          </button>
          <p id={`${uid}-defaults`} className="muted help">
            {defaults.state === "saved" ? "Saved for new projects." : "Saves Energy and effects. The camera mix stays with this project."}
          </p>
          {defaults.state === "failed" && (
            <p className="save-state danger-text">
              Not saved.{" "}
              <button type="button" className="btn ghost inline-btn danger-text" onClick={defaults.save}>
                Try again
              </button>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ---- a section type -----------------------------------------------------------------------------------

export function KindLevel({ c, kind }: { c: MotionCtx; kind: PartKind }) {
  const level: Level = { kind: "kind", part: kind };
  const r = resultAt(c, level);
  const parts = c.data.parts.filter((p) => p.kind === kind);
  const inKind = c.shots.filter((x) => parts.some((p) => x.end > p.start + EPS && x.start < p.end - EPS));
  const one = kindWord(kind).toLowerCase();
  return (
    <div className="stack cuts-level motion-level">
      <div className="stack-tight">
        <h3 className="cuts-title">{kindName(kind)}</h3>
        <p className="muted">{`${parts.length === 1 ? `1 ${one}` : `${parts.length} ${kindPlural(kind)}`} · ${plural(inKind.length, "cut")}. Changes here apply to every ${one}.`}</p>
      </div>
      <AskedControl
        c={c}
        r={r}
        level={level}
        send={(next, cover) => c.actions.motionKind(kind, next, cover)}
        source={<Source text={r.text} note={r.note} onReset={() => c.actions.motionKind(kind, null)} disabled={c.disabled} describedBy={c.describedBy} />}
      />
      <p className="muted help">{`Click a single ${one} or cut to change just that one.`}</p>
    </div>
  );
}

// ---- a song -------------------------------------------------------------------------------------------

export function SongLevel({ c, songId }: { c: MotionCtx; songId: string }) {
  const i = c.data.songs.findIndex((x) => x.id === songId);
  const song = c.data.songs[i];
  if (!song) return null;
  const level: Level = { kind: "song", songId };
  const r = resultAt(c, level);
  const parts = c.data.parts.filter((p) => partSong(c.data as AnalysisData, p)?.song.id === songId);
  const inSong = shotsIn(c.shots, span(song));
  return (
    <div className="stack cuts-level motion-level">
      <h3 className="cuts-title">{`${songName(song, i)} · ${plural(parts.length, "section")} · ${plural(inSong.length, "cut")}`}</h3>
      <AskedControl
        c={c}
        r={r}
        level={level}
        send={(next, cover) => c.actions.motionSong(songId, next, cover)}
        source={<Source text={r.text} onReset={() => c.actions.motionSong(songId, null)} disabled={c.disabled} describedBy={c.describedBy} />}
      />
    </div>
  );
}

// ---- a section ----------------------------------------------------------------------------------------

export function SectionLevel({ c, partId }: { c: MotionCtx; partId: string }) {
  const p = c.data.parts.find((x) => x.id === partId);
  if (!p) return null;
  const level: Level = { kind: "section", partId };
  const r = resultAt(c, level);
  const range = span(p);
  return (
    <div className="stack cuts-level motion-level">
      <h3 className="cuts-title">{sectionName(p, c.data, true)}</h3>
      <AskedControl
        c={c}
        r={r}
        level={level}
        send={(next, cover) => c.actions.motionSections([range], () => next, cover)}
        source={<Source text={r.text} onReset={() => c.actions.motionSections([range], () => null)} disabled={c.disabled} describedBy={c.describedBy} />}
      />
    </div>
  );
}

// ---- a range ------------------------------------------------------------------------------------------

/** Several cuts' Motion: theirs when every one reads the same, else Mixed. */
function cutsResult(c: MotionCtx, cuts: Shot[]): MotionResult {
  const all = cuts.map((s) => resultAt(c, { kind: "cut", t: s.start }));
  const first = all[0];
  return all.every((x) => x.text === first.text) ? first : { ...first, zoom: "Mixed", text: "Mixed", mixed: true };
}

/**
 * A range writes to every section it covers; a range inside one section (not the whole of it) writes
 * to its cuts, which lock. A switch keeps each one's own strength; a strength goes to all of them.
 */
export function RangeLevel({ c, range }: { c: MotionCtx; range: EditRange }) {
  const level: Level = { kind: "range", start: range.start, end: range.end };
  const parts = rangeTargets(range, c.data);
  const inRange = shotsIn(c.shots, range);
  const whole = parts.length === 1 && range.start <= parts[0].start + EPS && range.end >= parts[0].end - EPS;
  const onCuts = parts.length <= 1 && !whole && inRange.length > 0;
  if (onCuts) {
    const r = cutsResult(c, inRange);
    const shownAt = (s: Shot) => resultAt(c, { kind: "cut", t: s.start }).setting;
    return (
      <div className="stack cuts-level motion-level">
        <h3 className="cuts-title">{`Applies to ${plural(inRange.length, "cut")}`}</h3>
        <LevelControl
          c={c}
          r={r}
          onChange={(next) => c.actions.motionCuts(inRange, (s) => (next.on !== r.setting.on ? { ...shownAt(s), on: next.on } : next))}
          source={r.mixed ? undefined : <Source text={r.text} />}
        />
        <p className="muted help">Changing Motion locks these cuts.</p>
      </div>
    );
  }
  if (parts.length === 0)
    return (
      <div className="stack cuts-level motion-level">
        <p className="muted">Nothing to change here.</p>
      </div>
    );
  const r = resultAt(c, level);
  const shownAt = (p: EditRange) => {
    const part = parts.find((x) => Math.abs(x.start - p.start) < EPS);
    return part ? resultAt(c, { kind: "section", partId: part.id }).setting : r.setting;
  };
  return (
    <div className="stack cuts-level motion-level">
      <h3 className="cuts-title">{`Applies to ${plural(parts.length, "section")}`}</h3>
      <AskedControl
        c={c}
        r={r}
        level={level}
        send={(next, cover) => c.actions.motionSections(parts.map(span), (p) => (next.on !== r.setting.on ? { ...shownAt(p), on: next.on } : next), cover)}
        source={r.mixed ? undefined : <Source text={r.text} />}
      />
    </div>
  );
}

// ---- one cut ------------------------------------------------------------------------------------------

export function CutLevel({ c, shot: s }: { c: MotionCtx; shot: Shot }) {
  const r = resultAt(c, { kind: "cut", t: s.start });
  const own = s.motion != null;
  const fail = c.actions.opFail;
  return (
    <div className="stack cuts-level motion-level cut-level">
      <div className="stack-tight">
        <h3 className="cuts-title">{cutLabel(s, { shots: c.shots })}</h3>
        <p className="mono">{fmtRange(s.start, s.end)}</p>
      </div>
      <LevelControl c={c} r={r} label="Motion on this cut" onChange={(next) => c.actions.motionCuts([s], () => next)} source={<Source text={r.text} />} />
      {own && (
        <div className="row wrap">
          <button type="button" className="btn ghost inline-btn" disabled={c.disabled} aria-describedby={c.describedBy} onClick={() => c.actions.motionCuts([s], () => null)}>
            ↺ Use the section's Motion
          </button>
        </div>
      )}
      <p className="muted help">Changing Motion locks the cut.</p>
      {own && !s.locked && <p className="muted help">A re-roll replaces this cut's Motion.</p>}
      <Refused reason={fail && fail.op === "set_motion" ? fail.reason : null} />
    </div>
  );
}

/** "Generate an edit to use Motion." (the reason the whole set's controls are off with no edit) */
export const NoEditWhy = ({ id }: { id: string }) => <Why id={id}>Generate an edit to use Motion.</Why>;
