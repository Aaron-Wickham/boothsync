/**
 * Auto grade, at the top of the Colour panel: one press makes one camera look good and brings the others to it (engine
 * api/auto_colour.py). What it writes are ordinary Light settings on each camera; one press is one step of the undo history.
 */
import { useState } from "react";
import { colourApi } from "../../api/client";
import type { AutoCameraState, AutoGraded, Project } from "../../api/types";
import { changeAuto } from "../../lib/autoGrade";
import type { ColourHook } from "../../lib/colour";
import { useSettingSteps } from "../../lib/settingSteps";
import { Button } from "../../ui/Button";
import { Notice } from "../../ui/Notice";
import { Row } from "../../ui/Row";
import { Section, WarnValue } from "../../ui/Section";
import CamChip from "../CamChip";
import { CameraTiles } from "../CameraTiles";
import type { StageCamera } from "./Stage";

const SAYS: Record<AutoCameraState, string> = {
  leads: "Others match this",
  matched: "Matched",
  light_only: "Brightness matched",
  alone: "Graded on its own",
  needs_look: "Needs a look",
};
const HELP = "Sets the light and color of every camera so they look good and match.";
const FAILED = "Couldn't grade the cameras. Try again.";

export function AutoGrade({ project, colour, cameras, blocked }: { project: Project; colour: ColourHook; cameras: StageCamera[]; blocked: string | null }) {
  const steps = useSettingSteps();
  const { auto: doing, setAuto: setDoing } = colour;
  const [failed, setFailed] = useState<string | null>(null);
  const auto = colour.view?.auto;
  if (!auto) return null;
  const { done, available } = auto;
  const of = (id: string) => cameras.find((c) => c.camera.id === id);
  // it can't tell flat footage from a flat room: the answer is one press away, under How it was filmed
  const unsure = available ? colour.view?.cameras.find((c) => c.ask && of(c.camera_id)) : undefined;
  const off = !!blocked || doing !== null;

  const change = async (what: "grade" | "remove", label: string, ask: (id: string) => Promise<AutoGraded>) => {
    setDoing(what);
    setFailed(null);
    const why = await changeAuto(colour, steps, label, ask, FAILED);
    setDoing(null);
    setFailed(why);
  };
  const grade = (ask: { reference_id?: string; replace?: boolean } = {}) => change("grade", "Auto grade", (id) => colourApi.autoGrade(id, ask));
  const kept = done?.cameras.reduce((n, c) => n + c.kept, 0) ?? 0;
  const dark = done?.cameras.filter((c) => c.held_dark).map((c) => of(c.camera_id)?.camera.label).filter(Boolean) ?? [];

  const looks = done?.cameras.filter((c) => c.state === "needs_look" && of(c.camera_id)).length ?? 0;

  return (
    <section className="auto-grade" aria-label="Auto grade">
      {done ? (
        <Section
          title={done.cameras.length > 1 ? "Cameras matched" : "Auto grade"}
          id="auto"
          lazy
          value={looks ? <WarnValue>{`${looks} to check`}</WarnValue> : undefined}
          reset={
            available && (
              <Button size="sm" disabled={off || !!unsure} busy={doing === "grade"} busyLabel="Grading…" onClick={() => void grade()}>
                Grade again
              </Button>
            )
          }
        >
          <ul className="plain" aria-label="Each camera's grade">
            {done.cameras.map((c) => {
              const cam = of(c.camera_id);
              return (
                cam && (
                  <li key={c.camera_id}>
                    <Row label={cam.camera.label} lead={<CamChip n={cam.n} color={cam.color} reuse={cam.reuse} />}>
                      <span className={c.state === "needs_look" ? "auto-look" : undefined}>{SAYS[c.state]}</span>
                    </Row>
                  </li>
                )
              );
            })}
          </ul>
          {dark.length > 0 && <p className="t-caption">{`${dark.join(", ")}: dark parts stay a little dark, to keep them clean.`}</p>}
          {kept > 0 && (
            <div className="auto-kept">
              <span className="t-caption">{`Kept ${kept} ${kept === 1 ? "change" : "changes"} you made.`}</span>
              {available && (
                <Button size="sm" variant="ghost" disabled={off} onClick={() => void grade({ replace: true })}>
                  {kept === 1 ? "Replace it" : "Replace them"}
                </Button>
              )}
            </div>
          )}
          {available && done.cameras.length > 1 && (
            <>
              <p className="t-label">Match to</p>
              <CameraTiles
                label="Camera the others match"
                projectId={project.id}
                cameras={project.cameras}
                options={done.cameras.map((c) => ({ id: c.camera_id }))}
                value={done.reference_id}
                onChange={(v) => {
                  if (v && v !== done.reference_id) void grade({ reference_id: v });
                }}
                disabled={off}
              />
            </>
          )}
          <Button size="sm" className="auto-remove" disabled={off} title="Take auto grade off every camera" onClick={() => void change("remove", "Remove auto grade", colourApi.removeAuto)}>
            Remove
          </Button>
        </Section>
      ) : (
        <Button variant="primary" size="lg" title={HELP} disabled={off || !!unsure} busy={doing === "grade"} busyLabel="Grading…" onClick={() => void grade()}>
          Auto grade
        </Button>
      )}
      {unsure && <p className="t-caption disabled-reason">{`Say how ${of(unsure.camera_id)!.camera.label} was filmed first.`}</p>}
      {doing === "grade" && (
        <p className="t-caption" role="status">
          Looking at every camera…
        </p>
      )}
      {failed && (
        <Notice tone="error" role="alert">
          {failed}
        </Notice>
      )}
    </section>
  );
}
