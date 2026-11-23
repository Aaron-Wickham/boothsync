/**
 * Each camera's share of the Motion zoom (the Motion step's whole set): one row per camera, its picture,
 * number and name, then Full / Half / Off. Until it is picked it follows the camera's mount (Fixed Full,
 * Gimbal Half, Handheld Off). A pick saves to the camera at once; the edit's Motion follows on the next read.
 */
import { useContext, useState } from "react";
import { api } from "../../api/client";
import type { CameraZoom, Project } from "../../api/types";
import { CAMERA_ZOOMS, cameraZoom } from "../../lib/cameraZoom";
import { cameraColor, cameraReuses } from "../../lib/edit";
import { describeError } from "../../lib/errors";
import { ProjectContext } from "../../lib/useProject";
import { Segmented } from "../../ui/Segmented";
import CamChip from "../CamChip";
import { CamPicture } from "../CameraCard";

export function CameraZoomRows({ project, disabled, describedBy, say }: { project: Project; disabled: boolean; describedBy?: string; say: (text: string) => void }) {
  // the project as the shell holds it: fetched again after a pick, so the row never flicks back
  const shell = useContext(ProjectContext);
  const [pending, setPending] = useState<Record<string, CameraZoom>>({});
  const [fail, setFail] = useState<string | null>(null);
  if (project.cameras.length === 0) return null;
  const pick = async (camId: string, label: string, z: CameraZoom) => {
    setFail(null);
    setPending((p) => ({ ...p, [camId]: z }));
    try {
      await api.patchCamera(project.id, camId, { zoom: z });
      await shell?.refetch();
      say(`${label}: zoom ${CAMERA_ZOOMS.find((o) => o.value === z)?.label.toLowerCase()}.`);
    } catch (e) {
      const why = `Not saved. ${describeError(e, "")}`.trim();
      setFail(why);
      say(why);
    } finally {
      setPending((p) => {
        const next = { ...p };
        delete next[camId];
        return next;
      });
    }
  };
  return (
    <div className="stack-tight cam-zoom" data-testid="camera-zoom">
      <span className="muted term">Zoom per camera</span>
      {project.cameras.map((cam, n) => (
        <div key={cam.id} className="row cam-zoom-row">
          <CamPicture project={project} camera={cam} />
          <span className="row cam-zoom-name">
            <CamChip n={n + 1} color={cameraColor(project.cameras, cam.id)} reuse={cameraReuses(project.cameras, cam.id)} />
            <span>{cam.label}</span>
          </span>
          <Segmented
            label={`${cam.label} zoom`}
            size="sm"
            options={CAMERA_ZOOMS}
            value={pending[cam.id] ?? cameraZoom(cam)}
            // not picked yet: it follows the camera's mount, shown as a quiet mark rather than a choice
            inherited={!pending[cam.id] && cam.zoom == null}
            disabled={disabled}
            describedBy={describedBy}
            onChange={(z) => void pick(cam.id, cam.label, z)}
          />
        </div>
      ))}
      {fail && <p className="save-state danger-text">{fail}</p>}
    </div>
  );
}
