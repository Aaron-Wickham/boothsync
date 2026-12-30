/**
 * The Motion panel on an engine that has Motion's numbers: the same three parts at every level of the ladder.
 * First the presets, open; then a row for each group of their numbers; then, at the whole set, what has Motion of its
 * own below it. A section, a song or one cut shows the same controls for just that, each number following the level above until
 * it is changed here. Only a preset can sit over settings of their own below, so only a preset asks first (cuts/Ask).
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { PART_KINDS } from "../../api/types";
import type { EditRange, EffectSetting, MotionPreset, PartKind, Shot, ZoomKind, AnalysisData } from "../../api/types";
import { plural } from "../../lib/editPanel";
import { cutCount, effectiveMotion, kindName, kindPlural, motionBeneath, motionChain, rangeTargets, type Level, type MotionBeneath } from "../../lib/ladder";
import { motionQuestion } from "../../lib/motionEdit";
import { differs, presetOf, savedSetting, unitNumbers, withNumber, withoutNumber, withZoom, type MotionNumbers, type MotionUnit } from "../../lib/motionNumbers";
import { presetName } from "../../lib/motionPresets";
import { fmtRange, kindWord, partSong } from "../../lib/songMap";
import { shotsIn } from "../../lib/useEditActions";
import type { SaveDefaults } from "../../lib/useSaveDefaults";
import { useMotionCatalogue } from "../../lib/useMotionCatalogue";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { Notice } from "../../ui/Notice";
import { Row } from "../../ui/Row";
import { Rows } from "../../ui/Rows";
import { Section } from "../../ui/Section";
import { Skeleton } from "../../ui/Skeleton";
import { Note } from "../Note";
import { Asked } from "../cuts/Ask";
import { Refused, RowReset, rowsKey, Source, useLadderScope } from "../cuts/controls";
import { LevelFacts } from "../cuts/levels";
import { EachCamera, KeepSharp, SHARP_TIP, StillCameras } from "./Cameras";
import type { MotionCtx } from "./levels";
import { AmountRow, NumberGroups, NumberRow, type NumbersProps } from "./Numbers";
import { PresetTiles, SavePreset } from "./Presets";

const ASK_ID = "motion";
const EPS = 1e-6;
const DROP_SNAP = 0.04; // a drop this close to a cut's start is on it (edit/effects.py)
const span = (x: { start: number; end: number }): EditRange => ({ start: x.start, end: x.end });
const mid = (x: { start: number; end: number }) => (x.start + x.end) / 2;
const inside = (t: number, x: EditRange) => t >= x.start - DROP_SNAP && t < x.end - EPS;
/** What a shake zooms in to have room to sway, in % for each % of it (edit/effects.py: 2.2 x SHAKE_MAX). */
const SHAKE_PCT = 0.066;
/** The most settings of their own listed before "and 12 more". */
const OWN_MAX = 5;

/** Several places picked: the i-th's next setting; null puts it back on the level above. */
type Next = (i: number) => EffectSetting | null;

interface PlaceProps {
  c: MotionCtx;
  level: Level;
  /** what is edited: one place, or a range's sections or cuts */
  places: MotionUnit[];
  write: (next: Next, cover: boolean, what?: string) => void;
  /** a preset, when it has its own way in (the whole set's) */
  writePreset?: (p: MotionPreset, cover: boolean) => void;
  /** the section types this covers: a zoom each; one place in one section has just "Zoom" */
  zooms: ZoomKind[];
  drop: boolean;
  /** under the tiles: where the value comes from */
  source?: ReactNode;
  /** the way back to the level above, on the Motion row */
  reset?: ReactNode;
  /** the camera on air, for one cut */
  camera?: string | null;
  /** more rows, after the zoom and at the end */
  afterZoom?: ReactNode;
  last?: ReactNode;
}

/** The section types the song map has here, in the order they come in a song. */
const kindsIn = (parts: { kind: PartKind }[]) => PART_KINDS.filter((k) => parts.some((p) => p.kind === k));

function Place({ c, level, places, write, writePreset, zooms, drop, source, reset, camera, afterZoom, last }: PlaceProps) {
  const cat = useMotionCatalogue();
  const scope = useLadderScope();
  const { actions: a, fx } = c;
  // what was just sent shows until the engine answers, and the next change starts from it: two quick ones both stay
  const [sent, setSent] = useState<Record<number, EffectSetting | null>>({});
  useEffect(() => {
    if (!a.busy) setSent((s) => (Object.keys(s).length ? {} : s));
  }, [a.busy, sent]);
  const units = places.map((u, i) => (i in sent ? { ...u, own: sent[i] } : u));
  const top = units[0];
  const numbers = units.map((u) => unitNumbers(u, fx));
  const fields = cat.data?.fields ?? [];
  const row = { disabled: c.disabled, describedBy: c.disabled ? c.describedBy : undefined };

  const change = (next: Next, what?: string, cover = false) => {
    setSent(Object.fromEntries(units.map((_, i) => [i, next(i)])));
    write(next, cover, what);
  };
  const pick = (p: MotionPreset) =>
    a.blocked
      ? a.say(a.blocked)
      : c.asker.ask({
          id: ASK_ID,
          value: p.id,
          preview: p.name,
          question: motionQuestion(motionBeneath(level, fx, c.data, c.edit), level),
          send: (cover) => {
            if (!writePreset) return change(() => p.setting, undefined, cover);
            setSent({ 0: p.setting });
            writePreset(p, cover);
          },
        });

  const presets = cat.data?.presets ?? [];
  const found = units.map((u) => presetOf(u, fx, presets));
  const mixed = found.some((p) => p?.id !== found[0]?.id) || (!found[0] && units.some((u) => JSON.stringify(unitNumbers(u, fx)) !== JSON.stringify(numbers[0])));
  const custom = !!cat.data && !mixed && !found[0];
  const shown = c.asker.shown<string | null>(ASK_ID, mixed ? null : (found[0]?.id ?? null));
  const on = numbers.some((n) => Object.values(n.zoom).some((z) => z > 0) || n.punch_pct > 0 || n.pulse_pct > 0 || n.shake > 0 || n.pan_pct > 0);
  // the most any of it zooms at once: a camera Keep sharp holds to less is said
  const asked = Math.max(...numbers.map((n) => Math.max(...Object.values(n.zoom)) + n.punch_pct + n.pulse_pct + n.shake * SHAKE_PCT));
  const sharp = fx.keep_sharp ?? true;
  const lost = c.view.motion?.not_carried ?? [];

  const zoomField = fields.find((f) => f.key === "zoom_pct");
  const zoomRow = (k: ZoomKind, label: string, name: string) => {
    const at = (i: number) => numbers[i].zoom[units[i].kind ?? k];
    const own = units.some((u) => differs(u, fx, "zoom"));
    return (
      <AmountRow
        key={k}
        label={label}
        name={name}
        field={zoomField!}
        unit="%"
        value={at(0)}
        mixed={units.some((_, i) => at(i) !== at(0))}
        {...row}
        onCommit={(v) => change((i) => withZoom(units[i], fx, k, v), `${name} ${v}%`)}
        onReset={own && top.kind ? () => change((i) => withoutNumber(units[i], fx, "zoom", fields), `${name} reset`) : undefined}
      />
    );
  };
  const props: NumbersProps = {
    ...row,
    fields,
    numbers,
    kinds: kindsIn(c.data.parts),
    drop,
    single: units.every((u) => u.kind !== null),
    onChange: (key, v, what) => change((i) => withNumber(units[i], fx, key, v), what),
    own: (key) => units.some((u) => differs(u, fx, key)),
    onReset: (key, what) => change((i) => withoutNumber(units[i], fx, key, fields), what),
  };

  return (
    <Rows className="motion-numbers" first="Preset" storageKey={rowsKey("motion", level.kind === "set", scope)}>
      <Section title="Preset" value={cat.data && (mixed ? "Mixed" : (found[0]?.name ?? "Custom"))} reset={reset} hold={c.asker.pending?.id === ASK_ID}>
        {sharp && on && <StillCameras cameras={c.view.motion?.cameras ?? []} asked={asked} only={camera} project={c.project ?? null} actions={a} disabled={c.disabled} />}
        {cat.data ? (
          <Asked id={ASK_ID} asker={c.asker}>
            <PresetTiles cat={cat} value={shown} onPick={pick} say={a.say} disabled={c.disabled} describedBy={c.describedBy} />
          </Asked>
        ) : cat.failed ? (
          <Notice tone="error" action={{ label: "Try again", onClick: cat.retry }}>
            Couldn't load the Motion presets.
          </Notice>
        ) : (
          <div className="group" aria-hidden="true">
            <Skeleton height={96} />
            <Skeleton height={96} />
          </div>
        )}
        {custom && <SavePreset cat={cat} setting={() => savedSetting(top, fx)} say={a.say} disabled={c.disabled} />}
        {source}
        {lost.map((x) => (
          <p key={x.effect} className="t-caption">{`${x.name} shows only in the saved MP4.`}</p>
        ))}
      </Section>
      {cat.data && zoomField && (
        <>
          <Section title="Zoom" value={zoomSays(numbers, units, zooms)}>
            {top.kind ? zoomRow(top.kind, "Zoom", "Zoom") : zooms.map((k) => <ZoomOf key={k} k={k} c={c} row={zoomRow} />)}
            <NumberRow p={props} name="direction" />
            <NumberRow p={props} name="ease" />
          </Section>
          {afterZoom}
          <NumberGroups {...props} />
        </>
      )}
      {last}
    </Rows>
  );
}

/** The zooms of a level as its row says them: "5%", "2 – 8%", "Off". */
function zoomSays(numbers: MotionNumbers[], units: MotionUnit[], zooms: ZoomKind[]): string {
  const all = numbers.flatMap((n, i) => (units[i].kind ? [n.zoom[units[i].kind!]] : zooms.map((k) => n.zoom[k])));
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  return !all.length || hi <= 0 ? "Off" : lo === hi ? `${hi}%` : `${lo} – ${hi}%`;
}

/** One section type's zoom among the whole set's; a type with a setting of its own opens that instead (this slider would not reach it). */
function ZoomOf({ k, c, row }: { k: ZoomKind; c: MotionCtx; row: (k: ZoomKind, label: string, name: string) => ReactNode }) {
  const scope = useLadderScope();
  if (k === "other") return <>{row(k, "Between", "Zoom between sections")}</>;
  const own = c.fx.kinds[k];
  if (!own || scope === "clip") return <>{row(k, kindWord(k), `${kindWord(k)} zoom`)}</>;
  const pct = unitNumbers(motionChain({ kind: "kind", part: k }, c.fx, c.data, c.edit), c.fx).zoom[k];
  return (
    <Row label={kindWord(k)} aligned dot onClick={() => c.onLevel({ kind: "kind", part: k })}>
      {`${pct}% · its own`}
    </Row>
  );
}

// ---- whole set (or whole clip) --------------------------------------------------------------------------

export function SetPlace({ c, defaults, noEdit }: { c: MotionCtx; defaults?: SaveDefaults; noEdit?: ReactNode }) {
  const level: Level = { kind: "set" };
  const clip = useLadderScope() === "clip";
  const { fx, actions: a, data, shots } = c;
  // a clip lists only the section types it plays
  const parts = clip && shots.length ? data.parts.filter((p) => p.end > shots[0].start + EPS && p.start < shots[shots.length - 1].end - EPS) : data.parts;
  const kinds = kindsIn(parts);
  const between = shots.some((s) => !data.parts.some((p) => mid(s) >= p.start - EPS && mid(s) < p.end - EPS));
  const zooms: ZoomKind[] = [...kinds, ...(between || !kinds.length ? (["other"] as const) : [])];
  const stale = c.view.status === "stale" && !!c.edit && !clip;
  const cameras = c.view.motion?.cameras ?? [];
  const row = { disabled: c.disabled, describedBy: c.disabled ? c.describedBy : undefined };
  const ownKinds = kinds.filter((k) => fx.kinds[k]).length;
  return (
    <>
      {noEdit}
      {stale && <Note>Motion already follows the song map. Cuts update when you click Update cuts.</Note>}
      <Place
        c={c}
        level={level}
        places={[motionChain(level, fx, data, c.edit)]}
        write={(next, cover, what) => a.motionSet(next(0) ?? fx.motion, cover, what)}
        writePreset={(p, cover) => a.motionPreset(p, cover)}
        zooms={zooms}
        drop
        afterZoom={
          !clip &&
          c.edit &&
          kinds.length > 0 && (
            <Section title="One section type" value={ownKinds ? `${ownKinds} changed` : "Same as the set"} tip="Its own Motion, everywhere it comes up in the set">
              <div className="kind-chips">
                {kinds.map((k) => (
                  <Button key={k} size="sm" title={fx.kinds[k] ? `Its own: ${presetName(fx.kinds[k])}` : "Same as the set"} onClick={() => c.onLevel({ kind: "kind", part: k })}>
                    {kindName(k)}
                  </Button>
                ))}
              </div>
            </Section>
          )
        }
        last={
          <>
            {!clip && c.project && <EachCamera project={c.project} cameras={cameras} sharp={fx.keep_sharp ?? true} disabled={!!c.readOnly} say={a.say} />}
            <Section title="Keep sharp" value={(fx.keep_sharp ?? true) ? "On" : "Off"} tip={SHARP_TIP}>
              <KeepSharp on={fx.keep_sharp ?? true} actions={a} {...row} />
            </Section>
            {c.edit && <OwnSettings c={c} />}
          </>
        }
      />
      {/* the ⋯ menu's "Use these settings for new projects" failed: say so where it can be tried again */}
      {!clip && defaults?.state === "failed" && (
        <p className="save-state danger-text">
          Not saved for new projects.{" "}
          <Button variant="danger" size="sm" onClick={defaults.save}>
            Try again
          </Button>
        </p>
      )}
    </>
  );
}

/** What has Motion of its own under the whole set: how many, the way to each, and one button that puts them all back. */
function OwnSettings({ c }: { c: MotionCtx }) {
  const clip = useLadderScope() === "clip";
  const all = useMemo(() => motionBeneath({ kind: "set" }, c.fx, c.data, c.edit), [c.fx, c.data, c.edit]);
  const [every, setEvery] = useState(false);
  const levelOf = (b: MotionBeneath): Level | null => {
    if (b.kind === "cut") return { kind: "cut", t: b.t };
    const p = c.data.parts.find((x) => Math.abs(x.start - b.t) < EPS);
    if (b.kind === "section") return p ? { kind: "section", partId: p.id } : null;
    if (clip) return null; // a clip has no song or section type level
    if (b.kind === "kindOf") return p ? { kind: "kind", part: p.kind } : null;
    const s = c.data.songs.find((x) => Math.abs(x.start - b.t) < EPS);
    return s ? { kind: "song", songId: s.id } : null;
  };
  const shown = every ? all : all.slice(0, OWN_MAX);
  const more = all.length - shown.length;
  return (
    <Section
      title="Own Motion"
      value={all.length || "None"}
      tip="Songs, sections and cuts that don't follow the whole set"
      action={
        all.length > 0 && (
          <Button variant="ghost" size="sm" disabled={c.disabled} aria-describedby={c.disabled ? c.describedBy : undefined} onClick={c.actions.motionClear}>
            <Icon name="reset" />
            Clear all
          </Button>
        )
      }
    >
      {all.length ? (
        <>
          <ul className="row-list" aria-label="Own Motion">
            {shown.map((b) => {
              const to = levelOf(b);
              return (
                <li key={`${b.kind}:${b.t}`}>
                  {to ? (
                    <Row label={b.label} onClick={() => c.onLevel(to)}>
                      {presetName(b.value)}
                    </Row>
                  ) : (
                    <Row label={b.label}>{presetName(b.value)}</Row>
                  )}
                </li>
              );
            })}
          </ul>
          {more > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setEvery(true)}>
              {`Show ${more} more`}
            </Button>
          )}
        </>
      ) : (
        <p className="t-caption">Pick a song, section or cut on the timeline to give it its own.</p>
      )}
    </Section>
  );
}

// ---- one section type, one song, one section ------------------------------------------------------------

export function KindPlace({ c, kind }: { c: MotionCtx; kind: PartKind }) {
  const level = { kind: "kind", part: kind } as const;
  const r = effectiveMotion(level, c.fx, c.data, c.edit, c.cams);
  const parts = c.data.parts.filter((p) => p.kind === kind);
  const cuts = c.shots.filter((x) => parts.some((p) => x.end > p.start + EPS && x.start < p.end - EPS));
  const one = kindWord(kind).toLowerCase();
  return (
    <>
      <LevelFacts title={`Changes here apply to every ${one}.`}>{`${parts.length === 1 ? `1 ${one}` : `${parts.length} ${kindPlural(kind)}`} · ${plural(cutCount(cuts), "cut")}`}</LevelFacts>
      <Place
        c={c}
        level={level}
        places={[motionChain(level, c.fx, c.data, c.edit)]}
        write={(next, cover, what) => c.actions.motionKind(kind, next(0), cover, what)}
        zooms={[kind]}
        drop={c.data.drops.some((d) => parts.some((p) => inside(d.t, p)))}
        source={<Source text={r.text} note={r.note} />}
        reset={<RowReset name="Preset" text={r.text} onReset={() => c.actions.motionKind(kind, null)} disabled={c.disabled} describedBy={c.describedBy} />}
      />
    </>
  );
}

export function SongPlace({ c, songId }: { c: MotionCtx; songId: string }) {
  const song = c.data.songs.find((x) => x.id === songId);
  if (!song) return null;
  const level = { kind: "song", songId } as const;
  const r = effectiveMotion(level, c.fx, c.data, c.edit, c.cams);
  const parts = c.data.parts.filter((p) => partSong(c.data as AnalysisData, p)?.song.id === songId);
  const kinds = kindsIn(parts);
  return (
    <>
      <LevelFacts>{`${plural(parts.length, "section")} · ${plural(cutCount(shotsIn(c.shots, span(song))), "cut")}`}</LevelFacts>
      <Place
        c={c}
        level={level}
        places={[motionChain(level, c.fx, c.data, c.edit)]}
        write={(next, cover, what) => c.actions.motionSong(songId, next(0), cover, what)}
        zooms={kinds.length ? kinds : ["other"]}
        drop={c.data.drops.some((d) => inside(d.t, song))}
        source={<Source text={r.text} />}
        reset={<RowReset name="Preset" text={r.text} onReset={() => c.actions.motionSong(songId, null)} disabled={c.disabled} describedBy={c.describedBy} />}
      />
    </>
  );
}

export function SectionPlace({ c, partId }: { c: MotionCtx; partId: string }) {
  const p = c.data.parts.find((x) => x.id === partId);
  if (!p) return null;
  const level = { kind: "section", partId } as const;
  const r = effectiveMotion(level, c.fx, c.data, c.edit, c.cams);
  return (
    <Place
      c={c}
      level={level}
      places={[motionChain(level, c.fx, c.data, c.edit)]}
      write={(next, cover, what) => c.actions.motionSections([span(p)], () => next(0), cover, what)}
      zooms={[p.kind]}
      drop={c.data.drops.some((d) => inside(d.t, p))}
      source={<Source text={r.text} />}
        reset={<RowReset name="Preset" text={r.text} onReset={() => c.actions.motionSections([span(p)], () => null)} disabled={c.disabled} describedBy={c.describedBy} />}
    />
  );
}

// ---- a range, one cut -------------------------------------------------------------------------------------

/** A range writes to every section it covers; inside one section (not the whole of it), to its cuts, which lock. */
export function RangePlace({ c, range }: { c: MotionCtx; range: EditRange }) {
  const level: Level = { kind: "range", start: range.start, end: range.end };
  const parts = rangeTargets(range, c.data);
  const cuts = shotsIn(c.shots, range);
  const whole = parts.length === 1 && range.start <= parts[0].start + EPS && range.end >= parts[0].end - EPS;
  if (parts.length <= 1 && !whole && cuts.length > 0)
    return (
      <>
        <LevelFacts>{`Applies to ${plural(cutCount(cuts), "cut")}`}</LevelFacts>
        <CutsPlace c={c} cuts={cuts} level={level} />
        <p className="t-caption">Changing Motion locks these cuts.</p>
      </>
    );
  if (!parts.length) return <p className="t-label">Nothing to change here.</p>;
  return (
    <>
      <LevelFacts>{`Applies to ${plural(parts.length, "section")}`}</LevelFacts>
      <Place
        c={c}
        level={level}
        places={parts.map((p) => motionChain({ kind: "section", partId: p.id }, c.fx, c.data, c.edit))}
        write={(next, cover, what) => c.actions.motionSections(parts.map(span), (p) => next(parts.findIndex((x) => Math.abs(x.start - p.start) < EPS)), cover, what)}
        zooms={kindsIn(parts)}
        drop={c.data.drops.some((d) => parts.some((p) => inside(d.t, p)))}
      />
    </>
  );
}

function CutsPlace({ c, cuts, level, source, camera }: { c: MotionCtx; cuts: Shot[]; level: Level; source?: ReactNode; camera?: string | null }) {
  return (
    <Place
      c={c}
      level={level}
      places={cuts.map((s) => motionChain({ kind: "cut", t: mid(s) }, c.fx, c.data, c.edit))}
      write={(next, _cover, what) => c.actions.motionCuts(cuts, (s) => next(cuts.findIndex((x) => x.start === s.start)), what)}
      zooms={[]}
      drop={c.data.drops.some((d) => cuts.some((s) => inside(d.t, s)))}
      source={source}
      camera={camera}
    />
  );
}

export function CutPlace({ c, shot: s }: { c: MotionCtx; shot: Shot }) {
  const level: Level = { kind: "cut", t: s.start };
  const r = effectiveMotion(level, c.fx, c.data, c.edit, c.cams);
  const own = s.motion != null;
  const fail = c.actions.opFail;
  const lockWhy = own && !s.locked ? "Changing Motion locks the cut. A re-cut replaces this cut's Motion." : "Changing Motion locks the cut.";
  return (
    <>
      <div className="level-head">
        <p className="t-data">{fmtRange(s.start, s.end)}</p>
        <span className="cut-lock-mark" title={s.locked ? `Locked. ${lockWhy}` : lockWhy}>
          <Icon name={s.locked ? "lock" : "unlock"} />
        </span>
      </div>
      <CutsPlace c={c} cuts={[s]} level={level} camera={s.camera_id} source={<Source text={r.text} />} />
      {own && (
        <div className="btn-row">
          <Button disabled={c.disabled} aria-describedby={c.describedBy} onClick={() => c.actions.motionCuts([s], () => null)}>
            <Icon name="reset" />
            Use the section's Motion
          </Button>
        </div>
      )}
      <p className="sr-only">{lockWhy}</p>
      <Refused reason={fail && fail.op === "set_motion" ? fail.reason : null} />
    </>
  );
}

