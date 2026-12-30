/**
 * The Colour step's panel: Auto grade (or Match colour), then a level (the whole set, a camera, or the section or cut under the
 * playhead), a row per tool that says what it changes there, and a row per camera for how it was filmed. Each level's grade is added to the one before it. Everything here is one step of the undo history (lib/useGrading.ts, lib/exportSteps.ts).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { gradeFileUrl } from "../../api/client";
import type { AnalysisData, Grade, Project, Shot } from "../../api/types";
import { filmedValue, type ColourHook } from "../../lib/colour";
import { cutAt, endOf, levelOf, plainAround, sectionAt, SET, targetKey, type Level, type Target } from "../../lib/colourLevel";
import { useExportSteps } from "../../lib/exportSteps";
import { copiedGrade, copyGrade, NEW_GRADE, plainGrade } from "../../lib/grading";
import { canShowColour } from "../../lib/liveColour";
import { usePlayheadSelect, type PlayheadStore } from "../../lib/playhead";
import type { ColourStage } from "../../lib/useColourStage";
import type { ExportHook } from "../../lib/useExport";
import { useGrading, type Ground } from "../../lib/useGrading";
import { Notice } from "../../ui/Notice";
import { Panel } from "../../ui/Panel";
import { RowGroup, Rows } from "../../ui/Rows";
import { Section, WarnValue } from "../../ui/Section";
import { Segmented } from "../../ui/Segmented";
import { Switch } from "../../ui/Switch";
import { Skeleton } from "../../ui/Skeleton";
import { useToast } from "../../ui/Toast";
import { CameraColourSetting } from "../CameraColour";
import CamChip from "../CamChip";
import { ColourLooks, LookRow } from "../ColourLooks";
import { ColourMatchSection } from "../ColourMatch";
import { PanelMenu, type MenuItem } from "../SongMapActions";
import { AutoGrade } from "./AutoGrade";
import { FlatLight } from "./FlatLight";
import { GradePresets } from "./Presets";
import type { StageCamera } from "./Stage";
import { AreasTool } from "./AreasTool";
import { ColoursTool, currentColour, CurvesTool, DetailTool, FIRST_COLOUR, LightTool, ToolRow, WheelsTool, type ColourPickState } from "./Tools";

/** The last frame of a cut, and not the first of the next. */
const LAST = 0.05;
/** Something is set there. */
const Dot = () => <span className="seg-dot" />;
const sameTarget = (a: Target | null, b: Target | null) =>
  a === b || (!!a && !!b && targetKey(a) === targetKey(b) && (a.kind !== "cut" || b.kind !== "cut" || (a.end === b.end && a.locked === b.locked && a.camera === b.camera && a.name === b.name && a.atEnd === b.atEnd)) && (a.kind !== "section" || b.kind !== "section" || (a.end === b.end && a.name === b.name)));

export function ColourPanel({ project, colour, exp, stage, cameras, playhead, seekTo, shots, data, blocked }: {
  project: Project;
  colour: ColourHook;
  exp: ExportHook;
  stage: ColourStage;
  cameras: StageCamera[];
  playhead: PlayheadStore;
  seekTo: (t: number) => void;
  /** the set's cuts; none before there are any */
  shots: Shot[];
  data: Pick<AnalysisData, "songs" | "parts" | "drops"> | null;
  /** why nothing can be changed now */
  blocked: string | null;
}) {
  // the open row; undefined until one is pressed: a camera that needs an answer, else Look
  const [row, setRow] = useState<string | null>();
  const [presets, setPresets] = useState(false);
  const presetsHead = useRef<HTMLHeadingElement>(null);
  const [pick, setPick] = useState<ColourPickState>(FIRST_COLOUR);
  const [drawable] = useState(canShowColour);
  const toast = useToast();
  const { matchColour } = useExportSteps(project, exp);
  const { view } = colour;
  const g = view?.grade;
  const only = row === "colours" && pick.alone && stage.showing !== "before" ? (at: Grade) => (at.off.includes("colours") ? null : currentColour(at, pick)) : null;
  const { level, camera } = stage;
  const [atEnd, setAtEnd] = useState(false);
  const [turning, setTurning] = useState<number | null>(null); // the start of a cut that is about to change on its way: its end is graded from the press on
  const cutTarget = useCallback((t: number): Target | null => {
    const c = cutAt(shots, t);
    return c && { ...c, atEnd: atEnd && (!!endOf(view, c) || turning === c.start) };
  }, [shots, view, atEnd, turning]);
  const at = useCallback((t: number): Target | null => (level === "camera" ? (camera ? { kind: "camera", id: camera } : null) : level === "section" ? sectionAt(data, t) : level === "cut" ? cutTarget(t) : SET), [level, camera, data, cutTarget]);
  const target = usePlayheadSelect(playhead, at, sameTarget);
  const ground = useMemo<Ground>(() => ({
    now: playhead.get,
    shots,
    bounds: (t) => {
      const x = cutAt(shots, t) ?? sectionAt(data, t);
      return x && "start" in x ? [x.start, x.end] : null;
    },
  }), [playhead, shots, data]);
  const grading = useGrading(project.id, colour, target, only, ground);
  const busy = !!colour.auto;
  const { setPicking } = stage;
  useEffect(() => {
    if (busy) setPicking(null);
  }, [busy, setPicking]);
  const off = !!blocked || !view || busy;
  const on = grading.held ? grading.target : target;
  const cam = cameras.find((c) => c.camera.id === (on?.kind === "camera" ? on.id : on?.kind === "cut" ? on.camera : null));
  const name = on && "name" in on ? on.name : null;
  const { grade } = grading;

  const paste = () => {
    const got = copiedGrade();
    if (got) grading.save("Paste grade", got);
  };
  const saveFile = () => {
    const a = document.createElement("a");
    a.href = gradeFileUrl(project.id, levelOf(grading.target));
    a.download = `${project.name}${name ? ` ${name}` : cam ? ` ${cam.camera.label}` : ""}.cube`.replace(/[/:]/g, "-");
    a.click();
  };
  // asked for from the menu: the row is there from now on, and takes focus
  useEffect(() => {
    if (presets) presetsHead.current?.querySelector("button")?.focus();
  }, [presets]);
  const plain = plainGrade(grade);
  const nothing = plain && grading.look.name === "natural" && plainAround(view, grading.target);
  const menu: MenuItem[] = [
    { label: "Presets", run: () => (setPresets(true), setOpen("presets")) },
    { label: "Copy grade", disabled: plain, hint: "Nothing is changed here yet", run: () => {
        copyGrade(grade);
        toast("Grade copied");
      } },
    { label: "Paste grade", edit: true, disabled: busy || !on || !copiedGrade(), hint: copiedGrade() ? undefined : "Copy a grade first", run: paste },
    { label: "Save as a LUT…", disabled: nothing || !on, hint: nothing ? "Nothing is changed here yet" : undefined, run: saveFile },
    { label: "Reset every tool", edit: true, disabled: busy || plain, hint: plain ? "Nothing is changed here yet" : undefined, run: () => grading.save("Reset the grade", NEW_GRADE) },
  ];
  const levels = [
    { value: "set" as const, label: "Whole set", title: "Every camera", icon: g && (!plainGrade(g.all) || view.look.name !== "natural") ? <Dot /> : undefined },
    { value: "camera" as const, label: "Camera", title: "One camera, on top of the whole set", icon: g && (Object.values(g.cameras).some((x) => !plainGrade(x)) || Object.keys(g.looks).length > 0) ? <Dot /> : undefined },
    { value: "section" as const, label: "Section", title: data?.parts.length ? "The section under the playhead, on every camera" : "There are no sections yet", disabled: !data?.parts.length, icon: g?.sections?.length ? <Dot /> : undefined },
    { value: "cut" as const, label: "This cut", title: shots.length ? "The cut under the playhead. Its color locks it." : "There are no cuts yet", disabled: !shots.length, icon: g?.cuts?.length ? <Dot /> : undefined },
  ];
  const ending = on?.kind === "cut" && !!on.atEnd;
  const asks = view?.cameras.find((c) => (c.ask || c.found) && project.cameras.find((x) => x.id === c.camera_id)?.recordings.length);
  const wanted = row === undefined ? (asks ? asks.camera_id : "look") : row;
  const open = ending && (wanted === "look" || wanted === "detail") ? "light" : wanted; // those two are the start's
  const setOpen = (next: string | null) => (stage.setPicking(null), setRow(next));
  const same = ending ? "The same all through a cut: set it at the start" : null;
  const level1 = targetKey(grading.target);
  const props = { grading, disabled: off || !on };
  const end = endOf(view, on) ?? (on?.kind === "cut" && turning === on.start ? grade : null);
  /** The start or the end of the cut is graded, with the playhead there to see it. */
  const goTo = (last: boolean) => {
    if (on?.kind !== "cut") return;
    setAtEnd(last);
    seekTo(last ? Math.max(on.start, on.end - LAST) : on.start + 0.01);
  };
  const changes = () => {
    if (on?.kind !== "cut") return;
    if (!end) setTurning(on.start);
    void grading.setEnd(end ? "One color through the cut" : "Change over the cut", end ? null : grade, end).then(() => setTurning(null));
    if (end) setAtEnd(false);
    else goTo(true);
  };
  // Auto grade does what Match colour did: a set matched before keeps its switch until it is graded
  const oldMatch = view && (view.match.on || !(view.auto?.available || view.auto?.done));

  return (
    <Panel title="Color" icon="colour" className="edit-panel colour-panel" actions={view && <PanelMenu items={menu} readOnly={!!blocked} reason={blocked ?? ""} label="Grade actions" />}>
      {blocked && <p className="t-caption disabled-reason">{blocked}</p>}
      {colour.failed && (
        <Notice tone="error" role="alert" action={{ label: "Try again", onClick: colour.refetch }}>
          Couldn't load the color.
        </Notice>
      )}
      {!view && !colour.failed && <Skeleton height={240} />}
      {view && !drawable && <Notice tone="warning">This Mac can't show the color here. The video you save still has it.</Notice>}
      {view && (
        <Rows open={open} onOpen={setOpen}>
          {(view.auto?.available || view.auto?.done) && <AutoGrade project={project} colour={colour} cameras={cameras} blocked={blocked} />}
          <FlatLight projectId={project.id} colour={colour} cameras={cameras} seekTo={seekTo} />
          {exp.view && oldMatch && <ColourMatchSection project={project} view={exp.view} onChange={matchColour} disabled={!!blocked || busy} />}
          <div className="group colour-level">
            <Segmented<Level> label="What to grade" options={levels} value={stage.level} onChange={stage.setLevel} />
            {(cam || name) && (
              <p className="colour-who">
                {name && <span className="t-label">{name}</span>}
                {cam && <CamChip n={cam.n} color={cam.color} reuse={cam.reuse} />}
                {cam && <span className={name ? "t-caption" : "t-label"}>{cam.camera.label}</span>}
              </p>
            )}
            {!on && level !== "camera" && <p className="t-caption" role="status">{level === "section" ? "No section here. Move the playhead into one." : "No cut here. Move the playhead onto one."}</p>}
            {on?.kind === "cut" && <Switch label="Change over the cut" title="Its color goes from one grade to another, from its start to its end" checked={!!end} disabled={off} onChange={changes} />}
            {on?.kind === "cut" && end && <Segmented<boolean> label="Which end to grade" options={[{ value: false, label: "Start" }, { value: true, label: "End" }]} value={!!on.atEnd} onChange={goTo} />}
          </div>
          {presets && <GradePresets projectId={project.id} colour={colour} titleRef={presetsHead} {...props} />}
            {/* its content is keyed by level: a value half typed on one camera is never saved on another */}
            <LookRow colour={colour} unavailable={same} {...props}>
              <ColourLooks key={level1} projectId={project.id} colour={colour} {...props} />
            </LookRow>
            <ToolRow tool="light" name="Light" {...props}>
              <LightTool key={level1} projectId={project.id} stage={stage} {...props} />
            </ToolRow>
            <ToolRow tool="wheels" name="Wheels" {...props}>
              <WheelsTool key={level1} {...props} />
            </ToolRow>
            <ToolRow tool="curves" name="Curves" {...props}>
              <CurvesTool key={level1} {...props} />
            </ToolRow>
            <ToolRow tool="colours" name="Colors" {...props}>
              <ColoursTool key={level1} projectId={project.id} stage={stage} state={pick} setState={setPick} {...props} />
            </ToolRow>
            <ToolRow tool="areas" name="Areas" {...props}>
              <AreasTool key={level1} project={project} stage={stage} {...props} />
            </ToolRow>
            <ToolRow tool="detail" name="Detail" unavailable={same} {...props}>
              <DetailTool key={level1} {...props} />
            </ToolRow>
          <Filmed project={project} cameras={cameras} colour={colour} readOnly={!!blocked || busy} />
        </Rows>
      )}
    </Panel>
  );
}

/** How each camera was filmed: a row each, with the choice inside. One that needs an answer says so. */
function Filmed({ project, cameras, colour, readOnly }: { project: Project; cameras: StageCamera[]; colour: ColourHook; readOnly: boolean }) {
  const cams = colour.view?.cameras.filter((c) => project.cameras.find((x) => x.id === c.camera_id)?.recordings.length) ?? [];
  if (!cams.length) return null;
  return (
    <RowGroup title="How it was filmed" tip="Flat (log) footage gets its normal color back in the app, the MP4 and the clips. Your editor gets it as color files beside the export.">
      {cams.map((c) => {
        const cam = project.cameras.find((x) => x.id === c.camera_id)!;
        const shown = cameras.find((x) => x.camera.id === c.camera_id);
        const { say, ask } = filmedValue(c);
        return (
          <Section key={c.camera_id} id={c.camera_id} title={cam.label} lead={shown && <CamChip n={shown.n} color={shown.color} reuse={shown.reuse} />} value={ask ? <WarnValue>{say}</WarnValue> : say} lazy>
            <CameraColourSetting projectId={project.id} state={c} label={cam.label} colour={colour} readOnly={readOnly} recs={cam.recordings} />
          </Section>
        );
      })}
    </RowGroup>
  );
}
