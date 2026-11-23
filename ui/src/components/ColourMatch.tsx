/**
 * Matched camera colour on the Export step (spec 2026-11-18-multicut-crowd-and-colour §3.5): a switch, the
 * reference camera, each camera's change in words, and Compare cameras (the same moment on every camera,
 * as filmed or matched). The engine measures when the switch is on; the export then carries a Lumetri
 * Color per camera that Premiere imports.
 */
import { useId, useMemo, useRef, useState } from "react";
import { COLOUR_MOMENTS, colourFrameUrl } from "../api/client";
import type { ExportView, Project } from "../api/types";
import { cameraColor, cameraNumber, cameraReuses } from "../lib/edit";
import { camerasWithFootage } from "../lib/timeline";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import CamChip from "./CamChip";
import { CameraTiles } from "./CameraTiles";

const HELP = "Every camera arrives in Premiere with the same white balance and brightness, as a Lumetri Color you can change or switch off. Your own grade goes on top.";

interface Props {
  project: Project;
  view: ExportView;
  onChange: (p: { on?: boolean; reference_id?: string | null }) => Promise<boolean>;
}

export function ColourMatchSection({ project: full, view, onChange }: Props) {
  const id = useId();
  // only cameras with footage can be matched (one whose only import failed has nothing to measure)
  const project = useMemo(() => ({ ...full, cameras: camerasWithFootage(full) }), [full]);
  const [busy, setBusy] = useState(false);
  const [comparing, setComparing] = useState(false);
  const c = view.colour;
  const chip = (cid: string) => <CamChip n={cameraNumber(full.cameras, cid)} color={cameraColor(full.cameras, cid)} reuse={cameraReuses(full.cameras, cid)} />;
  const change = async (p: { on?: boolean; reference_id?: string | null }) => {
    setBusy(true);
    await onChange(p);
    setBusy(false);
  };
  const lines = new Map(c.cameras.map((x) => [x.camera_id, x.line]));

  return (
    <div className="export-section export-colour stack-tight">
      {/* the switch is the section's title: its label reads as the heading */}
      <div className="row colour-head">
        <span className="grow">
          <Switch
            label="Match colour"
            ariaLabel="Match camera colour"
            title={project.cameras.length < 2 ? "Needs two cameras or more." : HELP}
            checked={c.on}
            disabled={busy || project.cameras.length < 2}
            onChange={() => void change({ on: !c.on })}
            describedBy={`${id}-h`}
          />
        </span>
        {c.on && !(busy && c.cameras.length === 0) && (
          <Button size="sm" aria-label="Compare cameras" onClick={() => setComparing(true)}>
            Compare
          </Button>
        )}
      </div>
      <p className={project.cameras.length < 2 ? "muted disabled-reason" : "sr-only"} id={`${id}-h`}>
        {project.cameras.length < 2 ? "Needs two cameras or more." : HELP}
      </p>
      {!c.on && !busy && c.suggest && project.cameras.length >= 2 && (
        <div className="row colour-suggest">
          <p className="muted grow">Cameras look different.</p>
          <Button size="sm" onClick={() => void change({ on: true })}>
            Match colour
          </Button>
        </div>
      )}
      {(c.on || busy) && (
        <>
          {busy && c.cameras.length === 0 ? (
            <p className="muted" role="status">
              Measuring each camera…
            </p>
          ) : (
            <>
              <div className="stack-tight">
                <span className="muted term">Match to</span>
                <CameraTiles
                  label="Reference camera"
                  projectId={project.id}
                  cameras={full.cameras}
                  options={project.cameras.map((cam) => ({ id: cam.id }))}
                  value={c.reference_id}
                  onChange={(v) => {
                    if (v && v !== c.reference_id) void change({ reference_id: v });
                  }}
                  disabled={busy}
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
            </>
          )}
        </>
      )}
      {comparing && <CompareCameras project={full} onClose={() => setComparing(false)} />}
    </div>
  );
}

/** The same measured moment on every camera with footage, as filmed or matched. Chips keep the project's numbering. */
export function CompareCameras({ project, onClose }: { project: Project; onClose: () => void }) {
  const shown = camerasWithFootage(project);
  const [moment, setMoment] = useState(Math.floor(COLOUR_MOMENTS / 2));
  const [matched, setMatched] = useState(true);
  const [missing, setMissing] = useState<Record<string, boolean>>({});
  // a moment whose strip picture would not load shows its number instead
  // (per view: a matched picture that failed says nothing about the one as filmed)
  const [noThumb, setNoThumb] = useState<Record<string, boolean>>({});
  const at = (m: number) => {
    setMissing({});
    setMoment(m);
  };
  const strip = useRef<HTMLDivElement>(null);
  const first = shown[0];
  const onStripKey = (e: React.KeyboardEvent) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    const n = e.key === "Home" ? 0 : e.key === "End" ? COLOUR_MOMENTS - 1 : moment + d;
    if ((!d && e.key !== "Home" && e.key !== "End") || n < 0 || n >= COLOUR_MOMENTS || n === moment) return;
    e.preventDefault();
    e.stopPropagation();
    at(n);
    window.requestAnimationFrame(() => strip.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[n]?.focus());
  };
  return (
    <Dialog title="Compare cameras" onClose={onClose} actions={<Button onClick={onClose}>Close</Button>}>
      <div className="stack-tight colour-compare">
        <div className="row">
          <p className="muted grow" title="The same moment on every camera: what Premiere shows before your own grade.">
            {`Moment ${moment + 1} of ${COLOUR_MOMENTS}`}
            <span className="sr-only">. The same moment on every camera: what Premiere shows before your own grade.</span>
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
        {/* the measured moments as pictures to click (the first camera's frame of each), not an Earlier / Later stepper */}
        <div ref={strip} className="colour-moments" role="radiogroup" aria-label="Moment" onKeyDown={onStripKey}>
          {Array.from({ length: COLOUR_MOMENTS }, (_, m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={m === moment}
              aria-label={`Moment ${m + 1} of ${COLOUR_MOMENTS}`}
              title={`Moment ${m + 1}`}
              className="colour-moment"
              tabIndex={m === moment ? 0 : -1}
              onClick={() => m !== moment && at(m)}
            >
              {first && !noThumb[`${m}:${matched}`] ? (
                <img src={colourFrameUrl(project.id, first.id, m, matched)} alt="" loading="lazy" decoding="async" onError={() => setNoThumb((t) => ({ ...t, [`${m}:${matched}`]: true }))} />
              ) : (
                <span className="mono" aria-hidden="true">
                  {m + 1}
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="colour-grid">
          {shown.map((cam) => (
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
