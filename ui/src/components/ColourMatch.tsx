/**
 * Matched camera colour on the Export step (spec 2026-11-18-multicut-crowd-and-colour §3.5): a switch, the
 * reference camera, each camera's change in words, and Compare cameras (the same moment on every camera,
 * as filmed or matched). The engine measures when the switch is on; the export then carries a Lumetri
 * Color per camera that Premiere imports.
 */
import { useId, useState } from "react";
import { COLOUR_MOMENTS, colourFrameUrl } from "../api/client";
import type { ExportView, Project } from "../api/types";
import { cameraColor, cameraNumber, cameraReuses } from "../lib/edit";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { MenuButton, type MenuItem } from "../ui/Menu";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import CamChip from "./CamChip";

interface Props {
  project: Project;
  view: ExportView;
  onChange: (p: { on?: boolean; reference_id?: string | null }) => Promise<boolean>;
}

export function ColourMatchSection({ project, view, onChange }: Props) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [comparing, setComparing] = useState(false);
  const c = view.colour;
  const chip = (cid: string) => <CamChip n={cameraNumber(project.cameras, cid)} color={cameraColor(project.cameras, cid)} reuse={cameraReuses(project.cameras, cid)} />;
  const label = (cid: string | null) => project.cameras.find((x) => x.id === cid)?.label ?? "No camera";
  const change = async (p: { on?: boolean; reference_id?: string | null }) => {
    setBusy(true);
    await onChange(p);
    setBusy(false);
  };
  const items: MenuItem[] = project.cameras.map((cam) => ({
    label: cam.label,
    icon: chip(cam.id),
    checked: cam.id === c.reference_id,
    onSelect: () => void change({ reference_id: cam.id }),
  }));
  const lines = new Map(c.cameras.map((x) => [x.camera_id, x.line]));

  return (
    <div className="export-section export-colour stack-tight">
      {/* the switch is the section's title: its label reads as the heading */}
      <div className="colour-head">
        <Switch label="Match camera colour" checked={c.on} disabled={busy || project.cameras.length < 2} onChange={() => void change({ on: !c.on })} describedBy={`${id}-h`} />
      </div>
      <p className="muted help" id={`${id}-h`}>
        {project.cameras.length < 2
          ? "Needs two cameras or more."
          : "Every camera arrives in Premiere with the same white balance and brightness, as a Lumetri Color you can change or switch off. Your own grade goes on top."}
      </p>
      {(c.on || busy) && (
        <>
          {busy && c.cameras.length === 0 ? (
            <p className="muted" role="status">
              Measuring each camera…
            </p>
          ) : (
            <>
              <div className="row">
                <span className="muted term">Match to</span>
                <MenuButton
                  label="Match to"
                  items={items}
                  align="start"
                  className="export-room-menu grow"
                  triggerClass="btn export-room-btn"
                  triggerLabel={`Match to: ${label(c.reference_id)}`}
                  disabled={busy}
                  trigger={
                    <>
                      {c.reference_id && chip(c.reference_id)}
                      <span className="grow">{label(c.reference_id)}</span>
                      <span className="muted" aria-hidden="true">
                        ▾
                      </span>
                    </>
                  }
                />
              </div>
              <ul className="colour-cams plain" aria-label="Each camera">
                {project.cameras.map((cam) => (
                  <li key={cam.id} className="row colour-cam">
                    {chip(cam.id)}
                    <span className="colour-cam-name">{cam.label}</span>
                    <span className="muted grow">{lines.get(cam.id) ?? "…"}</span>
                  </li>
                ))}
              </ul>
              <div className="row">
                <Button size="sm" onClick={() => setComparing(true)}>
                  Compare cameras
                </Button>
              </div>
            </>
          )}
        </>
      )}
      {comparing && <CompareCameras project={project} onClose={() => setComparing(false)} />}
    </div>
  );
}

/** The same measured moment on every camera, as filmed or matched. */
export function CompareCameras({ project, onClose }: { project: Project; onClose: () => void }) {
  const [moment, setMoment] = useState(Math.floor(COLOUR_MOMENTS / 2));
  const [matched, setMatched] = useState(true);
  const [missing, setMissing] = useState<Record<string, boolean>>({});
  const at = (m: number) => {
    setMissing({});
    setMoment(m);
  };
  return (
    <Dialog
      title="Compare cameras"
      onClose={onClose}
      actions={
        <>
          <Button onClick={() => at(moment - 1)} disabled={moment === 0}>
            ‹ Earlier moment
          </Button>
          <Button onClick={() => at(moment + 1)} disabled={moment === COLOUR_MOMENTS - 1}>
            Later moment ›
          </Button>
          <span className="grow" />
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      <div className="stack-tight colour-compare">
        <div className="row">
          <p className="muted grow">
            The same moment on every camera ({moment + 1} of {COLOUR_MOMENTS}). What Premiere shows before your own grade.
          </p>
          <Segmented<boolean>
            label="Show"
            size="sm"
            options={[
              { value: false, label: "Before" },
              { value: true, label: "Matched" },
            ]}
            value={matched}
            onChange={setMatched}
          />
        </div>
        <div className="colour-grid">
          {project.cameras.map((cam) => (
            <figure key={cam.id} className="colour-shot">
              {missing[cam.id] ? (
                <div className="colour-none muted">No picture from this camera here.</div>
              ) : (
                <img
                  src={colourFrameUrl(project.id, cam.id, moment, matched)}
                  alt={`${cam.label}, ${matched ? "matched" : "as filmed"}`}
                  onError={() => setMissing((m) => ({ ...m, [cam.id]: true }))}
                />
              )}
              <figcaption className="row">
                <CamChip n={cameraNumber(project.cameras, cam.id)} color={cameraColor(project.cameras, cam.id)} reuse={cameraReuses(project.cameras, cam.id)} />
                {cam.label}
              </figcaption>
            </figure>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
