/**
 * The generator controls (UX spec `<EditPanel>`, `.panel.edit-panel`): Generate edit / Re-cut, Energy,
 * the camera mix with actual shares and their reasons, Alive, the stale and footage-check notices.
 * Also the part inspector's additions (Cut every, Cameras, Re-cut this section) and the Unlock all dialog.
 */
import { IssueList } from "./IssueList";
import { SCREEN_ACTIONS, useMenuHandler } from "../lib/appMenu";
import { Icon } from "../ui/Icon";
import { SlowNote } from "../ui/SlowNote";
import { memo, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { ApiError } from "../api/client";
import type { CameraShare, EditNote, EditRange, EditSettings, EditView, PartRate, Project, Shot } from "../api/types";
import { cameraColor, cameraNumber, cameraReuses } from "../lib/edit";
import {
  autoRateText,
  clampPercent,
  ENERGIES,
  energyHelp,
  equalPercent,
  generateBlock,
  mixReason,
  partOverrideAt,
  PART_RATES,
  plural,
  type AnalysisBrief,
} from "../lib/editPanel";
import { recordingLabel, labelText } from "../lib/recordingLabel";
import { ALL_LOCKED, SAVE_AGAIN, shotsIn, type EditActions } from "../lib/useEditActions";
import { Segmented, type RadioOption } from "../ui/Segmented";
import ConfirmDialog from "./ConfirmDialog";
import { ProgressBar } from "./JobProgress";
import { roleLabel } from "./Lane";
import { useWindowDrag } from "./useWindowDrag";
import { PanelMenu, type MenuItem } from "./SongMapActions";
import { RateSection, ReasonButton } from "./cuts/controls";
import { Note } from "./Note";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { Panel } from "../ui/Panel";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { Skeleton } from "../ui/Skeleton";
import { StatusDot } from "../ui/StatusDot";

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
  /** the visible reason the controls are disabled (linked by aria-describedby) */
  describedBy?: string;
  /** the project this mix belongs to, and the project now: a pending change is flushed on unmount only for the same one */
  scope: string;
  getScope: () => string;
  /** the word before the bar ("Cameras"); "" leaves the space empty (under a Set mix / Own mix choice) */
  label?: string;
}

/** Each camera's share of 100, rounded, the last one taking the rounding (the bar always fills). */
export function normalizeMix(cams: { id: string }[], values: Record<string, number>): Record<string, number> {
  const raw = cams.map((c) => Math.max(0, values[c.id] ?? 0));
  const total = raw.reduce((a, b) => a + b, 0);
  const out: Record<string, number> = {};
  let left = 100;
  cams.forEach((c, i) => {
    const v = i === cams.length - 1 ? left : total ? Math.round((raw[i] / total) * 100) : Math.round(100 / cams.length);
    out[c.id] = Math.max(0, v);
    left -= out[c.id];
  });
  return out;
}

/**
 * `.mix`: one bar split between the cameras. Each divider is a slider (its value is where it sits, 0–100):
 * drag it, or arrow keys in steps of 5. A change commits on release / ↵ / blur / 400 ms after the last
 * arrow key (Ruling 12). Under the bar, only what needs saying: a share far off the ask, and why.
 */
export function MixEditor({ cams, values, equal, shares, notes = [], coverage = {}, locks = false, disabled, onCommit, onReset, idBase, describedBy, scope, getScope, label = "Cameras" }: MixProps) {
  const [draft, setDraft] = useState<Record<string, number> | null>(null);
  const draftRef = useRef<Record<string, number> | null>(null);
  const timer = useRef(0);
  const down = useRef(false);
  const startDrag = useWindowDrag();
  const live = useRef({ values, onCommit, getScope });
  live.current = { values, onCommit, getScope };
  const cur = draft ?? normalizeMix(cams, values);

  const commit = (v: Record<string, number> | null) => {
    window.clearTimeout(timer.current);
    draftRef.current = null;
    setDraft(null);
    if (!v) return;
    const base = normalizeMix(cams, live.current.values);
    if (cams.every((c) => v[c.id] === base[c.id])) return; // nothing changed
    live.current.onCommit(v);
  };
  // a pending arrow-key change is not lost when the mix goes away (another selection); never into another project
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      const v = draftRef.current;
      if (v && live.current.getScope() === scope) live.current.onCommit(v);
    },
    [scope],
  );

  // where each divider sits: the running total up to and including camera i
  const cum = cams.map((_, i) => cams.slice(0, i + 1).reduce((a, c) => a + (cur[c.id] ?? 0), 0));
  const move = (i: number, x: number) => {
    const lo = i === 0 ? 0 : cum[i - 1];
    const hi = i + 1 < cams.length - 1 ? cum[i + 1] : 100;
    const at = Math.min(hi, Math.max(lo, clampPercent(x)));
    const next = [...cum];
    next[i] = at;
    const v: Record<string, number> = {};
    cams.forEach((c, k) => (v[c.id] = (k === cams.length - 1 ? 100 : next[k]) - (k === 0 ? 0 : next[k - 1])));
    draftRef.current = v;
    setDraft(v);
    window.clearTimeout(timer.current);
    if (!down.current) timer.current = window.setTimeout(() => commit(draftRef.current), COMMIT_MS); // keys: 400 ms after the last one
  };
  const press = () => {
    down.current = true;
    window.clearTimeout(timer.current);
    startDrag({
      up: () => commit(draftRef.current),
      // taken away mid-drag: the mix goes back to what is saved
      cancel: () => {
        draftRef.current = null;
        setDraft(null);
      },
      end: () => {
        down.current = false;
      },
    });
  };

  const info = cams.map((c) => {
    const share = shares?.[c.id];
    const actual = share ? Math.round(share.actual * 100) : null;
    const reason = share ? mixReason(share, { notes, coverage: coverage[c.id] ?? 1, locks }) : null;
    return { c, actual, reason, name: `${c.label} ${roleLabel(c.role)}`, reasonId: `${idBase}-${c.id}-why` };
  });
  const notesShown = info.filter((x) => x.reason || (x.actual !== null && Math.abs(x.actual - (cur[x.c.id] ?? 0)) >= 3));
  return (
    <div className="mix">
      <Row label={label} aligned>
        <div className={`mix-bar${disabled ? " disabled" : ""}`}>
          {info.map(({ c }) => {
            const v = cur[c.id] ?? 0;
            return (
              <div key={c.id} data-testid={`mix-${c.id}`} className="mix-seg" style={{ width: `${v}%`, ["--cam" as string]: c.color }} title={`${c.label}: ${v}%`}>
                {/* "2 · 33%" while the segment has room, just "2" when it is narrow, nothing when it is a sliver
                    (each segment is a size container: see fix-panels.css); the full share is the title and aria-valuetext */}
                {v > 0 && (
                  <span className="mix-seg-label" aria-hidden="true">
                    {c.n}
                    <span className="mix-seg-pct">{` · ${v}%`}</span>
                  </span>
                )}
              </div>
            );
          })}
          {info.slice(0, -1).map(({ c, actual, reason, name, reasonId }, i) => {
            const v = cur[c.id] ?? 0;
            return (
              <input
                key={c.id}
                type="range"
                className="mix-handle"
                min={0}
                max={100}
                step={5}
                value={cum[i]}
                disabled={disabled}
                aria-label={`${name} target`}
                aria-valuetext={`${v} percent${actual !== null ? `, actual ${actual} percent` : ""}`}
                aria-describedby={reason ? reasonId : disabled ? describedBy : undefined}
                onPointerDown={press}
                onChange={(e) => move(i, Number(e.target.value))}
                onBlur={() => commit(draftRef.current)}
                onKeyDown={(e) => e.key === "Enter" && commit(draftRef.current)}
              />
            );
          })}
        </div>
      </Row>
      {onReset && !equal && (
        <Button variant="ghost" size="sm" disabled={disabled} aria-describedby={disabled ? describedBy : undefined} onClick={onReset}>
          <Icon name="reset" />
          Reset camera mix
        </Button>
      )}
      {/* one quiet line, whatever the camera count: what the cut came to, in bar order, with a dot when something
          pulls a camera off its ask; each camera's figure and reason are its tooltip and screen-reader text */}
      {notesShown.length > 0 && (
        <p className="t-caption mix-now-line" title={info.map(({ c, actual, reason }) => `${c.label}: ${actual ?? cur[c.id] ?? 0}% in the cut${reason ? `. ${reason}` : ""}`).join("\n")}>
          {info.some((x) => x.reason) && <StatusDot kind="review" />}
          <span aria-hidden="true">{`In the cut: ${info.map(({ c, actual }) => actual ?? cur[c.id] ?? 0).join(", ")}%`}</span>
        </p>
      )}
      {notesShown.length > 0 && (
        <ul className="sr-only mix-rows">
          {notesShown.map(({ c, actual, reason, reasonId }) => (
            <li key={c.id} className="mix-item">
              {actual !== null && Math.abs(actual - (cur[c.id] ?? 0)) >= 3 && <span className="mix-now">{`${c.label} in the cut now: ${actual}%`}</span>}
              {reason && (
                <span id={reasonId} className="mix-reason">
                  {` ${reason}`}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---- radiogroup ---------------------------------------------------------------------------------------

export { Segmented };
export type { RadioOption };

/** A disabled control's reason, as text beside it. */
export function Why({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="t-caption disabled-reason">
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
  /** the selected shot(s) or part the Re-cut selection button works on */
  target: EditRange | null;
  menu: MenuItem[];
  onRetryLoad: () => void;
  /** the step the panel is shown on: Cuts has the generator controls, Motion the Motion ladder */
  step: PanelStep;
  /** the editing ladder: on Cuts (with an edit) the CutsPanel in place of Re-cut, Energy and the mix; on Motion the MotionPanel */
  ladder?: (blockedId: string | undefined, engineDown: boolean) => ReactNode;
  /** the playhead to a moment (a row of "things to look at") */
  onJump?: (t: number) => void;
}

export type PanelStep = "cuts" | "motion";

/** The panel's region name and title on each step (tests and the tours find the panel by these). */
const PANEL_NAME: Record<PanelStep, { label: string; title: string }> = {
  cuts: { label: "Edit controls", title: "Cuts" },
  motion: { label: "Motion controls", title: "Motion" },
};

const footageNote = (project: Project, view: EditView): string[] => {
  const out: string[] = [];
  for (const [recId, st] of Object.entries(view.footage)) {
    if (st !== "failed" && st !== "no_proxy") continue;
    const cam = project.cameras.find((c) => c.recordings.some((r) => r.id === recId));
    const rec = cam?.recordings.find((r) => r.id === recId);
    if (!cam || !rec) continue;
    const who = `${cam.label} ${labelText(recordingLabel(rec, cam, project))}`;
    out.push(st === "failed" ? `Footage check failed for ${who}. Its footage counts as usable. Try again from the jobs list.` : `${who} has no preview yet, so it isn't checked.`);
  }
  return out;
};

/** The whole-cut actions of the panel's ⋯ menu: shown on Cuts, never in the Motion panel. */
const CUTS_ACTIONS = new Set(["Re-cut all", "Unlock all cuts…", "Reset camera mix"]);

/** Per-camera cameras of the edit, or (before an edit) the synced ones. */
function EditPanelImpl({ project, view, error, actions: a, analysis, coverage, target, menu, onRetryLoad, step, ladder, onJump }: EditPanelProps) {
  const uid = useId();
  const name = PANEL_NAME[step];
  const onCuts = step === "cuts";
  // the app menu's Re-cut All Cuts
  useMenuHandler(SCREEN_ACTIONS.rerollAll, onCuts && view?.edit && !a.blocked ? a.rerollAll : null);
  if (!view)
    return (
      <Panel className="edit-panel" title={name.title} label={error ? name.label : `${name.title}, loading`} icon={step}>
        {error ? (
          <Notice tone="error" action={{ label: "Try again", onClick: onRetryLoad }}>
            Couldn't load your cuts.
          </Notice>
        ) : (
          <div className="group" aria-busy="true">
            <span className="sr-only" role="status">
              Loading your cuts
            </span>
            <Skeleton height={32} />
            <Skeleton height={64} />
            <Skeleton height={64} />
            <SlowNote />
          </div>
        )}
      </Panel>
    );

  const edit = view.edit;
  const shots: Shot[] = edit?.shots ?? [];
  const lockedN = shots.filter((s) => s.locked).length;
  const allLocked = shots.length > 0 && lockedN === shots.length;
  const picks = target ? shotsIn(shots, target) : [];
  const targetLocked = picks.length > 0 && picks.every((s) => s.locked);
  const settings: EditSettings = view.settings;
  const blocked = a.blocked;
  const shares = edit?.stats.shares ?? [];
  // the engine's rule (one camera with usable footage): the panel then shows that note itself, once
  const oneNote = edit?.notes.find((n) => n.code === "one_camera") ?? null;
  const oneCamera = !!oneNote;
  const { cams, equal, values } = projectMix(project, view);
  const shareMap = Object.fromEntries(shares.map((s) => [s.camera_id, s]));
  // the engine says the edit is blocked (edit or not); a.blocked then carries the same text
  const block = generateBlock(view, analysis);
  const engineDown = !!blocked && blocked !== block?.text;
  const unreadable = !edit && view.warning?.code === "edit_unreadable";
  const footage = Object.values(view.footage);
  const checking = footage.some((s) => s === "running" || s === "pending");
  const checked = footage.filter((s) => s !== "running" && s !== "pending").length;
  const stale = view.status === "stale" && !!edit;
  const notes = (edit?.notes ?? []).filter((n) => n !== oneNote && (n.camera_id === null || !shareMap[n.camera_id]));
  const energyOff = oneCamera || !!blocked;
  const reasonIds = { gen: `${uid}-gen`, energy: `${uid}-energy`, blocked: `${uid}-blocked` };
  const bid = blocked ? reasonIds.blocked : undefined;
  const notesList = [...notes.map((n) => n.text), ...footageNote(project, view)];

  // the Motion step's panel holds Motion's actions only: re-cutting, unlocking and the camera mix belong to Cuts
  const motionMenu = menu.filter((m) => !CUTS_ACTIONS.has(m.label));

  // the saving line: nothing to say, no line
  const saveLine = a.fxSave
    ? null
    : (a.busy ??
      (a.saveFail ? (
        <>
          {a.saveFail === SAVE_AGAIN ? "Not saved. " : `Not saved. ${a.saveFail}`}
          {a.saveFail === SAVE_AGAIN && (
            <Button variant="danger" size="sm" onClick={a.retrySave}>
              Try again
            </Button>
          )}
        </>
      ) : a.changed && edit ? (
        "Saved"
      ) : null));

  // before an edit, and while the song map can't say what the levels hold: Energy and the cameras for the whole set
  const plain = (
    <div className="group">
      <Row label="Energy" aligned>
        <Segmented
          label="Energy"
          options={ENERGIES.map((e) => ({ value: e.value as number, label: e.label, title: energyHelp(e.value) }))}
          value={settings.energy}
          onChange={(v) => a.setEnergy(v as 0.5 | 1 | 2)}
          disabled={energyOff}
          describedBy={oneCamera ? reasonIds.energy : bid}
        />
      </Row>
      {oneCamera && <Why id={reasonIds.energy}>Needs two cameras with footage.</Why>}
      {!oneCamera && cams.length > 0 && (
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
          describedBy={bid}
          scope={project.id}
          getScope={a.projectId}
          onCommit={a.setRatios}
          onReset={() => a.setRatios({})}
        />
      )}
    </div>
  );

  const foot = !onCuts ? undefined : !edit ? (
    <>
      <Button variant="primary" size="lg" disabled={!!block || !!blocked} busy={a.generating} busyLabel="Making cuts…" aria-describedby={block && !engineDown ? reasonIds.gen : bid} onClick={a.generate}>
        Make cuts
      </Button>
      {block && !engineDown && (
        <Why id={reasonIds.gen}>
          {block.text}
          {block.link && (
            <>
              {" "}
              <Link to={`/p/${project.id}/sync`}>Go to Sync</Link>
            </>
          )}
        </Why>
      )}
      {!block && !unreadable && (
        <p className="t-caption" title={`Cuts on the beat, faster into drops, from ${plural(cams.length, "camera")} in time with the music.`}>
          {`From ${plural(cams.length, "camera")}, on the beat`}
        </p>
      )}
    </>
  ) : (
    <>
      {stale && (
        <Button variant="primary" size="lg" title="Locked cuts stay." disabled={!!blocked || a.generating} aria-describedby={bid} onClick={a.updateEdit}>
          Update cuts
        </Button>
      )}
      <p className="t-caption" title={`Liveliness ${Math.round(edit.stats.alive)} of 100: how much moves on screen.`}>
        {/* one shot has no pace, and without a beat (the engine's no_cuts) there is nothing to count in */}
        {edit.stats.shots > 1 && !edit.notes.some((n) => n.code === "no_cuts") && `A cut about every ${plural(Math.max(1, Math.round(edit.stats.median_shot_beats)), "beat")}`}
        <span className="sr-only">{` · liveliness ${Math.round(edit.stats.alive)} of 100`}</span>
      </p>
    </>
  );

  return (
    <Panel
      className="edit-panel"
      title={name.title}
      label={name.label}
      icon={step}
      // on Motion the menu holds Motion's actions only (a lone one becomes a plain button)
      actions={
        <>
          {stale && <Badge tone="review">Out of date</Badge>}
          {edit && <PanelMenu items={onCuts ? menu : motionMenu} readOnly={!!blocked} reason={blocked ?? ""} label="Panel actions" />}
        </>
      }
      foot={foot}
    >
      {blocked && (edit || engineDown) && (
        <Why id={reasonIds.blocked}>
          {blocked}
          {!engineDown && block?.link && (
            <>
              {" "}
              <Link to={`/p/${project.id}/sync`}>Go to Sync</Link>
            </>
          )}
        </Why>
      )}
      {onCuts && unreadable && <Note level="warn">The saved cuts couldn't be read. Make cuts to start again.</Note>}

      {onCuts && a.genFail && (
        <Notice
          tone="error"
          action={{ label: "Try again", onClick: a.retryGenerate, disabled: !!blocked }}
        >
          Couldn't make the cuts.
          <details className="reason-why warn-more">
            <summary>Details</summary>
            <p>{edit ? "Your last cuts are unchanged." : "Try again, or check the jobs list."}</p>
            {a.genFail.detail && <p>{`Why: ${a.genFail.detail}`}</p>}
          </details>
        </Notice>
      )}

      {!onCuts && ladder?.(bid, engineDown)}

      {onCuts && !edit && !block && plain}

      {onCuts && edit && (
        <>
          {stale && (
            <p className="t-label" title="Songs, drops, sections, sync or the footage check changed since these cuts were made.">
              The song map or sync changed<span className="sr-only">: songs, drops, sections, sync or the footage check changed since these cuts were made.</span>
            </p>
          )}
          {checking && (
            <div className="group" title="Black or blocked footage isn't skipped yet. Update your cuts when the check finishes.">
              <Row label="Checking footage">
                <span className="t-data">{`${checked} of ${footage.length}`}</span>
              </Row>
              <ProgressBar pct={footage.length ? (checked / footage.length) * 100 : 0} label="Footage check" />
              <span className="sr-only">Black or blocked footage isn't skipped yet. Update your cuts when the check finishes.</span>
            </div>
          )}
          {oneCamera && <Note>{oneNote?.text}</Note>}
          <IssueList issues={view.issues} onJump={(t) => onJump?.(t)} />
          <div className={stale ? "stale-dim" : undefined}>
            {ladder ? (
              ladder(bid, engineDown)
            ) : (
              <div className="sections">
                {plain}
                <div className="group" data-tour="reroll">
                  <div className="btn-row">
                    {target && <ReasonButton label="Re-cut selection" reason={targetLocked ? ALL_LOCKED : null} blockedId={bid} onClick={() => a.rerollRange(target)} />}
                    <ReasonButton icon="reroll" label="Re-cut all" reason={allLocked ? ALL_LOCKED : null} blockedId={bid} onClick={a.rerollAll} />
                  </div>
                  {lockedN > 0 && <p className="t-caption">{`${lockedN} locked ${lockedN === 1 ? "cut stays" : "cuts stay"}.`}</p>}
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {onCuts && notesList.length > 0 && (
        <ul className="reasons">
          {notesList.map((t) => (
            <Note as="li" key={t}>
              {t}
            </Note>
          ))}
        </ul>
      )}

      {saveLine && (
        <p className="save-state t-caption" data-testid="edit-save">
          {saveLine}
        </p>
      )}
    </Panel>
  );
}

export const EditPanel = memo(EditPanelImpl);

// ---- Unlock all dialog --------------------------------------------------------------------------------

export function UnlockDialog({ actions }: { actions: EditActions }) {
  const ask = actions.unlockAsk;
  if (!ask) return null;
  return (
    <ConfirmDialog title={ask.all ? "Unlock all cuts?" : "Unlock these cuts?"} confirmLabel={ask.all ? "Unlock all" : "Unlock"} tone="default" onConfirm={actions.confirmUnlock} onCancel={actions.cancelUnlock}>
      {`${plural(ask.k, `locked cut`)} can then change on the next re-cut. You can undo this.`}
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
  projectId: string;
}

type RateValue = PartRate | null;

/** "Cut every", "Cameras" and "Re-cut this section", below the 2a part panel. */
function PartControlsImpl({ part, settings, cams, projectMix, shots, actions: a, projectId }: PartProps) {
  const uid = useId();
  const range: EditRange = { start: part.start, end: part.end };
  const ov = partOverrideAt(settings.part_overrides, part);
  const rate: RateValue = ov?.rate ?? null;
  const custom = !!ov?.ratios;
  const blocked = a.blocked;
  const inPart = shotsIn(shots, range);
  const allLocked = inPart.length > 0 && inPart.every((s) => s.locked);
  const reroll = blocked ?? (allLocked ? ALL_LOCKED : inPart.length === 0 ? "No cuts in this section yet." : null);
  const values = Object.fromEntries(cams.map((c) => [c.id, ov?.ratios?.[c.id] ?? projectMix[c.id] ?? 0]));
  const oneCam = cams.length < 2;
  const bid = blocked ? `${uid}-blocked` : undefined;
  const camId = oneCam ? `${uid}-onecam` : bid;
  return (
    <div className="sections">
      {blocked && <Why id={`${uid}-blocked`}>{blocked}</Why>}
      <RateSection>
        <div className="seg-unit">
          <Segmented<RateValue>
            label="Cut every"
            options={[{ value: null, label: "Auto" }, ...PART_RATES.map((r) => ({ value: r as RateValue, label: String(r) }))]}
            value={rate}
            onChange={(v) => a.setPart(range, { rate: v })}
            disabled={!!blocked}
            describedBy={bid}
          />
          <span className="t-label">beats</span>
        </div>
        <p className="sr-only">{rate === null ? autoRateText(part.kind, settings.energy) : `Every ${rate} beats in this section.`}</p>
      </RateSection>
      <Section title="Cameras">
        <Segmented<boolean>
          label="Cameras"
          options={[
            { value: false, label: "Set mix" },
            { value: true, label: "Own mix" },
          ]}
          value={custom}
          onChange={(v) => a.setPart(range, { ratios: v ? projectMix : null })}
          disabled={!!blocked || oneCam}
          describedBy={camId}
        />
        {oneCam && <Why id={`${uid}-onecam`}>Needs two cameras with footage.</Why>}
        {custom && cams.length > 0 && <MixEditor label="" idBase={uid} cams={cams} values={values} equal={false} disabled={!!blocked} describedBy={bid} scope={projectId} getScope={a.projectId} onCommit={(v) => a.setPart(range, { ratios: v })} />}
      </Section>
      <div className="btn-row">
        <Button disabled={!!reroll} aria-describedby={blocked ? bid : reroll ? `${uid}-rr` : undefined} onClick={() => a.rerollRange(range)}>
          <Icon name="reroll" />
          Re-cut this section
        </Button>
        {reroll && !blocked && <Why id={`${uid}-rr`}>{reroll}</Why>}
      </div>
    </div>
  );
}
export const PartControls = memo(PartControlsImpl);
