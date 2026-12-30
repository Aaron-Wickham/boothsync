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
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { Segmented } from "../ui/Segmented";
import { Slider } from "../ui/Slider";
import { Switch } from "../ui/Switch";
import CamChip from "./CamChip";
import { CameraTiles } from "./CameraTiles";
import { Note } from "./Note";

const HELP = "Every camera gets the same white balance, brightness and contrast. Premiere gets it as a Lumetri Color you can change or switch off.";

interface Props {
  project: Project;
  view: ExportView;
  onChange: (p: { on?: boolean; reference_id?: string | null; strength?: number }) => Promise<boolean>;
  disabled?: boolean;
}

export function ColourMatchSection({ project: full, view, onChange, disabled }: Props) {
  const id = useId();
  // only cameras with footage can be matched (one whose only import failed has nothing to measure)
  const project = useMemo(() => ({ ...full, cameras: camerasWithFootage(full) }), [full]);
  const [sending, setBusy] = useState(false);
  const busy = sending || !!disabled;
  // the tools are what this step is for: how it is matched is one press away
  const [open, setOpen] = useState(false);
  const [comparing, setComparing] = useState(false);
  const c = view.colour;
  const measuring = sending && c.cameras.length === 0;
  const chip = (cid: string) => <CamChip n={cameraNumber(full.cameras, cid)} color={cameraColor(full.cameras, cid)} reuse={cameraReuses(full.cameras, cid)} />;
  const change = async (p: { on?: boolean; reference_id?: string | null; strength?: number }) => {
    setBusy(true);
    await onChange(p);
    setBusy(false);
  };
  const lines = new Map(c.cameras.map((x) => [x.camera_id, x.line]));

  return (
    <Section
      title="Match color"
      tip={HELP}
      value={measuring ? "Measuring…" : c.on ? "On" : !sending && c.suggest && project.cameras.length >= 2 ? "Off · cameras differ" : "Off"}
      action={
        c.on && !measuring ? (
          <span className="tool-actions">
            <Button variant="ghost" size="sm" aria-label="Match details" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? "Hide details" : "Details"}
            </Button>
            <Button variant="ghost" size="sm" aria-label="Compare cameras" onClick={() => setComparing(true)}>
              Compare
            </Button>
          </span>
        ) : undefined
      }
    >
      <Switch
        label="Same look on every camera"
        ariaLabel="Match camera color"
        title={project.cameras.length < 2 ? "Needs two cameras or more." : HELP}
        checked={c.on}
        disabled={busy || project.cameras.length < 2}
        onChange={() => void change({ on: !c.on })}
        describedBy={`${id}-h`}
      />
      <p className={project.cameras.length < 2 ? "t-caption disabled-reason" : "sr-only"} id={`${id}-h`}>
        {project.cameras.length < 2 ? "Needs two cameras or more." : HELP}
      </p>
      {!c.on && !sending && c.suggest && project.cameras.length >= 2 && <Note>Your cameras look different.</Note>}
      {measuring && (
        <p className="t-caption" role="status">
          Measuring each camera…
        </p>
      )}
      {c.on && open && !measuring && (
        <>
          <p className="t-label">Match to</p>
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
          <Row label="Strength" aligned>
            <Slider label="Match strength" value={c.strength ?? 100} max={100} step={5} text={`${c.strength ?? 100}%`} fill disabled={busy} onCommit={(v) => void change({ strength: v })} />
            <span className="t-data colour-amount">{`${c.strength ?? 100}%`}</span>
          </Row>
          <ul className="colour-cams plain" aria-label="Each camera">
            {project.cameras.map((cam) => (
              <li key={cam.id}>
                <Row label={cam.label} lead={chip(cam.id)}>
                  {lines.get(cam.id) ?? "…"}
                </Row>
              </li>
            ))}
          </ul>
        </>
      )}
      {comparing && <CompareCameras project={full} onClose={() => setComparing(false)} />}
    </Section>
  );
}

/** One camera's picture: grey while it is made, and when it can't be shown, whether there is none or it failed. */
function CompareShot({ src, alt }: { src: string; alt: string }) {
  const [state, setState] = useState<"loading" | "ready" | "none" | "failed">("loading");
  const [tries, setTries] = useState(0);
  const url = tries ? `${src}${src.includes("?") ? "&" : "?"}retry=${tries}` : src;
  // an image can't say why it failed: ask the engine again and read its answer
  const why = () =>
    void fetch(url).then(
      (r) => setState(r.status === 404 ? "none" : "failed"),
      () => setState("failed"),
    );
  if (state === "none") return <div className="colour-none muted">No picture from this camera here.</div>;
  if (state === "failed")
    return (
      <div className="colour-none muted" role="alert">
        <span>Couldn't load this picture.</span>
        <Button
          size="sm"
          onClick={() => {
            setState("loading");
            setTries((n) => n + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  return <img key={tries} className={state === "loading" ? "skeleton" : undefined} src={url} alt={alt} aria-busy={state === "loading" || undefined} onLoad={() => setState("ready")} onError={why} />;
}

/** The same measured moment on every camera with footage, as filmed or matched. Chips keep the project's numbering. */
export function CompareCameras({ project, onClose }: { project: Project; onClose: () => void }) {
  const shown = camerasWithFootage(project);
  const [moment, setMoment] = useState(Math.floor(COLOUR_MOMENTS / 2));
  const [matched, setMatched] = useState(true);
  // a moment whose strip picture would not load shows its number instead
  // (per view: a matched picture that failed says nothing about the one as filmed)
  const [noThumb, setNoThumb] = useState<Record<string, boolean>>({});
  const at = setMoment;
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
          <p className="muted grow" title="The same moment on every camera, as your video shows it.">
            {`Moment ${moment + 1} of ${COLOUR_MOMENTS}`}
            <span className="sr-only">. The same moment on every camera, as your video shows it.</span>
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
        <div ref={strip} className="colour-moments" role="radiogroup" aria-label="Moment">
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
              onKeyDown={onStripKey}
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
              <CompareShot key={`${moment}:${matched}`} src={colourFrameUrl(project.id, cam.id, moment, matched)} alt={`${cam.label}, ${matched ? "matched" : "as filmed"}`} />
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
