/**
 * The Motion panel's editing ladder (Phase 4c): "Editing" with crumbs from the whole set down to one
 * cut, and the Motion of the level shown. It sits inside the panel beside the video on the Motion step
 * (EditPanel). The selection picks the level, as on Cuts; a crumb or a Section types row moves it until
 * the selection changes. With no edit yet the whole set shows, disabled, with the reason.
 */
import { memo, useId, useMemo } from "react";
import type { AnalysisData, EditView, Project, Shot } from "../api/types";
import { cameraZoomMap } from "../lib/cameraZoom";
import { shotAt } from "../lib/edit";
import { crumbs, inScope, type LadderScope, type Level } from "../lib/ladder";
import { motionPartialText, type EditActions } from "../lib/useEditActions";
import type { SaveDefaults } from "../lib/useSaveDefaults";
import { Button } from "../ui/Button";
import { Ladder } from "../ui/Ladder";
import { LadderScopeContext } from "./cuts/controls";
import type { Asker } from "./cuts/Ask";
import { PreviewSwitch } from "./motion/controls";
import { useMotionCatalogue } from "../lib/useMotionCatalogue";
import { CutPlace, KindPlace, RangePlace, SectionPlace, SetPlace, SongPlace } from "./motion/NumberLevels";
import { CutLevel, KindLevel, NoEditWhy, RangeLevel, SectionLevel, SetLevel, SongLevel, type MotionCtx } from "./motion/levels";

type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;
const NO_DATA: Data = { songs: [], parts: [], drops: [] };
const SET: Level = { kind: "set" };

export interface MotionPanelProps {
  view: EditView;
  data: Data | null;
  level: Level;
  onLevel: (l: Level) => void;
  actions: EditActions;
  /** the pending overwrite question (held by the screen, keyed by the step and level) */
  asker: Asker;
  /** "Use these settings for new projects" */
  defaults: SaveDefaults;
  /** the engine can't be reached: saving new-project settings waits too */
  engineDown: boolean;
  /** the visible reason the edit's controls are disabled */
  blockedId?: string;
  /** whose ladder: the full set's (default) or a clip's ("Whole clip", no song or section type level) */
  scope?: LadderScope;
  /** the project: its cameras' zoom (Full / Half / Off) is set on the whole set's level */
  project?: Project;
  /** the engine can't be reached: the camera zoom rows wait */
  readOnly?: boolean;
}

function MotionPanelImpl({ view, data, level: asked, onLevel, actions: a, asker, defaults, engineDown, blockedId, scope = "set", project, readOnly = false }: MotionPanelProps) {
  const want = inScope(asked, scope);
  const uid = useId();
  const edit = view.edit;
  const shots: Shot[] = useMemo(() => edit?.shots ?? [], [edit]);
  const d = data ?? NO_DATA;
  const cams = useMemo(() => (project ? cameraZoomMap(project.cameras) : null), [project]);
  // with no edit there is nothing to set below the whole set
  const level = edit ? want : SET;
  const levelKey = JSON.stringify(level);
  const noEditId = `${uid}-noedit`;
  // read here too, so the names of presets below are right as soon as they are known
  useMotionCatalogue(!!view.motion);
  const ctx: MotionCtx = {
    view,
    fx: view.effects,
    data: d,
    edit,
    shots,
    actions: a,
    asker,
    disabled: !edit || !!a.blocked,
    describedBy: !edit ? noEditId : blockedId,
    onLevel,
    project: project ?? null,
    cams,
    readOnly,
  };
  const path = crumbs(level, d, edit, scope);
  const cut = level.kind === "cut" ? shotAt(shots, level.t + 1e-6) : null;
  const state = a.fxSave ? (a.busy ?? (!a.saveFail && !a.motionPartial && a.changed ? "Saved" : "")) : "";
  const failed = a.fxSave && !a.busy && (!!a.saveFail || !!a.motionPartial);

  // an engine without Motion's numbers keeps the older panel: a strength, the style switches, a zoom per camera
  const numbers = !!view.motion;
  let body;
  switch (level.kind) {
    case "set":
      body = numbers ? <SetPlace c={ctx} defaults={defaults} noEdit={!edit ? <NoEditWhy id={noEditId} /> : undefined} /> : <SetLevel c={ctx} defaults={defaults} engineDown={engineDown} noEdit={!edit ? <NoEditWhy id={noEditId} /> : undefined} />;
      break;
    case "kind":
      body = numbers ? <KindPlace c={ctx} kind={level.part} /> : <KindLevel c={ctx} kind={level.part} />;
      break;
    case "song":
      body = numbers ? <SongPlace c={ctx} songId={level.songId} /> : <SongLevel c={ctx} songId={level.songId} />;
      break;
    case "section":
      body = numbers ? <SectionPlace c={ctx} partId={level.partId} /> : <SectionLevel c={ctx} partId={level.partId} />;
      break;
    case "range": {
      const range = { start: Math.min(level.start, level.end), end: Math.max(level.start, level.end) };
      body = numbers ? <RangePlace c={ctx} range={range} /> : <RangeLevel c={ctx} range={range} />;
      break;
    }
    case "cut":
      body = !cut ? null : numbers ? <CutPlace c={ctx} shot={cut} /> : <CutLevel c={ctx} shot={cut} />;
      break;
  }
  return (
    <LadderScopeContext.Provider value={{ scope, data: d }}>
      <div className="sections" data-testid="effects">
        <span className="sr-only">Editing</span>
        {failed && (
          // at the top, beside what was just clicked; it stays in view while the panel scrolls
          <p className="save-state t-caption fx-fail" data-testid="fx-save" role="alert">
            <span className="danger-text">{a.motionPartial ? motionPartialText(a.motionPartial).replace(/Try again\.$/, "") : "Not saved. "}</span>
            <Button variant="danger" size="sm" onClick={a.retrySave}>
              Try again
            </Button>
          </p>
        )}
        {path.length > 1 && <Ladder levels={path.map((p, i) => ({ id: String(i), label: p.label }))} current={String(path.length - 1)} onSelect={(id) => onLevel(path[Number(id)].level)} />}
        {/* keyed by the level: a pending strength change flushes into its own level, never the next one */}
        <div key={levelKey} className="sections">
          {body}
        </div>
        <PreviewSwitch actions={a} />
        {state !== "" && (
          <p className="save-state t-caption" data-testid="fx-save">
            {state}
          </p>
        )}
      </div>
    </LadderScopeContext.Provider>
  );
}

export const MotionPanel = memo(MotionPanelImpl);
