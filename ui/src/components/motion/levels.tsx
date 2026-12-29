/** What the Motion panel's levels (NumberLevels) read, and the line that says why they are off with no cuts. */
import type { AnalysisData, Edit, EditView, EffectSettings, Project, Shot } from "../../api/types";
import type { CamZoom, Level } from "../../lib/ladder";
import type { EditActions } from "../../lib/useEditActions";
import type { Asker } from "../cuts/Ask";
import { Why } from "../EditControls";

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
  /** the project (its cameras' zoom rows on the whole set); null in tests without one */
  project?: Project | null;
  /** each camera's zoom multiplier (Full 1, Half 0.5, Off 0), by id */
  cams?: CamZoom | null;
  /** the engine can't be reached */
  readOnly?: boolean;
}

export const NoEditWhy = ({ id }: { id: string }) => <Why id={id}>Make cuts to use Motion.</Why>;
