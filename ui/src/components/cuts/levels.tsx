/** The Cuts panel's levels above one cut: the whole set, a section type, a song, a section, a range (spec §5.2). */
import { useId, useState, type ReactNode } from "react";
import { PART_KINDS } from "../../api/types";
import type { AnalysisData, EditRange, EditSettings, EditView, PartKind, Project, Shot, ShotPlan } from "../../api/types";
import { beneathQuestion, type Field } from "../../lib/cutsEdit";
import { Looks } from "./Looks";
import { readStored, writeNow } from "../../lib/storage";
import { ENERGIES, PLANS, equalPercent, kindDefault, kindOverrideIsCustom, planOf, plural, type Energy } from "../../lib/editPanel";
import { cutCount, effectiveMix, effectiveRate, kindName, kindPlural, overridesBeneath, rangeTargets, sectionName, type Level } from "../../lib/ladder";
import { kindWord, partSong, songName } from "../../lib/songMap";
import { ALL_LOCKED, shotsIn, type EditActions } from "../../lib/useEditActions";
import { Segmented } from "../../ui/Segmented";
import { MixEditor, Why, type MixCam } from "../EditControls";
import { Asked, type Asker } from "./Ask";
import { CutStyle } from "./Style";
import { ShuffleButton } from "./Shuffle";
import { KindTiles, MIXED, MixChoice, RateRow, RateTitle, ReasonButton, Source, useLadderScope, type RatePick } from "./controls";

type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;
type Ratios = Record<string, number>;

/** What every level reads. */
export interface LevelCtx {
  project: Project;
  view: EditView;
  settings: EditSettings;
  data: Data;
  shots: Shot[];
  actions: EditActions;
  /** the visible reason everything is disabled (the engine is away, or the edit is blocked) */
  blockedId?: string;
  cams: MixCam[];
  /** the project mix as shown (percent per camera) and whether it is the equal one */
  mix: { values: Ratios; equal: boolean };
  /** the edit has one camera with footage: Energy and the mix can't do anything */
  oneCamera: boolean;
  asker: Asker;
  onLevel: (l: Level) => void;
}

const KIND_ORDER: PartKind[] = PART_KINDS;
const EPS = 1e-6;
const span = (x: { start: number; end: number }): EditRange => ({ start: x.start, end: x.end });
const mixWords = (r: Ratios) => (Object.keys(r).length ? Object.values(r).join(" / ") : "even");
const rateWords = (v: number) => `every ${v} beats`;

/** The re-roll reason for a stretch: every cut in it locked, or none yet. */
function rerollReason(shots: Shot[]): string | null {
  if (!shots.length) return "No cuts here yet.";
  return shots.every((s) => s.locked) ? ALL_LOCKED : null;
}
const lockedNote = (shots: Shot[]) => {
  const k = shots.filter((s) => s.locked).length;
  return k > 0 ? <p className="muted help">{`${k} locked ${k === 1 ? "cut stays" : "cuts stay"}.`}</p> : null;
};

/** the mix a Custom choice starts from: what is in force there now, else the project's */
const seedMix = (r: Ratios | "mixed", fallback: Ratios) => (r !== "mixed" && Object.keys(r).length ? r : fallback);

/** Ask before a change that more specific settings would not follow; send it as is when nothing is beneath. */
function askAt(c: LevelCtx, id: string, level: Level, field: Field, value: unknown, preview: string, send: (cover: boolean) => void, only?: (b: ReturnType<typeof overridesBeneath>[number]) => boolean) {
  const beneath = overridesBeneath(level, c.settings, c.data, field).filter((b) => (only ? only(b) : true));
  c.asker.ask({ id, value, preview, question: beneathQuestion(beneath, c.settings, c.data, field, level), send });
}

// ---- whole set ----------------------------------------------------------------------------------------

/** The ⋯ menu's "Reset camera mix" on Cuts: the same question as the panel's Reset to equal, asked at the whole set. */
export function askResetMix(asker: Asker, settings: EditSettings, data: Data, actions: EditActions) {
  const set: Level = { kind: "set" };
  const beneath = overridesBeneath(set, settings, data, "ratios");
  asker.ask({ id: "mix", level: JSON.stringify(set), value: {}, preview: "Equal mix", question: beneathQuestion(beneath, settings, data, "ratios", set), send: (cover) => actions.setRatios({}, cover) });
}

/** Whether Fine-tune under the Looks is open, remembered on this Mac. */
const FINE_KEY = "boothsync:cuts:fine-tune";

/** The settings a look is made of: under the Looks they fold away until asked for; elsewhere they just show. */
function Fold({ on, open, onOpen, children }: { on: boolean; open: boolean; onOpen: (v: boolean) => void; children: ReactNode }) {
  if (!on) return <>{children}</>;
  return (
    <details className="fine-tune" open={open} onToggle={(e) => e.currentTarget.open !== open && onOpen(e.currentTarget.open)}>
      <summary>Fine-tune</summary>
      <div className="stack fine-tune-body">{children}</div>
    </details>
  );
}

export function SetLevel({ c, shares, notes, coverage, energyWhyId }: { c: LevelCtx; shares?: Parameters<typeof MixEditor>[0]["shares"]; notes?: Parameters<typeof MixEditor>[0]["notes"]; coverage: Record<string, number>; energyWhyId: string }) {
  const { settings: s, actions: a, asker, blockedId } = c;
  const uid = useId();
  const lockedN = c.shots.filter((x) => x.locked).length;
  const allLocked = c.shots.length > 0 && lockedN === c.shots.length;
  const clip = useLadderScope() === "clip";
  // a clip's ladder has no section type level
  const kinds = clip ? [] : KIND_ORDER.filter((k) => c.data.parts.some((p) => p.kind === k));
  const level: Level = { kind: "set" };
  // the whole set with two cameras or more: Looks first, and what a look is made of folds under Fine-tune
  const looks = !c.oneCamera && !clip;
  const [fine, setFine] = useState(() => readStored(FINE_KEY) === true);
  const openFine = (v: boolean) => {
    setFine(v);
    writeNow(FINE_KEY, v);
  };
  const energy = asker.shown<number>("energy", s.energy);
  // a pending {} is the equal mix: the rows show the equal share
  const pendingMix = asker.pending?.id === "mix" ? (asker.pending.value as Ratios) : null;
  const evenMix = Object.fromEntries(c.cams.map((m) => [m.id, equalPercent(c.cams.length)]));
  const mixValues = pendingMix ? (Object.keys(pendingMix).length ? pendingMix : evenMix) : c.mix.values;
  const mixEqual = pendingMix ? !Object.keys(pendingMix).length : c.mix.equal;
  const sendMix = (v: Ratios) => askAt(c, "mix", level, "ratios", v, Object.keys(v).length ? mixWords(v) : "Equal mix", (cover) => a.setRatios(v, cover));
  return (
    <div className="stack cuts-level">
      {looks && <Looks settings={s} actions={a} disabled={!!blockedId} describedBy={blockedId} />}
      <Fold on={looks} open={fine} onOpen={openFine}>
      <Asked id="energy" asker={asker}>
        <div className="row">
          <span className="muted term">Energy</span>
          <Segmented
            label="Energy"
            options={ENERGIES.map((e) => ({ value: e.value as number, label: e.label }))}
            value={energy}
            onChange={(v) =>
              // Energy scales the kinds and songs; only a section's own rate stays where it is
              askAt(c, "energy", level, "rate", v, `${ENERGIES.find((e) => e.value === v)?.label} energy`, (cover) => a.setEnergy(v as Energy, cover), (b) => b.kind === "section")
            }
            disabled={c.oneCamera || !!blockedId}
            describedBy={c.oneCamera ? energyWhyId : blockedId}
          />
        </div>
        {c.oneCamera ? <Why id={energyWhyId}>Needs two cameras with footage.</Why> : null}
      </Asked>
      {!c.oneCamera && (
        <div className="stack-tight">
          <div className="row">
            <span className="muted term">Shot plan</span>
            <Segmented
              label="Shot plan"
              options={PLANS.map((p) => ({ value: p.value as ShotPlan, label: p.label, title: p.help }))}
              value={planOf(s)}
              onChange={(v) => a.setPlan(v as ShotPlan)}
              disabled={!!blockedId}
              describedBy={blockedId ?? `${uid}-plan`}
            />
          </div>
          {/* only when the plan can't do what it says: no camera has a role */}
          {planOf(s) !== "even" && !c.project.cameras.some((m) => m.role && m.role !== "other") && (
            <p className="muted plan-note" id={`${uid}-plan`} title="No camera has a role yet, so this works like Even. Set roles on Import.">
              <span aria-hidden="true">· Works like Even: no roles yet</span>
              <span className="sr-only">No camera has a role yet, so this works like Even. Set roles on Import.</span>
            </p>
          )}
        </div>
      )}
      {!c.oneCamera && c.cams.length > 0 && (
        <Asked id="mix" asker={asker}>
          <MixEditor
            idBase={uid}
            cams={c.cams}
            values={mixValues}
            equal={mixEqual}
            shares={shares}
            notes={notes}
            coverage={coverage}
            locks={lockedN > 0}
            disabled={!!blockedId}
            describedBy={blockedId}
            scope={c.project.id}
            getScope={a.projectId}
            onCommit={sendMix}
          />
        </Asked>
      )}
      {kinds.length > 0 && (
        <KindTiles
          id={`${uid}-types`}
          title="Cut about every (beats)"
          tiles={kinds.map((k) => kindTile(k, c))}
          onOpen={(k) => c.onLevel({ kind: "kind", part: k })}
          onReset={(k) => a.setKind(k, { rate: null, ramp: null, ratios: null })}
          disabled={!!blockedId}
        />
      )}
      <CutStyle settings={s} actions={a} disabled={!!blockedId} describedBy={blockedId} />
      </Fold>
      <div className="stack-tight" data-tour="reroll">
        <ReasonButton quiet icon="reroll" label="Re-roll all" reason={allLocked ? ALL_LOCKED : null} blockedId={blockedId} onClick={a.rerollAll} />
        {lockedNote(c.shots)}
      </div>
    </div>
  );
}

/** A section type's tile: "Drop 8", "Build 16→2"; its full name "All drops · every 8 beats", "All builds · speed up 16 → 2", "· custom" when the kind has its own setting. */
function kindTile(k: PartKind, c: LevelCtx) {
  const r = effectiveRate({ kind: "kind", part: k }, c.settings, c.data);
  const v = typeof r.beats === "number" ? `every ${r.beats} beats` : r.beats === "ramp" && r.ramp ? `speed up ${r.ramp[0]} → ${r.ramp[1]}` : "mixed";
  const value = typeof r.beats === "number" ? String(r.beats) : r.beats === "ramp" && r.ramp ? `${r.ramp[0]}→${r.ramp[1]}` : "Mixed";
  const own = kindOverrideIsCustom(k, c.settings.energy, c.settings.kind_overrides[k], c.settings.ratios);
  return { kind: k, name: kindWord(k), value, own, label: `${kindName(k)} · ${v}${own ? " · custom" : ""}` };
}

// ---- a section type -----------------------------------------------------------------------------------

export function KindLevel({ c, kind }: { c: LevelCtx; kind: PartKind }) {
  const { settings: s, actions: a, asker, blockedId, data } = c;
  const level: Level = { kind: "kind", part: kind };
  const parts = data.parts.filter((p) => p.kind === kind);
  const inKind = c.shots.filter((x) => parts.some((p) => x.end > p.start + EPS && x.start < p.end - EPS));
  const rate = effectiveRate(level, s, data);
  const mix = effectiveMix(level, s, data);
  const ko = s.kind_overrides[kind];
  const one = kindWord(kind).toLowerCase();
  const rateValue = asker.shown<RatePick>("rate", typeof rate.beats === "number" ? rate.beats : MIXED);
  const ramp: [number, number] = asker.shown("ramp", rate.ramp ?? (typeof rate.beats === "number" ? [rate.beats, rate.beats] : (kindDefault("build", s.energy) as [number, number])));
  const customMix = asker.shown<boolean | null>("mixpick", mix.ratios === "mixed" ? null : !!ko?.ratios && Object.keys(ko.ratios).length > 0);
  const mixValues = asker.shown<Ratios>("mix", seedMix(mix.ratios, c.mix.values));
  const reset = () => a.setKind(kind, { rate: null, ramp: null });
  const sendMix = (id: string, v: Ratios) => askAt(c, id, level, "ratios", v, mixWords(v), (cover) => a.setKind(kind, { ratios: v }, cover));
  const def = kindDefault(kind, s.energy);
  const pickRamp = (which: 0 | 1, v: number) => {
    const next: [number, number] = which === 0 ? [v, ramp[1]] : [ramp[0], v];
    // the default ramp back is no custom choice: clear the override
    const isDefault = Array.isArray(def) && next[0] === def[0] && next[1] === def[1];
    askAt(c, "ramp", level, "rate", next, `${next[0]} → ${next[1]} beats`, (cover) => a.setKind(kind, { ramp: isDefault ? null : next }, cover));
  };
  return (
    <div className="stack cuts-level">
      <div className="stack-tight">
        <h3 className="cuts-title">{kindName(kind)}</h3>
        <p className="muted" title={`Changes here apply to every ${one}.`}>{`${parts.length === 1 ? `1 ${one}` : `${parts.length} ${kindPlural(kind)}`} · ${plural(cutCount(inKind), "cut")}`}</p>
      </div>
      {kind === "build" ? (
        <Asked id="ramp" asker={asker}>
          <h3 className="side-sub">Speed up into the drop</h3>
          <div className="row wrap">
            <span className="muted term">Start</span>
            <RateRow label="Start" value={ramp[0]} onPick={(v) => v != null && pickRamp(0, v)} disabled={!!blockedId} describedBy={blockedId} energy={s.energy} />
          </div>
          <div className="row wrap">
            <span className="muted term">End</span>
            <RateRow label="End" value={ramp[1]} onPick={(v) => v != null && pickRamp(1, v)} disabled={!!blockedId} describedBy={blockedId} energy={s.energy} />
          </div>
          <Source text={rate.text} note={rate.note} onReset={reset} disabled={!!blockedId} describedBy={blockedId} />
        </Asked>
      ) : (
        <Asked id="rate" asker={asker}>
          <RateTitle />
          <RateRow
            value={rateValue}
            onPick={(v) => v != null && askAt(c, "rate", level, "rate", v, rateWords(v), (cover) => a.setKind(kind, { rate: v === def ? null : v }, cover))}
            disabled={!!blockedId}
            describedBy={blockedId}
            energy={s.energy}
          />
          <Source text={rate.text} note={rate.note} onReset={reset} disabled={!!blockedId} describedBy={blockedId} />
        </Asked>
      )}
      <Asked id={asker.pending?.id === "mixpick" ? "mixpick" : "mix"} asker={asker}>
        <MixChoice
          custom={customMix}
          values={mixValues}
          cams={c.cams}
          oneCam={c.cams.length < 2}
          onProject={() => a.setKind(kind, { ratios: null })}
          onCustom={() => sendMix("mixpick", c.mix.values)}
          onCommit={(v) => sendMix("mix", v)}
          disabled={!!blockedId}
          describedBy={blockedId}
          scope={c.project.id}
          getScope={a.projectId}
          source={<Source quiet text={mix.text} note={mix.note} onReset={() => a.setKind(kind, { ratios: null })} disabled={!!blockedId} describedBy={blockedId} />}
        />
      </Asked>
      <div className="stack-tight">
        <ReasonButton quiet icon="reroll" label={`Re-roll ${kindName(kind).toLowerCase()}`} reason={rerollReason(inKind)} blockedId={blockedId} onClick={() => a.rerollMany(parts.map(span), `Re-roll ${kindName(kind).toLowerCase()}`)} />
        {lockedNote(inKind)}
      </div>
    </div>
  );
}

// ---- a song -------------------------------------------------------------------------------------------

export function SongLevel({ c, songId }: { c: LevelCtx; songId: string }) {
  const { settings: s, actions: a, asker, blockedId, data } = c;
  const i = data.songs.findIndex((x) => x.id === songId);
  const song = data.songs[i];
  if (!song) return null;
  const level: Level = { kind: "song", songId };
  const parts = data.parts.filter((p) => partSong(data as AnalysisData, p)?.song.id === songId);
  const inSong = shotsIn(c.shots, span(song));
  const rate = effectiveRate(level, s, data);
  const mix = effectiveMix(level, s, data);
  const ownRate = rate.from === "song" && typeof rate.beats === "number" ? rate.beats : null;
  const ownMix = mix.from === "song";
  const rateValue = asker.shown<RatePick>("rate", ownRate);
  const sendMix = (id: string, v: Ratios) => askAt(c, id, level, "ratios", v, mixWords(v), (cover) => a.setSong(songId, { ratios: v }, cover));
  return (
    <div className="stack cuts-level">
      <h3 className="cuts-title">{`${songName(song, i)} · ${plural(parts.length, "section")} · ${plural(cutCount(inSong), "cut")}`}</h3>
      <Asked id="rate" asker={asker}>
        <RateTitle />
        <RateRow
          auto
          value={rateValue}
          onPick={(v) => (v == null ? a.setSong(songId, { rate: null }) : askAt(c, "rate", level, "rate", v, rateWords(v), (cover) => a.setSong(songId, { rate: v }, cover)))}
          disabled={!!blockedId}
          describedBy={blockedId}
          energy={s.energy}
        />
        <Source text={rate.text} note={rate.note} onReset={() => a.setSong(songId, { rate: null })} disabled={!!blockedId} describedBy={blockedId} />
      </Asked>
      <Asked id={asker.pending?.id === "mixpick" ? "mixpick" : "mix"} asker={asker}>
        <MixChoice
          custom={asker.shown<boolean | null>("mixpick", ownMix)}
          values={asker.shown<Ratios>("mix", seedMix(mix.ratios, c.mix.values))}
          cams={c.cams}
          oneCam={c.cams.length < 2}
          onProject={() => a.setSong(songId, { ratios: null })}
          onCustom={() => sendMix("mixpick", seedMix(mix.ratios, c.mix.values))}
          onCommit={(v) => sendMix("mix", v)}
          disabled={!!blockedId}
          describedBy={blockedId}
          scope={c.project.id}
          getScope={a.projectId}
          source={<Source quiet text={mix.text} onReset={() => a.setSong(songId, { ratios: null })} disabled={!!blockedId} describedBy={blockedId} />}
        />
      </Asked>
      <div className="stack-tight">
        <div className="row wrap">
          <ReasonButton quiet label="Re-roll this song" reason={rerollReason(inSong)} blockedId={blockedId} onClick={() => a.rerollRange(span(song))} />
          <ShuffleButton project={c.project} clipId={c.view.clip?.id ?? null} range={span(song)} actions={a} reason={rerollReason(inSong)} blockedId={blockedId} />
        </div>
        {lockedNote(inSong)}
      </div>
    </div>
  );
}

// ---- a section ----------------------------------------------------------------------------------------

export function SectionLevel({ c, partId }: { c: LevelCtx; partId: string }) {
  const { settings: s, actions: a, blockedId, data } = c;
  const p = data.parts.find((x) => x.id === partId);
  if (!p) return null;
  const level: Level = { kind: "section", partId };
  const range = span(p);
  const inPart = shotsIn(c.shots, range);
  const rate = effectiveRate(level, s, data);
  const mix = effectiveMix(level, s, data);
  const own = rate.from === "section" && typeof rate.beats === "number" ? rate.beats : null;
  const ownMix = mix.from === "section";
  return (
    <div className="stack cuts-level part-controls">
      <h3 className="cuts-title">{sectionName(p, data, true)}</h3>
      <div className="stack-tight">
        <RateTitle />
        <RateRow auto value={own} onPick={(v) => a.setRange(range, { rate: v as 2 | 4 | 8 | 16 | 32 | null })} disabled={!!blockedId} describedBy={blockedId} />
        <Source text={rate.text} onReset={() => a.setRange(range, { rate: null })} disabled={!!blockedId} describedBy={blockedId} />
      </div>
      <MixChoice
        custom={ownMix}
        values={seedMix(mix.ratios, c.mix.values)}
        cams={c.cams}
        oneCam={c.cams.length < 2}
        onProject={() => a.setRange(range, { ratios: null })}
        onCustom={() => a.setRange(range, { ratios: seedMix(mix.ratios, c.mix.values) })}
        onCommit={(v) => a.setRange(range, { ratios: v })}
        disabled={!!blockedId}
        describedBy={blockedId}
        scope={c.project.id}
        getScope={a.projectId}
        source={<Source quiet text={mix.text} onReset={() => a.setRange(range, { ratios: null })} disabled={!!blockedId} describedBy={blockedId} />}
      />
      <div className="stack-tight">
        <div className="row wrap">
          <ReasonButton quiet label="Re-roll this section" reason={rerollReason(inPart)} blockedId={blockedId} onClick={() => a.rerollRange(range)} />
          <ShuffleButton project={c.project} clipId={c.view.clip?.id ?? null} range={range} actions={a} reason={rerollReason(inPart)} blockedId={blockedId} />
        </div>
        {lockedNote(inPart)}
      </div>
    </div>
  );
}

// ---- a range ------------------------------------------------------------------------------------------

/** The covered sections' own rate when they agree (null: none has one), else MIXED. */
function rangeRate(parts: Data["parts"], s: EditSettings, data: Data): RatePick {
  const own = parts.map((p) => {
    const r = effectiveRate({ kind: "section", partId: p.id }, s, data);
    return r.from === "section" && typeof r.beats === "number" ? r.beats : null;
  });
  return own.every((x) => x === own[0]) ? own[0] : MIXED;
}

export function RangeLevel({ c, range, extra }: { c: LevelCtx; range: EditRange; extra?: ReactNode }) {
  const { settings: s, actions: a, blockedId, data } = c;
  const parts = rangeTargets(range, data);
  const inRange = shotsIn(c.shots, range);
  const level: Level = { kind: "range", start: range.start, end: range.end };
  const rate = effectiveRate(level, s, data);
  const mix = effectiveMix(level, s, data);
  const owns = parts.map((p) => effectiveMix({ kind: "section", partId: p.id }, s, data).from === "section");
  const custom = owns.every((x) => x === owns[0]) ? (owns[0] ?? false) : null;
  const locked = inRange.filter((x) => x.locked).length;
  return (
    <div className="stack cuts-level">
      <h3 className="cuts-title">{`Applies to ${plural(parts.length, "section")}`}</h3>
      {parts.length > 0 && (
        <>
          <div className="stack-tight">
            <RateTitle />
            <RateRow auto value={rangeRate(parts, s, data)} onPick={(v) => a.setRange(range, { rate: v as 2 | 4 | 8 | 16 | 32 | null })} disabled={!!blockedId} describedBy={blockedId} />
            <Source text={rate.text} />
          </div>
          <MixChoice
            custom={custom}
            values={seedMix(mix.ratios, c.mix.values)}
            cams={c.cams}
            oneCam={c.cams.length < 2}
            onProject={() => a.setRange(range, { ratios: null })}
            onCustom={() => a.setRange(range, { ratios: seedMix(mix.ratios, c.mix.values) })}
            onCommit={(v) => a.setRange(range, { ratios: v })}
            disabled={!!blockedId}
            describedBy={blockedId}
            scope={c.project.id}
            getScope={a.projectId}
            source={<Source quiet text={mix.text} />}
          />
        </>
      )}
      <div className="row wrap">
        <ReasonButton label="Lock all" reason={inRange.length && locked === inRange.length ? "Every cut here is already locked." : null} blockedId={blockedId} onClick={() => a.lock(range)} />
        <ReasonButton label="Unlock all" reason={locked === 0 ? "No cuts here are locked." : null} blockedId={blockedId} onClick={() => a.askUnlock(range)} />
      </div>
      <div className="stack-tight">
        <div className="row wrap">
          <ReasonButton quiet label="Re-roll this range" reason={rerollReason(inRange)} blockedId={blockedId} onClick={() => a.rerollRange(range)} />
          <ShuffleButton project={c.project} clipId={c.view.clip?.id ?? null} range={range} actions={a} reason={rerollReason(inRange)} blockedId={blockedId} />
        </div>
        {lockedNote(inRange)}
      </div>
      {extra}
    </div>
  );
}
