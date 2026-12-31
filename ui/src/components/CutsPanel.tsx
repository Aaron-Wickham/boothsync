/**
 * The Cuts panel's editing ladder (spec §5.2, mockup "Phase 4 · Cuts"): "Editing" with crumbs from
 * the whole set down to one cut, and the controls of the level shown. It sits inside the Edit
 * controls panel (EditPanel) on the Cuts step, below Generate / Update edit and the footage notes.
 * The selection picks the level; a crumb or a Section types row moves it until the selection changes.
 */
import { memo, useId, useMemo } from "react";
import type { AnalysisData, EditView, Grid, Project, Shot } from "../api/types";
import { shotAt } from "../lib/edit";
import { crumbs, inScope, type LadderScope, type Level } from "../lib/ladder";
import type { CoverageBlock } from "../lib/timeline";
import type { ClipUi } from "../lib/useClipBank";
import { rangeSpec } from "../lib/clipBank";
import type { CutAiming } from "../lib/useCutAim";
import type { EditActions } from "../lib/useEditActions";
import { Ladder } from "../ui/Ladder";
import { ClipAction } from "./ClipAction";
import { LadderScopeContext } from "./cuts/controls";
import { projectMix } from "./EditControls";
import type { Asker } from "./cuts/Ask";
import { CutLevel } from "./cuts/CutLevel";
import { KindLevel, RangeLevel, SectionLevel, SetLevel, SongLevel, type LevelCtx } from "./cuts/levels";

type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;
const NO_DATA: Data = { songs: [], parts: [], drops: [] };

export interface CutsPanelProps {
  project: Project;
  view: EditView;
  data: Data | null;
  level: Level;
  onLevel: (l: Level) => void;
  actions: EditActions;
  /** camera id -> fraction of the set with footage */
  coverage: Record<string, number>;
  blocks: Record<string, CoverageBlock[]>;
  /** the beat grid: a cut's length counts its beats */
  grid: Grid | null;
  /** the pending overwrite question (held by the screen: the ⋯ menu's Reset camera mix asks it too) */
  asker: Asker;
  /** the playhead is inside the selected cut (changes only when it crosses an edge) */
  playheadIn: boolean;
  now: () => number;
  fxOff?: boolean;
  /** a range of cuts: Add as clip */
  clip?: ClipUi;
  /** the visible reason the edit's controls are disabled */
  blockedId?: string;
  /** whose ladder: the full set's (default) or a clip's ("Whole clip", no song or section type level) */
  scope?: LadderScope;
  /** where 360 angles look in single cuts; an open clip has that in its own row */
  aiming?: CutAiming;
}

function CutsPanelImpl({ project, view, data, level: want, onLevel, actions, coverage, blocks, grid, asker, playheadIn, now, fxOff, clip, blockedId, scope = "set", aiming }: CutsPanelProps) {
  const level = inScope(want, scope);
  const uid = useId();
  const levelKey = JSON.stringify(level);
  const edit = view.edit;
  const shots: Shot[] = useMemo(() => edit?.shots ?? [], [edit]);
  const d = data ?? NO_DATA;
  const { cams, equal, values } = projectMix(project, view);
  const oneCamera = !!edit?.notes.some((n) => n.code === "one_camera");
  if (!edit) return null;
  const ctx: LevelCtx = { project, view, settings: view.settings, data: d, shots, actions, blockedId, cams, mix: { values, equal }, oneCamera, asker, onLevel };
  const path = crumbs(level, d, edit, scope);
  const shares = Object.fromEntries(edit.stats.shares.map((s) => [s.camera_id, s]));
  const cut = level.kind === "cut" ? shotAt(shots, level.t + 1e-6) : null;

  let body;
  switch (level.kind) {
    case "set":
      body = <SetLevel c={ctx} shares={shares} notes={edit.notes} coverage={coverage} energyWhyId={`${uid}-energy`} />;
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
      body = <RangeLevel c={ctx} range={{ start: Math.min(level.start, level.end), end: Math.max(level.start, level.end) }} extra={clip && <ClipAction spec={rangeSpec(level.start, level.end)} ui={clip} />} />;
      break;
    case "cut":
      body = cut ? <CutLevel c={ctx} shot={cut} blocks={blocks} grid={grid} playheadIn={playheadIn} now={now} fxOff={fxOff} aiming={aiming} /> : null;
      break;
  }
  return (
    <LadderScopeContext.Provider value={{ scope, data: d }}>
      <div className="sections">
        <span className="sr-only">Editing</span>
        {path.length > 1 && <Ladder levels={path.map((p, i) => ({ id: String(i), label: p.label }))} current={String(path.length - 1)} onSelect={(id) => onLevel(path[Number(id)].level)} />}
        {/* keyed by the level: a pending mix change flushes into its own level, never the next one */}
        <div key={levelKey} className="sections">
          {body}
        </div>
      </div>
    </LadderScopeContext.Provider>
  );
}

export const CutsPanel = memo(CutsPanelImpl);
