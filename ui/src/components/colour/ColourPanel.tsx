/**
 * The Colour step's panel: Auto grade (or Match colour), then a level (the whole set or a camera) and one tool at a time. A camera's
 * grade is added to the set's. Everything here is one step of the undo history (lib/useGrading.ts, lib/exportSteps.ts).
 */
import { useEffect, useState } from "react";
import { gradeFileUrl } from "../../api/client";
import type { Grade, GradeTool, Project } from "../../api/types";
import type { ColourHook } from "../../lib/colour";
import { useExportSteps } from "../../lib/exportSteps";
import { copiedGrade, copyGrade, NEW_GRADE, plainGrade, used } from "../../lib/grading";
import { canShowColour } from "../../lib/liveColour";
import type { ColourStage, Level } from "../../lib/useColourStage";
import type { ExportHook } from "../../lib/useExport";
import { useGrading } from "../../lib/useGrading";
import { Notice } from "../../ui/Notice";
import { Panel } from "../../ui/Panel";
import { Section } from "../../ui/Section";
import { Segmented } from "../../ui/Segmented";
import { Skeleton } from "../../ui/Skeleton";
import { useToast } from "../../ui/Toast";
import { CameraColourSetting } from "../CameraColour";
import CamChip from "../CamChip";
import { ColourLooks } from "../ColourLooks";
import { ColourMatchSection } from "../ColourMatch";
import { PanelMenu, type MenuItem } from "../SongMapActions";
import { AutoGrade } from "./AutoGrade";
import type { StageCamera } from "./Stage";
import { ColoursTool, currentColour, CurvesTool, FIRST_COLOUR, LightTool, WheelsTool, type ColourPickState } from "./Tools";

type Tab = "look" | GradeTool;
const TABS: { value: Tab; label: string }[] = [
  { value: "look", label: "Look" },
  { value: "light", label: "Light" },
  { value: "wheels", label: "Wheels" },
  { value: "curves", label: "Curves" },
  { value: "colours", label: "Colours" },
];
/** Something is set there. */
const Dot = () => <span className="seg-dot" />;

export function ColourPanel({ project, colour, exp, stage, cameras, blocked }: {
  project: Project;
  colour: ColourHook;
  exp: ExportHook;
  stage: ColourStage;
  cameras: StageCamera[];
  /** why nothing can be changed now */
  blocked: string | null;
}) {
  const [tab, setTab] = useState<Tab>("look");
  const [pick, setPick] = useState<ColourPickState>(FIRST_COLOUR);
  const [drawable] = useState(canShowColour);
  const toast = useToast();
  const { matchColour, saveColour } = useExportSteps(project, exp, colour);
  const { view } = colour;
  const g = view?.grade;
  const only = tab === "colours" && pick.alone && stage.showing !== "before" ? (at: Grade) => (at.off.includes("colours") ? null : currentColour(at, pick)) : null;
  const grading = useGrading(project.id, colour, stage.camera, only);
  const busy = !!colour.auto;
  const { setPicking } = stage;
  useEffect(() => {
    if (busy) setPicking(null);
  }, [busy, setPicking]);
  const off = !!blocked || !view || busy;
  const cam = cameras.find((c) => c.camera.id === grading.camera);
  const { grade } = grading;

  const paste = () => {
    const got = copiedGrade();
    if (got) grading.save("Paste grade", got);
  };
  const saveFile = () => {
    const a = document.createElement("a");
    a.href = gradeFileUrl(project.id, grading.camera);
    a.download = `${project.name}${cam ? ` ${cam.camera.label}` : ""}.cube`.replace(/[/:]/g, "-");
    a.click();
  };
  const plain = plainGrade(grade);
  const nothing = plain && grading.look.name === "natural" && (grading.camera === null || !g || plainGrade(g.all));
  const menu: MenuItem[] = [
    { label: "Copy grade", disabled: plain, run: () => {
        copyGrade(grade);
        toast("Grade copied");
      } },
    { label: "Paste grade", edit: true, disabled: busy || !copiedGrade(), run: paste },
    { label: "Save as a LUT…", disabled: nothing, run: saveFile },
    { label: "Reset every tool", edit: true, disabled: busy || plain, run: () => grading.save("Reset the grade", NEW_GRADE) },
  ];
  const levels = [
    { value: "set" as const, label: "Whole set", title: "Every camera", icon: g && (!plainGrade(g.all) || view.look.name !== "natural") ? <Dot /> : undefined },
    { value: "camera" as const, label: "Camera", title: "One camera, on top of the whole set", icon: g && (Object.values(g.cameras).some((x) => !plainGrade(x)) || Object.keys(g.looks).length > 0) ? <Dot /> : undefined },
  ];
  const tabs = TABS.map((t) => ({ ...t, icon: (t.value === "look" ? grading.ownLook && grading.look.name !== "natural" : used(grade, t.value)) ? <Dot /> : undefined }));
  const props = { grading, disabled: off };
  // Auto grade does what Match colour did: a set matched before keeps its switch until it is graded
  const oldMatch = view && (view.match.on || !(view.auto?.available || view.auto?.done));

  return (
    <Panel title="Colour" icon="colour" className="edit-panel colour-panel" actions={view && <PanelMenu items={menu} readOnly={!!blocked} reason={blocked ?? ""} label="Grade actions" />}>
      {blocked && <p className="t-caption disabled-reason">{blocked}</p>}
      {colour.failed && (
        <Notice tone="error" role="alert" action={{ label: "Try again", onClick: colour.refetch }}>
          Couldn't load the colour.
        </Notice>
      )}
      {!view && !colour.failed && <Skeleton height={240} />}
      {view && !drawable && <Notice tone="warning">This Mac can't show the colour here. The video you save still has it.</Notice>}
      {view && (
        <>
          {(view.auto?.available || view.auto?.done) && <AutoGrade project={project} colour={colour} cameras={cameras} blocked={blocked} />}
          {exp.view && oldMatch && <ColourMatchSection project={project} view={exp.view} onChange={matchColour} disabled={!!blocked || busy} />}
          <div className="group colour-level">
            <Segmented<Level> label="What to grade" options={levels} value={stage.level} onChange={stage.setLevel} />
            {cam && (
              <p className="colour-who">
                <CamChip n={cam.n} color={cam.color} reuse={cam.reuse} />
                <span className="t-label">{cam.camera.label}</span>
              </p>
            )}
            <Segmented<Tab> label="Tool" options={tabs} value={tab} onChange={(t) => (stage.setPicking(null), setTab(t))} />
          </div>
          {/* keyed by level: a value half typed on one camera is never saved on another */}
          <div className="group colour-tool" key={grading.camera ?? "set"}>
            {tab === "look" && <ColourLooks projectId={project.id} colour={colour} {...props} />}
            {tab === "light" && <LightTool projectId={project.id} stage={stage} {...props} />}
            {tab === "wheels" && <WheelsTool {...props} />}
            {tab === "curves" && <CurvesTool {...props} />}
            {tab === "colours" && <ColoursTool projectId={project.id} stage={stage} state={pick} setState={setPick} {...props} />}
          </div>
          <Filmed project={project} colour={saveColour} readOnly={!!blocked || busy} />
        </>
      )}
    </Panel>
  );
}

/** How each camera was filmed: open while one of them asks. */
function Filmed({ project, colour, readOnly }: { project: Project; colour: ColourHook; readOnly: boolean }) {
  const cams = colour.view?.cameras.filter((c) => project.cameras.find((x) => x.id === c.camera_id)?.recordings.length) ?? [];
  if (!cams.length) return null;
  return (
    <Section title="How it was filmed" tip="Flat (log) footage gets its normal colour back in the app, the MP4 and the clips. Your editor gets it as colour files beside the export." collapsible defaultOpen={false} hold={cams.some((c) => c.found || c.stale || c.ask)}>
      {cams.map((c) => {
        const cam = project.cameras.find((x) => x.id === c.camera_id)!;
        return <CameraColourSetting key={c.camera_id} projectId={project.id} state={c} label={cam.label} heading={cam.label} colour={colour} readOnly={readOnly} recIds={cam.recordings.map((r) => r.id)} />;
      })}
    </Section>
  );
}
