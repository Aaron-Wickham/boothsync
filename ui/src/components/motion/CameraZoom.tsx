/**
 * Each camera's share of the Motion zoom (the Motion step's whole set): one row per camera, its
 * number and name, then Full / Half / Off. Until it is picked it follows the camera's mount (Fixed Full,
 * Gimbal Half, Handheld Off). A pick saves to the camera at once; the edit's Motion follows on the next read.
 */
import { useContext, useState } from "react";
import { api } from "../../api/client";
import type { CameraPatch, CameraZoom, Project } from "../../api/types";
import { CAMERA_ZOOMS, cameraZoom } from "../../lib/cameraZoom";
import { cameraColor, cameraReuses } from "../../lib/edit";
import { describeError } from "../../lib/errors";
import { useSettingSteps } from "../../lib/settingSteps";
import { ProjectContext } from "../../lib/useProject";
import { Row } from "../../ui/Row";
import { Section } from "../../ui/Section";
import { Segmented } from "../../ui/Segmented";
import CamChip from "../CamChip";

export function CameraZoomRows({ project, disabled, describedBy, say }: { project: Project; disabled: boolean; describedBy?: string; say: (text: string) => void }) {
  // the project as the shell holds it: fetched again after a pick, so the row never flicks back
  const shell = useContext(ProjectContext);
  const steps = useSettingSteps();
  const [pending, setPending] = useState<Record<string, CameraZoom>>({});
  const [fail, setFail] = useState<string | null>(null);
  if (project.cameras.length === 0) return null;
  const pick = async (cam: Project["cameras"][number], z: CameraZoom) => {
    const { id: camId, label } = cam;
    // a zoom clears the camera's own %: an undo brings both back as they were
    const before = pending[camId] ? { zoom: pending[camId] } : { zoom: cam.zoom ?? null, motion_pct: cam.motion_pct ?? null };
    const send = (patch: CameraPatch) => async () => {
      await api.patchCamera(project.id, camId, patch);
      await shell?.refetch();
      return true;
    };
    setFail(null);
    setPending((p) => ({ ...p, [camId]: z }));
    try {
      await steps.save(`${label} zoom`, send({ zoom: z }), send(before));
      say(`${label}: zoom ${CAMERA_ZOOMS.find((o) => o.value === z)?.label.toLowerCase()}.`);
    } catch (e) {
      const why = `Not saved. ${describeError(e, "Try again.")}`.trim();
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
    <div data-testid="camera-zoom">
      <Section title="Zoom on each camera">
        {project.cameras.map((cam, n) => (
          <Row key={cam.id} aligned label={cam.label} lead={<CamChip n={n + 1} color={cameraColor(project.cameras, cam.id)} reuse={cameraReuses(project.cameras, cam.id)} />}>
            <Segmented
              label={`${cam.label} zoom`}
              options={CAMERA_ZOOMS}
              value={pending[cam.id] ?? cameraZoom(cam)}
              // not picked yet: it follows the camera's mount, shown as a quiet mark rather than a choice
              inherited={!pending[cam.id] && cam.zoom == null}
              disabled={disabled}
              describedBy={describedBy}
              onChange={(z) => void pick(cam, z)}
            />
          </Row>
        ))}
        {fail && <p className="save-state danger-text">{fail}</p>}
      </Section>
    </div>
  );
}
