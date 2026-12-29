import { Fragment, useMemo } from "react";
import { PartControls, projectMix } from "../EditControls";
import { ClipAction } from "../ClipAction";
import type { SongMaybeActions } from "../TimelineSide";
import { edits } from "../../lib/songMapEdit";
import { partSpec } from "../../lib/clipBank";
import type { TimelineStep } from "../../lib/timelineStep";
import type { EditView, EffectivePart, Project, Shot } from "../../api/types";
import type { EditActions } from "../../lib/useEditActions";
import type { ClipUi } from "../../lib/useClipBank";
import type { SongMapEditing } from "../../lib/useSongMapEditing";

interface Inputs {
  project: Project;
  step: TimelineStep;
  map: SongMapEditing;
  editView: EditView | null;
  shots: Shot[];
  hasEdit: boolean;
  actions: EditActions;
  clipUi: ClipUi;
}

/** What the song map's panel adds to a section (its own cuts, Add as clip) and to a possible new song. */
export function useSectionExtras({ project, step, map, editView, shots, hasEdit, actions, clipUi }: Inputs) {
  const mapData = map.ms.data;
  const projectMixNow = useMemo(() => projectMix(project, editView), [project, editView]);
  const editSettings = editView?.settings;
  // a part's own Cut every and Cameras show on Drops; on Cuts and Motion a section is a level of the panel
  const partCuts = step === "drops";
  const { playFrom: mapPlayFrom, edit: mapEdit } = map;
  const songMaybe = useMemo<SongMaybeActions | null>(
    () =>
      mapData
        ? {
            play: (t: number) => mapPlayFrom(t),
            accept: (t: number) => mapEdit(edits.acceptSongMaybe(mapData, t)),
            dismiss: (t: number) => mapEdit(edits.dismissSongMaybe(mapData, t)),
          }
        : null,
    [mapData, mapPlayFrom, mapEdit],
  );
  const partExtras = useMemo(
    () =>
      (editView && editSettings) || mapData
        ? (part: EffectivePart) => (
            // keyed by the part: a pending change flushes into its own part, never the next one
            <Fragment key={part.start}>
              {editView && editSettings && (
                hasEdit && partCuts && <PartControls part={part} settings={editSettings} cams={projectMixNow.cams} projectMix={projectMixNow.values} shots={shots} actions={actions} projectId={project.id} />
              )}
              {mapData && <ClipAction spec={partSpec(mapData, part)} ui={clipUi} />}
            </Fragment>
          )
        : undefined,
    [editView, hasEdit, editSettings, projectMixNow, shots, actions, project.id, mapData, clipUi, partCuts],
  );
  return { songMaybe, partExtras };
}
