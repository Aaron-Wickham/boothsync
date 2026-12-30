/**
 * How much of the Motion each camera takes, and how far it can zoom before its picture goes soft. While "Keep the
 * picture sharp" is on, a camera with no spare pixels stays still: said on the panel, with the way out beside it.
 */
import { useContext, useState } from "react";
import { api } from "../../api/client";
import type { MotionInfo, Project } from "../../api/types";
import { cameraMotion } from "../../lib/cameraZoom";
import { cameraColor, cameraReuses } from "../../lib/edit";
import { plural } from "../../lib/editPanel";
import { describeError } from "../../lib/errors";
import { useSettingSteps } from "../../lib/settingSteps";
import type { EditActions } from "../../lib/useEditActions";
import { ProjectContext } from "../../lib/useProject";
import { Notice } from "../../ui/Notice";
import { Section } from "../../ui/Section";
import { Switch } from "../../ui/Switch";
import CamChip from "../CamChip";
import { AmountRow, type RowState } from "./Numbers";

type CamInfo = MotionInfo["cameras"][number];
const PCT = { min: 0, max: 100, step: 5 };

const keepSharp = (a: EditActions, on: boolean) => a.setMotionStyle({ keep_sharp: on }, `Keep the picture sharp ${on ? "on" : "off"}.`, `Keep sharp ${on ? "on" : "off"}`);

export function KeepSharp({ on, actions, disabled, describedBy }: RowState & { on: boolean; actions: EditActions }) {
  return <Switch label="Keep the picture sharp" title="Never zooms a camera past its own pixels" checked={on} disabled={disabled} describedBy={describedBy} onChange={() => keepSharp(actions, !on)} />;
}

/** Which cameras Keep sharp holds still (`only`: the one camera of a cut); nothing when none is. */
export function StillCameras({ cameras, only, project, actions, disabled }: { cameras: CamInfo[]; only?: string | null; project: Project | null; actions: EditActions; disabled: boolean }) {
  const among = only ? cameras.filter((c) => c.id === only) : cameras.filter((c) => !project || project.cameras.some((p) => p.id === c.id && p.recordings.length > 0));
  const stuck = among.filter((c) => c.sharp_zoom_pct !== null && c.sharp_zoom_pct <= 0);
  if (!stuck.length) return null;
  const label = project?.cameras.find((c) => c.id === stuck[0].id)?.label;
  const who = only ? "This camera has" : stuck.length === 1 ? `${label ?? "One camera"} has` : stuck.length === among.length ? "Your cameras have" : `${plural(stuck.length, "camera")} have`;
  const text = `${who} no spare pixels, so ${only || stuck.length === 1 ? "it stays" : "they stay"} still.`;
  return (
    <Notice tone="info" action={{ label: "Turn off Keep sharp", disabled, onClick: () => keepSharp(actions, false) }}>
      {text}
    </Notice>
  );
}

export function EachCamera({ project, cameras, sharp, disabled, describedBy, say }: RowState & { project: Project; cameras: CamInfo[]; sharp: boolean; say: (t: string) => void }) {
  // the project as the shell holds it: fetched again after a change, so the row never flicks back
  const shell = useContext(ProjectContext);
  const steps = useSettingSteps();
  const [pending, setPending] = useState<Record<string, number>>({});
  const [fail, setFail] = useState<string | null>(null);
  if (!project.cameras.length) return null;
  const save = async (cam: Project["cameras"][number], v: number) => {
    const { id, label } = cam;
    // null: it followed its zoom choice or its mount, and an undo goes back to that
    const before = pending[id] ?? cam.motion_pct ?? null;
    const send = (motion_pct: number | null) => async () => {
      await api.patchCamera(project.id, id, { motion_pct });
      await shell?.refetch();
      return true;
    };
    setFail(null);
    setPending((p) => ({ ...p, [id]: v }));
    try {
      await steps.save(`${label} motion ${v}%`, send(v), send(before));
      say(`${label}: ${v}% of the Motion.`);
    } catch (e) {
      const why = `Not saved. ${describeError(e, "Try again.")}`.trim();
      setFail(why);
      say(why);
    } finally {
      // a newer value for this camera is still on its way: leave it showing
      setPending((p) => (p[id] === v ? Object.fromEntries(Object.entries(p).filter(([k]) => k !== id)) : p));
    }
  };
  const taken = project.cameras.map((c) => pending[c.id] ?? cameraMotion(c));
  const lo = Math.min(...taken);
  const hi = Math.max(...taken);
  return (
    <Section title="Each camera" value={lo === hi ? `${hi}%` : `${lo} – ${hi}%`} tip="How much of the Motion each camera takes">
      {project.cameras.map((cam, n) => {
        const most = cameras.find((c) => c.id === cam.id)?.sharp_zoom_pct ?? null;
        return (
          <div key={cam.id}>
            <AmountRow
              lead={<CamChip n={n + 1} color={cameraColor(project.cameras, cam.id)} reuse={cameraReuses(project.cameras, cam.id)} />}
              label={cam.label}
              name={`${cam.label} motion`}
              field={PCT}
              unit="%"
              value={pending[cam.id] ?? cameraMotion(cam)}
              disabled={disabled}
              describedBy={describedBy}
              onCommit={(v) => void save(cam, v)}
            />
            {most !== null && (
              <p className="t-caption">
                {most > 0 ? `Stays sharp up to ${Math.floor(most)}% zoom` : sharp ? "This camera has no spare pixels, so it stays still. Turn off Keep sharp to move it." : "No spare pixels: any zoom softens it"}
              </p>
            )}
          </div>
        );
      })}
      {fail && <p className="save-state danger-text">{fail}</p>}
    </Section>
  );
}
