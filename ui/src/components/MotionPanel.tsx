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
import { Ladder } from "../ui/Ladder";
import { LadderScopeContext } from "./cuts/controls";
import type { Asker } from "./cuts/Ask";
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
  const state = a.fxSave ? (a.busy ?? (a.saveFail || a.motionPartial ? null : a.changed ? "Saved" : "")) : "";

  let body;
  switch (level.kind) {
    case "set":
      body = <SetLevel c={ctx} defaults={defaults} engineDown={engineDown} noEdit={!edit ? <NoEditWhy id={noEditId} /> : undefined} />;
      break;
    case "kind":
      body = <KindLevel c={ctx} kind={level.part} />;
      break;
    case "song":
      body = <SongLevel c={ctx} songId={level.songId} />;
      break;
    case "section":
      body = <SectionLevel c={ctx} partId={level.partId} />;
      break;
    case "range":
      body = <RangeLevel c={ctx} range={{ start: Math.min(level.start, level.end), end: Math.max(level.start, level.end) }} />;
      break;
    case "cut":
      body = cut ? <CutLevel c={ctx} shot={cut} /> : null;
      break;
  }
  return (
    <LadderScopeContext.Provider value={{ scope, data: d }}>
      <div className="stack cuts-ladder motion-ladder" data-testid="effects">
        <div className="stack-tight cuts-head">
          <div className="mix-head">
            <span className="sr-only">Editing</span>
            <span className="grow" />
            <span className="save-state muted" data-testid="fx-save">
              {state ?? (
                <>
                  <span className="danger-text">{a.motionPartial ? motionPartialText(a.motionPartial).replace(/Try again\.$/, "") : "Not saved. "}</span>
                  <button type="button" className="btn ghost inline-btn danger-text" onClick={a.retrySave}>
                    Try again
                  </button>
                </>
              )}
            </span>
          </div>
          <Ladder levels={path.map((p, i) => ({ id: String(i), label: p.label }))} current={String(path.length - 1)} onSelect={(id) => onLevel(path[Number(id)].level)} />
        </div>
        {/* keyed by the level: a pending strength change flushes into its own level, never the next one */}
        <div key={levelKey} className="stack">
          {body}
        </div>
      </div>
    </LadderScopeContext.Provider>
  );
}

export const MotionPanel = memo(MotionPanelImpl);
