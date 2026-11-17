/**
 * The generator controls (UX spec `<EditPanel>`, `.panel.edit-panel`): Generate edit / Re-roll, Energy,
 * the camera mix with actual shares and their reasons, Alive, the stale and footage-check notices.
 * Also the part inspector's additions (Cut every, Cameras, Re-roll this part) and the Unlock all dialog.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { ApiError } from "../api/client";
import type { CameraShare, EditNote, EditRange, EditSettings, EditView, PartRate, Project, Shot } from "../api/types";
import { cameraColor, cameraNumber, cameraReuses } from "../lib/edit";
import {
  autoRateText,
  clampPercent,
  clampTyped,
  ENERGIES,
  energyHelp,
  equalPercent,
  generateBlock,
  mixReason,
  mixTotal,
  partOverrideAt,
  PART_RATES,
  plural,
  type AnalysisBrief,
} from "../lib/editPanel";
import { recordingLabel, labelText } from "../lib/recordingLabel";
import { ALL_LOCKED, shotsIn, type EditActions } from "../lib/useEditActions";
import CamChip from "./CamChip";
import ConfirmDialog from "./ConfirmDialog";
import { ProgressBar } from "./JobProgress";
import { roleLabel } from "./Lane";
import { PanelMenu, type MenuItem } from "./SongMapActions";

/** A camera in the mix. */
export interface MixCam {
  id: string;
  n: number;
  color: string;
  reuse: boolean;
  label: string;
  role: string;
}

export function mixCameras(project: Pick<Project, "cameras">, ids: string[]): MixCam[] {
  return project.cameras
    .filter((c) => ids.includes(c.id))
    .map((c) => ({ id: c.id, n: cameraNumber(project.cameras, c.id) ?? 0, color: cameraColor(project.cameras, c.id), reuse: cameraReuses(project.cameras, c.id), label: c.label, role: c.role }));
}

/** The project's camera mix: which cameras are in it, their percent as shown (equal when the mix is empty), and whether it is empty. */
export function projectMix(project: Pick<Project, "cameras" | "sync">, view: EditView | null) {
  const shares = view?.edit?.stats.shares ?? [];
  const synced = project.cameras.filter((c) => c.recordings.some((r) => ["ok", "needs_review", "manual"].includes(project.sync[r.id]?.status ?? "")));
  const cams = mixCameras(project, shares.length ? shares.map((x) => x.camera_id) : synced.map((c) => c.id));
  const ratios = view?.settings.ratios ?? {};
  const equal = Object.keys(ratios).length === 0;
  const eq = equalPercent(cams.length);
  return { cams, equal, values: Object.fromEntries(cams.map((c) => [c.id, equal ? eq : (ratios[c.id] ?? eq)])) as Record<string, number> };
}

const COMMIT_MS = 400;

interface MixProps {
  cams: MixCam[];
  /** percent per camera, as shown (the equal share when the mix is empty) */
  values: Record<string, number>;
  /** the mix is empty: every row shows the equal share */
  equal: boolean;
  shares?: Record<string, CameraShare>;
  notes?: EditNote[];
  coverage?: Record<string, number>;
  locks?: boolean;
  disabled?: boolean;
  /** a slider, number or key change, on release / ↵ / blur / 400 ms after the last arrow key (Ruling 12) */
  onCommit: (values: Record<string, number>) => void;
  onReset?: () => void;
  idBase: string;
}

/** `.mix`: one row per camera. Sliders are independent; the total shows and "scaled to 100%" says what the engine does. */
export function MixEditor({ cams, values, equal, shares, notes = [], coverage = {}, locks = false, disabled, onCommit, onReset, idBase }: MixProps) {
  const [draft, setDraft] = useState<Record<string, number> | null>(null);
  const [typing, setTyping] = useState<{ id: string; text: string } | null>(null);
  const draftRef = useRef<Record<string, number> | null>(null);
  const timer = useRef(0);
  const down = useRef(false);
  const live = useRef({ values, onCommit });
  live.current = { values, onCommit };
  const cur = draft ?? values;

  const commit = (v: Record<string, number> | null) => {
    window.clearTimeout(timer.current);
    draftRef.current = null;
    setDraft(null);
    setTyping(null);
    if (!v) return;
    const base = live.current.values;
    if (cams.every((c) => v[c.id] === base[c.id])) return; // nothing changed
    live.current.onCommit(v);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const slide = (id: string, value: number) => {
    const next = { ...(draftRef.current ?? values), [id]: value };
    draftRef.current = next;
    setDraft(next);
    window.clearTimeout(timer.current);
    if (!down.current) timer.current = window.setTimeout(() => commit(draftRef.current), COMMIT_MS); // keys: 400 ms after the last one
  };
  const press = () => {
    down.current = true;
    window.clearTimeout(timer.current);
    const up = () => {
      down.current = false;
      commit(draftRef.current);
    };
    window.addEventListener("pointerup", up, { once: true });
    window.addEventListener("pointercancel", up, { once: true });
  };
  const typed = (id: string) => {
    if (typing?.id !== id) return;
    const n = Number(typing.text);
    if (typing.text.trim() === "" || !Number.isFinite(n)) {
      setTyping(null);
      return;
    }
    commit({ ...cur, [id]: clampTyped(n) });
  };

  const total = mixTotal(cams.map((c) => cur[c.id] ?? 0));
  return (
    <div className="mix">
      <div className="mix-head">
        <h3 className="side-sub grow">Camera mix</h3>
        <span className="muted mix-col">Target</span>
        {shares && <span className="muted mix-col mix-actual">Actual</span>}
      </div>
      <ul className="rows mix-rows">
        {cams.map((c) => {
          const share = shares?.[c.id];
          const actual = share ? Math.round(share.actual * 100) : null;
          const reason = share ? mixReason(share, { notes, coverage: coverage[c.id] ?? 1, locks }) : null;
          const name = `${c.label} ${roleLabel(c.role)}`;
          const reasonId = `${idBase}-${c.id}-why`;
          const v = cur[c.id] ?? 0;
          return (
            <li key={c.id} data-testid={`mix-${c.id}`} className="mix-item">
              <div className="mix-row">
                <CamChip n={c.n} color={c.color} reuse={c.reuse} />
                <span className="clamp mix-label">{c.label}</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={v}
                  disabled={disabled}
                  aria-label={`${name} target`}
                  aria-valuetext={`${v} percent${actual !== null ? `, actual ${actual} percent` : ""}`}
                  aria-describedby={reason ? reasonId : undefined}
                  onPointerDown={press}
                  onChange={(e) => slide(c.id, clampPercent(Number(e.target.value)))}
                  onBlur={() => commit(draftRef.current)}
                  onKeyDown={(e) => e.key === "Enter" && commit(draftRef.current)}
                />
                <input
                  type="number"
                  className="input mono pct-input"
                  min={0}
                  max={100}
                  step={1}
                  value={typing?.id === c.id ? typing.text : String(v)}
                  disabled={disabled}
                  aria-label={`${name} target percent`}
                  onChange={(e) => setTyping({ id: c.id, text: e.target.value })}
                  onBlur={() => typed(c.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") typed(c.id);
                    else if (e.key === "Escape") setTyping(null);
                  }}
                />
                <span aria-hidden="true">%</span>
                {actual !== null && <span className="mono mix-actual">{`${actual}%`}</span>}
              </div>
              {reason && (
                <p id={reasonId} className="reason mix-reason">
                  <span className="wi warn" aria-hidden="true">
                    ▲
                  </span>
                  <span>{reason}</span>
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <div className="row mix-foot">
        <span className="grow muted">{equal && !draft ? "Equal mix" : `Total ${total}%${total !== 100 ? " · scaled to 100%" : ""}`}</span>
        {onReset && !equal && (
          <button type="button" className="btn ghost" disabled={disabled} onClick={onReset}>
            Reset to equal
          </button>
        )}
      </div>
    </div>
  );
}

// ---- radiogroup ---------------------------------------------------------------------------------------

export interface RadioOption<T> {
  value: T;
  label: string;
}

/** `.segmented` radiogroup with arrow-key movement; a choice is applied at once (it commits on release). */
export function Segmented<T extends string | number | boolean | null>({ label, options, value, onChange, disabled, describedBy }: { label: string; options: RadioOption<T>[]; value: T; onChange: (v: T) => void; disabled?: boolean; describedBy?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const move = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const n = (i + d + options.length) % options.length;
    onChange(options[n].value);
    window.requestAnimationFrame(() => ref.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[n]?.focus());
  };
  return (
    <div className="segmented" role="radiogroup" aria-label={label} aria-describedby={describedBy} ref={ref}>
      {options.map((o, i) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          className="btn"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => move(e, i)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A disabled control's reason, as text beside it. */
export function Why({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="muted disabled-reason">
      {children}
    </p>
  );
}

// ---- the panel ----------------------------------------------------------------------------------------

export interface EditPanelProps {
  project: Project;
  view: EditView | null;
  error: ApiError | null;
  actions: EditActions;
  analysis: AnalysisBrief;
  /** camera id -> fraction of the set with footage */
  coverage: Record<string, number>;
  /** the selected shot(s) or part the Re-roll selection button works on */
  target: EditRange | null;
  menu: MenuItem[];
  onRetryLoad: () => void;
}

const footageNote = (project: Project, view: EditView): string[] => {
  const out: string[] = [];
  for (const [recId, st] of Object.entries(view.footage)) {
    if (st !== "failed" && st !== "no_proxy") continue;
    const cam = project.cameras.find((c) => c.recordings.some((r) => r.id === recId));
    const rec = cam?.recordings.find((r) => r.id === recId);
    if (!cam || !rec) continue;
    const who = `${cam.label} ${labelText(recordingLabel(rec, cam, project))}`;
    out.push(st === "failed" ? `Footage check failed for ${who}. Its shots count as usable. Retry from the jobs menu.` : `${who} has no proxy yet, so it isn't checked.`);
  }
  return out;
};

/** Per-camera cameras of the edit, or (before an edit) the synced ones. */
export function EditPanel({ project, view, error, actions: a, analysis, coverage, target, menu, onRetryLoad }: EditPanelProps) {
  const uid = useId();
  const [showMix, setShowMix] = useState(false);
  if (!view)
    return (
      <section className="panel edit-panel" aria-label="Edit controls">
        <div className="panel-head">
          <h2 className="grow side-title">Edit</h2>
        </div>
        <div className="panel-body">
          {error && (
            <div className="notice error">
              <p className="grow">Couldn't load the edit.</p>
              <button type="button" className="btn" onClick={onRetryLoad}>
                Retry
              </button>
            </div>
          )}
        </div>
      </section>
    );

  const edit = view.edit;
  const shots: Shot[] = edit?.shots ?? [];
  const settings: EditSettings = view.settings;
  const blocked = a.blocked;
  const lockedN = shots.filter((s) => s.locked).length;
  const allLocked = shots.length > 0 && lockedN === shots.length;
  const shares = edit?.stats.shares ?? [];
  const oneCamera = !!edit && shares.length === 1;
  const { cams, equal, values } = projectMix(project, view);
  const shareMap = Object.fromEntries(shares.map((s) => [s.camera_id, s]));
  const block = !edit ? generateBlock(view, analysis) : null;
  const unreadable = !edit && view.warning?.code === "edit_unreadable";
  const footage = Object.values(view.footage);
  const checking = footage.some((s) => s === "running" || s === "pending");
  const checked = footage.filter((s) => s !== "running" && s !== "pending").length;
  const stale = view.status === "stale" && !!edit;
  const notes = (edit?.notes ?? []).filter((n) => n.camera_id === null || !shareMap[n.camera_id]);
  const picks = target ? shotsIn(shots, target) : [];
  const targetLocked = picks.length > 0 && picks.every((s) => s.locked);
  const energyOff = oneCamera || !!blocked;
  const reasonIds = { all: `${uid}-all`, sel: `${uid}-sel`, gen: `${uid}-gen`, energy: `${uid}-energy` };

  const energy = (
    <div className="stack-tight">
      <div className="row">
        <span className="muted term">Energy</span>
        <Segmented label="Energy" options={ENERGIES.map((e) => ({ value: e.value as number, label: e.label }))} value={settings.energy} onChange={(v) => a.setEnergy(v as 0.5 | 1 | 2)} disabled={energyOff} describedBy={energyOff ? reasonIds.energy : undefined} />
      </div>
      {oneCamera ? <Why id={reasonIds.energy}>Needs two cameras with footage.</Why> : blocked ? <Why id={reasonIds.energy}>{blocked}</Why> : <p className="muted help">{energyHelp(settings.energy)}</p>}
    </div>
  );
  const mix = (
    <MixEditor
      idBase={uid}
      cams={cams}
      values={values}
      equal={equal}
      shares={edit ? shareMap : undefined}
      notes={edit?.notes}
      coverage={coverage}
      locks={lockedN > 0}
      disabled={!!blocked}
      onCommit={a.setRatios}
      onReset={() => a.setRatios({})}
    />
  );

  return (
    <section className="panel edit-panel" aria-label="Edit controls">
      <div className="panel-head">
        <h2 className="grow side-title">Edit</h2>
        {stale && <span className="badge review">Out of date</span>}
        {edit && <PanelMenu items={menu} readOnly={!!blocked} reason={blocked ?? ""} label="Edit actions" />}
      </div>
      <div className="panel-body stack">
        {unreadable && (
          <p className="reason">
            <span className="wi warn" aria-hidden="true">
              ▲
            </span>
            The saved edit couldn't be read. Generate edit to make a new one.
          </p>
        )}

        {a.genFail && (
          <div className="notice error stack-tight">
            <div className="grow">
              <p>{edit ? "Couldn't generate the edit. Your last edit is unchanged." : "Couldn't generate the edit. Retry, or check the jobs menu."}</p>
              {a.genFail.detail && <p className="muted">{`Why: ${a.genFail.detail}`}</p>}
            </div>
            <button type="button" className="btn" disabled={!!blocked} onClick={a.retryGenerate}>
              Retry
            </button>
          </div>
        )}

        {!edit && (
          <div className="stack">
            {!block && !unreadable && <p className="muted">{`Cuts on the beat, faster into drops, from ${plural(cams.length, "synced camera")}.`}</p>}
            <div className="stack-tight">
              <button
                type="button"
                className="btn primary"
                disabled={!!block || !!blocked || a.generating}
                aria-describedby={block ? reasonIds.gen : blocked ? reasonIds.gen : undefined}
                onClick={a.generate}
              >
                {a.generating ? "Generating…" : "Generate edit"}
              </button>
              {(block || blocked) && (
                <Why id={reasonIds.gen}>
                  {blocked ?? block?.text}
                  {!blocked && block?.link && (
                    <>
                      {" "}
                      <Link to={`/p/${project.id}/sync`}>Go to sync review</Link>
                    </>
                  )}
                </Why>
              )}
            </div>
            {!block && (
              <>
                {energy}
                {showMix ? (
                  mix
                ) : (
                  <div className="row">
                    <span className="grow muted">{equal ? "Camera mix: equal" : "Camera mix: set"}</span>
                    <button type="button" className="btn ghost" onClick={() => setShowMix(true)}>
                      Change
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {edit && (
          <>
            {stale && (
              <div className="notice stack-tight">
                <div className="grow stack-tight">
                  <p>Music, sync or footage check changed since this edit.</p>
                  <button type="button" className="btn primary" disabled={!!blocked || a.generating} onClick={a.updateEdit}>
                    Update edit
                  </button>
                  <p className="muted">Locked shots stay.</p>
                </div>
              </div>
            )}
            {checking && (
              <div className="notice stack-tight">
                <div className="grow stack-tight">
                  <p className="row">
                    <span className="wi info" aria-hidden="true">
                      ⓘ
                    </span>
                    <span>{`Checking footage · ${checked} of ${footage.length}`}</span>
                  </p>
                  <ProgressBar pct={footage.length ? (checked / footage.length) * 100 : 0} label="Footage check" />
                  <p className="muted">Black or blocked footage isn't skipped yet. Update the edit when the check finishes.</p>
                </div>
              </div>
            )}
            {oneCamera && (
              <p className="reason info">
                <span className="wi info" aria-hidden="true">
                  ⓘ
                </span>
                <span className="sr-only">Note: </span>
                <span>One camera: nothing to cut between. Sync another camera to get cuts.</span>
              </p>
            )}

            <div className="stack-tight">
              <div className="row wrap">
                {target && (
                  <button type="button" className="btn" disabled={!!blocked || targetLocked} aria-describedby={blocked || targetLocked ? reasonIds.sel : undefined} onClick={() => a.rerollRange(target)}>
                    Re-roll selection
                  </button>
                )}
                <button type="button" className="btn" disabled={!!blocked || allLocked} aria-describedby={blocked || allLocked ? reasonIds.all : undefined} onClick={a.rerollAll}>
                  Re-roll all
                </button>
              </div>
              {blocked ? (
                <Why id={reasonIds.all}>{blocked}</Why>
              ) : allLocked ? (
                <Why id={reasonIds.all}>{ALL_LOCKED}</Why>
              ) : null}
              {target && targetLocked && !blocked && <Why id={reasonIds.sel}>{ALL_LOCKED}</Why>}
              {lockedN > 0 && !allLocked && <p className="muted help">{`${lockedN} locked ${lockedN === 1 ? "shot stays" : "shots stay"}.`}</p>}
              {lockedN > 0 && allLocked && <p className="muted help">{`${lockedN} locked ${lockedN === 1 ? "shot stays" : "shots stay"}.`}</p>}
            </div>

            {energy}
            {!oneCamera && cams.length > 0 && mix}

            <div className="stats stack-tight">
              <p className="alive">{`Alive ${Math.round(edit.stats.alive)}`}</p>
              <p className="muted help">How much moves on screen, 0–100.</p>
              <p className="muted">{`${plural(edit.stats.shots, "shot")} · median ${edit.stats.median_shot_beats} beats`}</p>
            </div>
          </>
        )}

        {(notes.length > 0 || footageNote(project, view).length > 0) && (
          <ul className="reasons">
            {[...notes.map((n) => n.text), ...footageNote(project, view)].map((t) => (
              <li key={t} className="reason info">
                <span className="wi info" aria-hidden="true">
                  ⓘ
                </span>
                <span className="sr-only">Note: </span>
                <span>{t}</span>
              </li>
            ))}
          </ul>
        )}

        <p className="save-state muted" data-testid="edit-save">
          {a.busy ?? (a.saveFail ? (a.saveFail === "Retry" ? "Not saved. Retry" : `Not saved. ${a.saveFail}`) : a.changed && edit ? "Saved" : "")}
        </p>
      </div>
    </section>
  );
}

// ---- Unlock all dialog --------------------------------------------------------------------------------

export function UnlockDialog({ actions }: { actions: EditActions }) {
  const ask = actions.unlockAsk;
  if (!ask) return null;
  return (
    <ConfirmDialog title="Unlock all shots?" confirmLabel="Unlock all" tone="default" onConfirm={actions.confirmUnlock} onCancel={actions.cancelUnlock}>
      {`${plural(ask.k, "locked shot")} can then change on the next re-roll. You can undo this.`}
    </ConfirmDialog>
  );
}

// ---- part inspector additions --------------------------------------------------------------------------

interface PartProps {
  part: { start: number; end: number; kind: import("../api/types").PartKind };
  settings: EditSettings;
  cams: MixCam[];
  /** the project mix as percent per camera: seeds Custom */
  projectMix: Record<string, number>;
  shots: Shot[];
  actions: EditActions;
}

type RateValue = PartRate | null;

/** "Cut every", "Cameras" and "Re-roll this part", below the 2a part panel. */
export function PartControls({ part, settings, cams, projectMix, shots, actions: a }: PartProps) {
  const uid = useId();
  const range: EditRange = { start: part.start, end: part.end };
  const ov = partOverrideAt(settings.part_overrides, part);
  const rate: RateValue = ov?.rate ?? null;
  const custom = !!ov?.ratios;
  const blocked = a.blocked;
  const inPart = shotsIn(shots, range);
  const allLocked = inPart.length > 0 && inPart.every((s) => s.locked);
  const reroll = blocked ?? (allLocked ? ALL_LOCKED : inPart.length === 0 ? "No shots in this part yet." : null);
  const values = Object.fromEntries(cams.map((c) => [c.id, ov?.ratios?.[c.id] ?? projectMix[c.id] ?? 0]));
  return (
    <div className="stack part-controls">
      <div className="stack-tight">
        <div className="row">
          <h3 className="side-sub">Cut every</h3>
        </div>
        <div className="row">
          <Segmented<RateValue>
            label="Cut every"
            options={[{ value: null, label: "Auto" }, ...PART_RATES.map((r) => ({ value: r as RateValue, label: String(r) }))]}
            value={rate}
            onChange={(v) => a.setPart(range, { rate: v })}
            disabled={!!blocked}
          />
          <span className="muted">beats</span>
        </div>
        <p className="muted help">{rate === null ? autoRateText(part.kind, settings.energy) : `Every ${rate} beats in this part.`}</p>
      </div>
      <div className="stack-tight">
        <div className="row">
          <h3 className="side-sub">Cameras</h3>
        </div>
        <Segmented<boolean>
          label="Cameras"
          options={[
            { value: false, label: "Project mix" },
            { value: true, label: "Custom" },
          ]}
          value={custom}
          onChange={(v) => a.setPart(range, { ratios: v ? projectMix : null })}
          disabled={!!blocked || cams.length < 2}
        />
        {custom && cams.length > 0 && <MixEditor idBase={uid} cams={cams} values={values} equal={false} disabled={!!blocked} onCommit={(v) => a.setPart(range, { ratios: v })} />}
      </div>
      <div className="stack-tight">
        <button type="button" className="btn" disabled={!!reroll} aria-describedby={reroll ? `${uid}-rr` : undefined} onClick={() => a.rerollRange(range)}>
          Re-roll this part
        </button>
        {reroll && <Why id={`${uid}-rr`}>{reroll}</Why>}
      </div>
    </div>
  );
}
