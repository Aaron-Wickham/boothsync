/** The Cuts panel's levels above one cut: the whole set, a section type, a song, a section, a range (spec §5.2). */
import { useId, type ReactNode } from "react";
import { PART_KINDS } from "../../api/types";
import type { AnalysisData, EditRange, EditSettings, EditView, PartKind, Project, Shot, ShotPlan } from "../../api/types";
import { beneathQuestion, reachReason, type Field } from "../../lib/cutsEdit";
import { Looks } from "./Looks";
import { ENERGIES, PLANS, equalPercent, isAboutRate, kindDefault, kindOverrideIsCustom, planOf, plural, type Energy } from "../../lib/editPanel";
import { cutCount, effectiveMix, effectiveRate, kindName, kindPlural, overridesBeneath, rangeTargets, type Level } from "../../lib/ladder";
import { kindWord, partSong } from "../../lib/songMap";
import { ALL_LOCKED, shotsIn, type EditActions } from "../../lib/useEditActions";
import { Row } from "../../ui/Row";
import { Rows } from "../../ui/Rows";
import { Section } from "../../ui/Section";
import { Segmented } from "../../ui/Segmented";
import { MixEditor, Why, type MixCam } from "../EditControls";
import { Asked, type Asker } from "./Ask";
import { CutStyle } from "./Style";
import { ShuffleButton } from "./Shuffle";
import { beatsValue, KindRows, MIXED, MixChoice, RateRow, RateSection, ReasonButton, RowReset, rowsKey, Source, useLadderScope, type RatePick } from "./controls";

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
/** The camera mix's percents fit on its row for this many cameras. */
const MIX_SAID = 4;
const span = (x: { start: number; end: number }): EditRange => ({ start: x.start, end: x.end });
const mixWords = (r: Ratios) => (Object.keys(r).length ? Object.values(r).join(" / ") : "even");
const rateWords = (v: number) => `every ${v} beats`;

/** The re-cut reason for a stretch: every cut in it locked, or none yet. */
function rerollReason(shots: Shot[]): string | null {
  if (!shots.length) return "No cuts here yet.";
  return shots.every((s) => s.locked) ? ALL_LOCKED : null;
}
const lockedNote = (shots: Shot[]) => {
  const k = shots.filter((s) => s.locked).length;
  return k > 0 ? <p className="t-caption">{`${k} locked ${k === 1 ? "cut stays" : "cuts stay"}.`}</p> : null;
};

/** the mix a Custom choice starts from: what is in force there now, else the project's */
const seedMix = (r: Ratios | "mixed", fallback: Ratios) => (r !== "mixed" && Object.keys(r).length ? r : fallback);

/** Ask before a change that more specific settings would not follow; send it as is when nothing is beneath. */
function askAt(c: LevelCtx, id: string, level: Level, field: Field, value: unknown, preview: string, send: (cover: boolean) => void, only?: (b: ReturnType<typeof overridesBeneath>[number]) => boolean) {
  const beneath = overridesBeneath(level, c.settings, c.data, field).filter((b) => (only ? only(b) : true));
  c.asker.ask({ id, value, preview, question: beneathQuestion(beneath, c.settings, c.data, field, level), send });
}

// ---- whole set ----------------------------------------------------------------------------------------

/** The ⋯ menu's "Reset camera mix" on Cuts: the same question as the panel's, asked at the whole set. */
export function askResetMix(asker: Asker, settings: EditSettings, data: Data, actions: EditActions) {
  const set: Level = { kind: "set" };
  const beneath = overridesBeneath(set, settings, data, "ratios");
  asker.ask({ id: "mix", level: JSON.stringify(set), value: {}, preview: "Equal mix", question: beneathQuestion(beneath, settings, data, "ratios", set), send: (cover) => actions.setRatios({}, cover) });
}

/** What a level holds, when its name (the ladder's last step) doesn't say: "3 drops · 24 cuts". */
export const LevelFacts = ({ title, children }: { title?: string; children: ReactNode }) => (
  <p className="t-caption" title={title}>
    {children}
  </p>
);

export function SetLevel({ c, shares, notes, coverage, energyWhyId }: { c: LevelCtx; shares?: Parameters<typeof MixEditor>[0]["shares"]; notes?: Parameters<typeof MixEditor>[0]["notes"]; coverage: Record<string, number>; energyWhyId: string }) {
  const { settings: s, actions: a, asker, blockedId } = c;
  const uid = useId();
  const lockedN = c.shots.filter((x) => x.locked).length;
  const allLocked = c.shots.length > 0 && lockedN === c.shots.length;
  const scope = useLadderScope();
  const clip = scope === "clip";
  // a clip's ladder has no section type level
  const kinds = clip ? [] : KIND_ORDER.filter((k) => c.data.parts.some((p) => p.kind === k));
  const kindRows = kinds.map((k) => kindRow(k, c));
  const kindsOwn = kindRows.filter((r) => r.own).length;
  const level: Level = { kind: "set" };
  // the whole set with two cameras or more: Looks first and open, then a row for each thing a look is made of
  const looks = !c.oneCamera && !clip;
  const energy = asker.shown<number>("energy", s.energy);
  // a pending {} is the equal mix: the rows show the equal share
  const pendingMix = asker.pending?.id === "mix" ? (asker.pending.value as Ratios) : null;
  const evenMix = Object.fromEntries(c.cams.map((m) => [m.id, equalPercent(c.cams.length)]));
  const mixValues = pendingMix ? (Object.keys(pendingMix).length ? pendingMix : evenMix) : c.mix.values;
  const mixEqual = pendingMix ? !Object.keys(pendingMix).length : c.mix.equal;
  const sendMix = (v: Ratios) => askAt(c, "mix", level, "ratios", v, Object.keys(v).length ? mixWords(v) : "Equal mix", (cover) => a.setRatios(v, cover));
  return (
    <>
      <Rows first={looks ? "Look" : "Energy"} storageKey={rowsKey("cuts", true, scope)}>
        {looks && <Looks settings={s} actions={a} disabled={!!blockedId} describedBy={blockedId} />}
        <Section title="Energy" value={ENERGIES.find((e) => e.value === energy)?.label ?? "Custom"} tip="How often it cuts" hold={asker.pending?.id === "energy"}>
          <Asked id="energy" asker={asker}>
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
            {c.oneCamera ? <Why id={energyWhyId}>Needs two cameras with footage.</Why> : null}
          </Asked>
        </Section>
        {!c.oneCamera && (
          <Section title="Shot plan" value={PLANS.find((p) => p.value === planOf(s))?.label}>
            <Segmented
              label="Shot plan"
              options={PLANS.map((p) => ({ value: p.value as ShotPlan, label: p.label, title: p.help }))}
              value={planOf(s)}
              onChange={(v) => a.setPlan(v as ShotPlan)}
              disabled={!!blockedId}
              describedBy={blockedId ?? `${uid}-plan`}
            />
            {/* only when the plan can't do what it says: no camera has a role */}
            {planOf(s) !== "even" && !c.project.cameras.some((m) => m.role && m.role !== "other") && (
              <p className="t-caption" id={`${uid}-plan`} title="No camera has a role yet, so this works like Even. Set roles on Import.">
                <span aria-hidden="true">Works like Even: no roles yet</span>
                <span className="sr-only">No camera has a role yet, so this works like Even. Set roles on Import.</span>
              </p>
            )}
          </Section>
        )}
        {!c.oneCamera && c.cams.length > 0 && (
          <Section title="Camera mix" value={mixEqual ? "Equal" : c.cams.length <= MIX_SAID ? `${c.cams.map((m) => mixValues[m.id] ?? 0).join(" / ")}%` : "Own mix"} tip="How much of the set each camera gets" hold={asker.pending?.id === "mix"}>
            <Asked id="mix" asker={asker}>
              <MixEditor
                label=""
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
          </Section>
        )}
        {kinds.length > 0 && (
          <KindRows
            title="Cut about every"
            value={kindsOwn ? `${kindsOwn} changed` : "By section"}
            rows={kindRows}
            onOpen={(k) => c.onLevel({ kind: "kind", part: k })}
            onReset={(k) => a.setKind(k, { rate: null, ramp: null, ratios: null })}
            disabled={!!blockedId}
          />
        )}
        <CutStyle settings={s} actions={a} disabled={!!blockedId} describedBy={blockedId} />
      </Rows>
      <div className="group" data-tour="reroll">
        <div className="btn-row">
          <ReasonButton icon="reroll" label="Re-cut all" reason={allLocked ? ALL_LOCKED : null} blockedId={blockedId} onClick={a.rerollAll} />
        </div>
        {lockedNote(c.shots)}
      </div>
    </>
  );
}

/** A section type's row: "Drop  8 beats", "Verse  About 8 beats", "Build  16 to 2 beats"; the changed dot when it has its own setting. */
function kindRow(k: PartKind, c: LevelCtx) {
  const r = effectiveRate({ kind: "kind", part: k }, c.settings, c.data);
  // nothing sets it: a verse's shots run a little longer than the rate and a hook's a little shorter, so it is "about"
  const value = r.from === "set" && isAboutRate(k) ? `About ${beatsValue(r)}` : beatsValue(r);
  return { kind: k, name: kindWord(k), value, own: kindOverrideIsCustom(k, c.settings.energy, c.settings.kind_overrides[k], c.settings.ratios) };
}

// ---- a section type -----------------------------------------------------------------------------------

export function KindLevel({ c, kind }: { c: LevelCtx; kind: PartKind }) {
  const { settings: s, actions: a, asker, blockedId, data } = c;
  const scope = useLadderScope();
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
  const rateReset = <RowReset name={kind === "build" ? "Speed up into the drop" : "Cut about every"} text={rate.text} onReset={() => a.setKind(kind, { rate: null, ramp: null })} disabled={!!blockedId} describedBy={blockedId} />;
  const mixAsked = asker.pending?.id === "mixpick" || asker.pending?.id === "mix" ? asker.pending.id : null;
  const sendMix = (id: string, v: Ratios) => askAt(c, id, level, "ratios", v, mixWords(v), (cover) => a.setKind(kind, { ratios: v }, cover));
  const def = kindDefault(kind, s.energy);
  // a song with its own speed shows through a section type without one: then the default has to be set, not cleared
  const songsOwn = effectiveRate(level, { ...s, kind_overrides: { ...s.kind_overrides, [kind]: undefined } }, data).from === "song";
  const pickRamp = (which: 0 | 1, v: number) => {
    const next: [number, number] = which === 0 ? [v, ramp[1]] : [ramp[0], v];
    // the default ramp back is no custom choice: clear the override
    const isDefault = !songsOwn && Array.isArray(def) && next[0] === def[0] && next[1] === def[1];
    askAt(c, "ramp", level, "rate", next, `${next[0]} to ${next[1]} beats`, (cover) => a.setKind(kind, { ramp: isDefault ? null : next }, cover));
  };
  return (
    <>
      <LevelFacts title={`Changes here apply to every ${one}.`}>{`${parts.length === 1 ? `1 ${one}` : `${parts.length} ${kindPlural(kind)}`} · ${plural(cutCount(inKind), "cut")}`}</LevelFacts>
      <Rows first={kind === "build" ? "Speed up into the drop" : "Cut about every"} storageKey={rowsKey("cuts", false, scope)}>
        {kind === "build" ? (
          <Section title="Speed up into the drop" value={`${ramp[0]} to ${ramp[1]} beats`} reset={rateReset} hold={asker.pending?.id === "ramp"}>
            <Asked id="ramp" asker={asker}>
              <Row label="Start" aligned>
                <RateRow label="Start" value={ramp[0]} onPick={(v) => v != null && pickRamp(0, v)} disabled={!!blockedId} describedBy={blockedId ?? "ramp-reach"} energy={s.energy} whyBelow />
              </Row>
              <Row label="End" aligned>
                <RateRow label="End" value={ramp[1]} onPick={(v) => v != null && pickRamp(1, v)} disabled={!!blockedId} describedBy={blockedId ?? "ramp-reach"} energy={s.energy} whyBelow />
              </Row>
              {reachReason(s.energy) && !blockedId && <Why id="ramp-reach">{reachReason(s.energy)}</Why>}
              <Source text={rate.text} note={rate.note} />
            </Asked>
          </Section>
        ) : (
          <RateSection value={rateValue === MIXED ? "Mixed" : `${rateValue} beats`} reset={rateReset} hold={asker.pending?.id === "rate"}>
            <Asked id="rate" asker={asker}>
              <RateRow
                value={rateValue}
                onPick={(v) => v != null && askAt(c, "rate", level, "rate", v, rateWords(v), (cover) => a.setKind(kind, { rate: v === def && !songsOwn ? null : v }, cover))}
                disabled={!!blockedId}
                describedBy={blockedId}
                energy={s.energy}
              />
              <Source text={rate.text} note={rate.note} />
            </Asked>
          </RateSection>
        )}
        <MixChoice
          hold={mixAsked != null}
          asked={(x) => (
            <Asked id={mixAsked ?? "mix"} asker={asker}>
              {x}
            </Asked>
          )}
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
          reset={<RowReset name="Camera mix" text={mix.text} onReset={() => a.setKind(kind, { ratios: null })} disabled={!!blockedId} describedBy={blockedId} />}
          source={<Source quiet text={mix.text} note={mix.note} />}
        />
      </Rows>
      <div className="group">
        <div className="btn-row">
          <ReasonButton icon="reroll" label={`Re-cut ${kindName(kind).toLowerCase()}`} reason={rerollReason(inKind)} blockedId={blockedId} onClick={() => a.rerollMany(parts.map(span), `Re-cut ${kindName(kind).toLowerCase()}`)} />
        </div>
        {lockedNote(inKind)}
      </div>
    </>
  );
}

// ---- a song -------------------------------------------------------------------------------------------

export function SongLevel({ c, songId }: { c: LevelCtx; songId: string }) {
  const { settings: s, actions: a, asker, blockedId, data } = c;
  const scope = useLadderScope();
  const song = data.songs.find((x) => x.id === songId);
  if (!song) return null;
  const level: Level = { kind: "song", songId };
  const parts = data.parts.filter((p) => partSong(data as AnalysisData, p)?.song.id === songId);
  const inSong = shotsIn(c.shots, span(song));
  const rate = effectiveRate(level, s, data);
  const mix = effectiveMix(level, s, data);
  const ownRate = rate.from === "song" && typeof rate.beats === "number" ? rate.beats : null;
  const ownMix = mix.from === "song";
  const rateValue = asker.shown<RatePick>("rate", ownRate);
  const mixAsked = asker.pending?.id === "mixpick" || asker.pending?.id === "mix" ? asker.pending.id : null;
  const sendMix = (id: string, v: Ratios) => askAt(c, id, level, "ratios", v, mixWords(v), (cover) => a.setSong(songId, { ratios: v }, cover));
  return (
    <>
      <LevelFacts>{`${plural(parts.length, "section")} · ${plural(cutCount(inSong), "cut")}`}</LevelFacts>
      <Rows first="Cut about every" storageKey={rowsKey("cuts", false, scope)}>
        <RateSection value={rateValue === null ? `Auto · ${beatsValue(rate)}` : `${rateValue} beats`} reset={<RowReset name="Cut about every" text={rate.text} onReset={() => a.setSong(songId, { rate: null })} disabled={!!blockedId} describedBy={blockedId} />} hold={asker.pending?.id === "rate"}>
          <Asked id="rate" asker={asker}>
            <RateRow
              auto
              value={rateValue}
              onPick={(v) => (v == null ? a.setSong(songId, { rate: null }) : askAt(c, "rate", level, "rate", v, rateWords(v), (cover) => a.setSong(songId, { rate: v }, cover)))}
              disabled={!!blockedId}
              describedBy={blockedId}
              energy={s.energy}
            />
            <Source text={rate.text} note={rate.note} />
          </Asked>
        </RateSection>
        <MixChoice
          hold={mixAsked != null}
          asked={(x) => (
            <Asked id={mixAsked ?? "mix"} asker={asker}>
              {x}
            </Asked>
          )}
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
          reset={<RowReset name="Camera mix" text={mix.text} onReset={() => a.setSong(songId, { ratios: null })} disabled={!!blockedId} describedBy={blockedId} />}
          source={<Source quiet text={mix.text} />}
        />
      </Rows>
      <div className="group">
        <div className="btn-row">
          <ReasonButton icon="reroll" label="Re-cut this song" reason={rerollReason(inSong)} blockedId={blockedId} onClick={() => a.rerollRange(span(song))} />
          <ShuffleButton project={c.project} clipId={c.view.clip?.id ?? null} range={span(song)} actions={a} reason={rerollReason(inSong)} blockedId={blockedId} />
        </div>
        {lockedNote(inSong)}
      </div>
    </>
  );
}

// ---- a section ----------------------------------------------------------------------------------------

export function SectionLevel({ c, partId }: { c: LevelCtx; partId: string }) {
  const { settings: s, actions: a, blockedId, data } = c;
  const scope = useLadderScope();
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
    <>
      <Rows first="Cut about every" storageKey={rowsKey("cuts", false, scope)}>
        <RateSection value={own === null ? `Auto · ${beatsValue(rate)}` : `${own} beats`} reset={<RowReset name="Cut about every" text={rate.text} onReset={() => a.setRange(range, { rate: null })} disabled={!!blockedId} describedBy={blockedId} />}>
          <RateRow auto value={own} onPick={(v) => a.setRange(range, { rate: v as 2 | 4 | 8 | 16 | 32 | null })} disabled={!!blockedId} describedBy={blockedId} />
          <Source text={rate.text} />
        </RateSection>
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
          reset={<RowReset name="Camera mix" text={mix.text} onReset={() => a.setRange(range, { ratios: null })} disabled={!!blockedId} describedBy={blockedId} />}
          source={<Source quiet text={mix.text} />}
        />
      </Rows>
      <div className="group">
        <div className="btn-row">
          <ReasonButton icon="reroll" label="Re-cut this section" reason={rerollReason(inPart)} blockedId={blockedId} onClick={() => a.rerollRange(range)} />
          <ShuffleButton project={c.project} clipId={c.view.clip?.id ?? null} range={range} actions={a} reason={rerollReason(inPart)} blockedId={blockedId} />
        </div>
        {lockedNote(inPart)}
      </div>
    </>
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
  const scope = useLadderScope();
  const parts = rangeTargets(range, data);
  const inRange = shotsIn(c.shots, range);
  const level: Level = { kind: "range", start: range.start, end: range.end };
  const rate = effectiveRate(level, s, data);
  const mix = effectiveMix(level, s, data);
  const owns = parts.map((p) => effectiveMix({ kind: "section", partId: p.id }, s, data).from === "section");
  const custom = owns.every((x) => x === owns[0]) ? (owns[0] ?? false) : null;
  const locked = inRange.filter((x) => x.locked).length;
  const own = rangeRate(parts, s, data);
  return (
    <>
      {parts.length > 0 && (
        <>
          <LevelFacts>{`Applies to ${plural(parts.length, "section")}`}</LevelFacts>
          <Rows first="Cut about every" storageKey={rowsKey("cuts", false, scope)}>
            <RateSection value={own === MIXED ? "Mixed" : own === null ? "Auto" : `${own} beats`}>
              <RateRow auto value={own} onPick={(v) => a.setRange(range, { rate: v as 2 | 4 | 8 | 16 | 32 | null })} disabled={!!blockedId} describedBy={blockedId} />
              <Source text={rate.text} />
            </RateSection>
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
          </Rows>
        </>
      )}
      <div className="btn-row">
        <ReasonButton label="Lock all" reason={inRange.length && locked === inRange.length ? "Every cut here is already locked." : null} blockedId={blockedId} onClick={() => a.lock(range)} />
        <ReasonButton label="Unlock all" reason={locked === 0 ? "No cuts here are locked." : null} blockedId={blockedId} onClick={() => a.askUnlock(range)} />
      </div>
      <div className="group">
        <div className="btn-row">
          <ReasonButton icon="reroll" label="Re-cut this range" reason={rerollReason(inRange)} blockedId={blockedId} onClick={() => a.rerollRange(range)} />
          <ShuffleButton project={c.project} clipId={c.view.clip?.id ?? null} range={range} actions={a} reason={rerollReason(inRange)} blockedId={blockedId} />
        </div>
        {lockedNote(inRange)}
      </div>
      {extra}
    </>
  );
}
