/** The angles of a 360 camera, on its card: everything it saw, then a tile for each. A tile opens where it is aimed. */
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { Camera, Project } from "../api/types";
import { cameraColor, cameraNumber, cameraReuses } from "../lib/edit";
import { describeError } from "../lib/errors";
import { useSettingSteps, type SettingSteps } from "../lib/settingSteps";
import { anglesOf, cameraView, MOST_ANGLES } from "../lib/sphere";
import { outAndBack } from "../lib/takeOut";
import { Icon } from "../ui/Icon";
import { Tile, TileGrid } from "../ui/Tile";
import CamChip from "./CamChip";
import { TilePicture } from "./CameraTiles";
import { SphereStrip, sphereSrc } from "./Sphere";

/** Another angle, as one step of Undo. Answers with it. */
export async function addAngle(steps: SettingSteps, projectId: string, leadCam: string, onChanged: () => Promise<unknown>): Promise<Camera | null> {
  let made: Camera | null = null;
  await steps.change("Add angle", async () => {
    const cam = (made = await api.addAngle(projectId, leadCam));
    await onChanged().catch(() => undefined);
    const { out, back } = outAndBack(projectId, async () => [(await api.deleteCamera(projectId, cam.id)).removed], onChanged);
    return { undo: out, redo: back };
  });
  return made;
}

export const angleChip = (cameras: Camera[], id: string) => <CamChip n={cameraNumber(cameras, id)} color={cameraColor(cameras, id)} reuse={cameraReuses(cameras, id)} />;

export default function CameraAngles({ project, camera, readOnly, onChanged }: { project: Project; camera: Camera; readOnly: boolean; onChanged: () => Promise<unknown> }) {
  const navigate = useNavigate();
  const steps = useSettingSteps();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const angles = anglesOf(project.cameras, camera.id);
  const open = (id: string) => navigate(`/p/${project.id}/import/angles/${id}`);
  const add = async () => {
    setAdding(true);
    setError(null);
    try {
      const cam = await addAngle(steps, project.id, camera.id, onChanged);
      if (cam) open(cam.id);
    } catch (e) {
      setError(describeError(e, "Couldn't add an angle. Try again."));
    } finally {
      setAdding(false);
    }
  };
  return (
    <div className="cam-angles">
      <SphereStrip src={sphereSrc(project.id, camera)} angles={angles.map((c) => ({ id: c.id, view: cameraView(c), color: cameraColor(project.cameras, c.id) }))} />
      <p className="cam-angles-head">
        <span className="t-heading">Angles</span>
        <span className="t-label muted">Each one cuts like its own camera</span>
      </p>
      <TileGrid label="Angles" min={140}>
        {angles.map((c) => (
          <Tile key={c.id} name={c.label} label={`Aim ${c.label}`} badge={angleChip(project.cameras, c.id)} picture={<TilePicture projectId={project.id} camera={c} />} onClick={() => open(c.id)} />
        ))}
        {angles.length < MOST_ANGLES && (
          <Tile className="add" name={<><Icon name="add" />{adding ? "Adding…" : "Add angle"}</>} label="Add angle" disabled={adding || readOnly} onClick={() => void add()} />
        )}
      </TileGrid>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
