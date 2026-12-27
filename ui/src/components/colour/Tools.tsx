/** The grading tools. Each control draws its change on the picture as it moves and saves it when it is let go. */
import { useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { ColourName, CurveName, Grade, GradeDetail, GradeLight, GradeTool, HueCurveName, OneColour, WheelName } from "../../api/types";
import { colourApi } from "../../api/client";
import { HUES, NEW_WHEEL, oneColour, resetTool, switchTool, used, withColour, withWheel } from "../../lib/grading";
import type { ColourStage } from "../../lib/useColourStage";
import type { Grading } from "../../lib/useGrading";
import { Button } from "../../ui/Button";
import { Section } from "../../ui/Section";
import { Segmented } from "../../ui/Segmented";
import { Switch } from "../../ui/Switch";
import { useToast } from "../../ui/Toast";
import { AmountRow } from "../motion/Numbers";
import { CurveBox } from "./CurveBox";
import { Wheel } from "./Wheel";

export interface ToolProps {
  grading: Grading;
  disabled: boolean;
}

/** Turn it off to compare, or start it again; there once it does something. */
export function ToolActions({ tool, name, grading, disabled }: ToolProps & { tool: GradeTool; name: string }) {
  const { grade, save } = grading;
  if (!used(grade, tool)) return null;
  const off = grade.off.includes(tool);
  return (
    <span className="tool-actions">
      <Button variant="ghost" size="sm" aria-label={`Turn ${name} ${off ? "on" : "off"}`} disabled={disabled} onClick={() => save(`${name} ${off ? "on" : "off"}`, switchTool(grade, tool, off))}>
        {off ? "Turn on" : "Turn off"}
      </Button>
      <Button variant="ghost" size="sm" aria-label={`Reset ${name}`} disabled={disabled} onClick={() => save(`Reset ${name}`, resetTool(grade, tool))}>
        Reset
      </Button>
    </span>
  );
}

const AMOUNT = { min: -100, max: 100, step: 1 };
const LIGHT: [keyof GradeLight, string, { min: number; max: number; step: number }][] = [
  ["exposure", "Exposure", { min: -3, max: 3, step: 0.1 }],
  ["contrast", "Contrast", AMOUNT],
  ["highlights", "Highlights", AMOUNT],
  ["shadows", "Shadows", AMOUNT],
  ["whites", "Whites", AMOUNT],
  ["blacks", "Blacks", AMOUNT],
];
const COLOUR: typeof LIGHT = [
  ["temperature", "Temperature", AMOUNT],
  ["tint", "Tint", AMOUNT],
  ["saturation", "Saturation", { min: 0, max: 200, step: 1 }],
  ["vibrance", "Vibrance", AMOUNT],
];

/** The controls of a light: a grade's, or an area's. */
export function LightRows<T extends GradeLight>({ of, value, disabled, onDrag, onCommit }: { of: "light" | "colour"; value: T; disabled: boolean; onDrag: (v: T) => void; onCommit: (label: string, v: T) => void }) {
  return (
    <div className="grade-rows">
      {(of === "light" ? LIGHT : COLOUR).map(([key, label, field]) => (
        <AmountRow key={key} label={label} field={field} unit={key === "exposure" ? "stops" : ""} rest={key === "saturation" ? 100 : 0} value={value[key]} disabled={disabled} onDrag={(v) => onDrag({ ...value, [key]: v })} onCommit={(v) => onCommit(label, { ...value, [key]: v })} />
      ))}
    </div>
  );
}

export function LightTool({ grading, disabled: locked, stage, projectId }: ToolProps & { stage: ColourStage; projectId: string }) {
  const { grade, drag, save } = grading;
  const toast = useToast();
  const disabled = locked || grade.off.includes("light");
  const picking = stage.picking?.what === "white";
  const pickWhite = () =>
    stage.setPicking(
      picking
        ? null
        : {
            what: "white",
            done: async ({ rec, of, rgb }) => {
              const at = grading.now(); // the panel works while the pick waits: this is the grade now
              const got = await colourApi.pick(projectId, { rec_id: rec, of, ...at.level, grade: at.grade, rgb }).catch(() => null);
              if (grading.now().key !== at.key) return;
              if (!got) return void toast("Couldn't read that spot. Try again.");
              if (!got.white) return void toast("That spot is too dark or too bright. Pick something light grey.");
              save("Pick white", { ...grading.now().grade, ...got.white });
            },
          },
    );
  return (
    <>
      <Section title="Light" action={<ToolActions tool="light" name="Light" grading={grading} disabled={locked} />}>
        <LightRows of="light" value={grade} disabled={disabled} onDrag={drag} onCommit={save} />
      </Section>
      <Section
        title="Colour"
        action={
          <Button variant="ghost" size="sm" aria-pressed={picking} disabled={disabled} title="Click something white or grey in the picture" onClick={pickWhite}>
            Pick white
          </Button>
        }
      >
        <LightRows of="colour" value={grade} disabled={disabled} onDrag={drag} onCommit={save} />
      </Section>
    </>
  );
}

const SHARE = { min: 0, max: 100, step: 1 };
const DETAIL: [keyof GradeDetail, string, typeof SHARE][] = [
  ["sharpen", "Sharpen", AMOUNT],
  ["noise", "Less noise", SHARE],
  ["grain", "Grain", SHARE],
  ["fade", "Fade", SHARE],
  ["vignette", "Vignette", SHARE],
];

export function DetailTool({ grading, disabled }: ToolProps) {
  const { grade, drag, save } = grading;
  const set = (key: keyof GradeDetail, v: number) => ({ ...grade, detail: { ...grade.detail, [key]: v } });
  return (
    <Section title="Detail" action={<ToolActions tool="detail" name="Detail" grading={grading} disabled={disabled} />}>
      <div className="grade-rows">
        {DETAIL.map(([key, label, field]) => (
          <AmountRow key={key} label={label} field={field} unit="" rest={0} value={grade.detail[key]} disabled={disabled || grade.off.includes("detail")} onDrag={(v) => drag(set(key, v))} onCommit={(v) => save(label, set(key, v))} />
        ))}
      </div>
    </Section>
  );
}

const WHEELS: [WheelName, string][] = [
  ["shadows", "Shadows"],
  ["midtones", "Midtones"],
  ["highlights", "Highlights"],
  ["everything", "Everything"],
];

export function WheelsTool({ grading, disabled }: ToolProps) {
  const { grade, drag, save } = grading;
  return (
    <Section title="Wheels" action={<ToolActions tool="wheels" name="Wheels" grading={grading} disabled={disabled} />}>
      <div className="wheels">
        {WHEELS.map(([name, label]) => (
          <Wheel key={name} label={label} value={grade.wheels[name] ?? NEW_WHEEL} disabled={disabled || grade.off.includes("wheels")} onDrag={(v) => drag(withWheel(grade, name, v))} onCommit={(v) => save(`${label} wheel`, withWheel(grade, name, v))} />
        ))}
      </div>
    </Section>
  );
}

const CURVES: { value: CurveName; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "red", label: "Red" },
  { value: "green", label: "Green" },
  { value: "blue", label: "Blue" },
];

const HUE_CURVES: { value: HueCurveName; label: string; title: string }[] = [
  { value: "shade", label: "Shade", title: "Turn a colour toward its neighbours" },
  { value: "saturation", label: "Saturation", title: "Give a colour more or less strength" },
  { value: "brightness", label: "Brightness", title: "Make a colour brighter or darker" },
];

export function CurvesTool({ grading, disabled }: ToolProps) {
  const [which, setWhich] = useState<CurveName>("light");
  const [hue, setHue] = useState<HueCurveName>("shade");
  const hueLabel = HUE_CURVES.find((c) => c.value === hue)!.label;
  const { grade, drag, save } = grading;
  const label = CURVES.find((c) => c.value === which)!.label;
  return (
    <>
      <Section title="Curves" action={<ToolActions tool="curves" name="Curves" grading={grading} disabled={disabled} />}>
        <Segmented<CurveName> label="Curve" options={CURVES} value={which} onChange={setWhich} />
        <CurveBox
          key={which}
          name={which}
          label={label}
          value={grade.curves[which]}
          disabled={disabled || grade.off.includes("curves")}
          onDrag={(v) => drag({ ...grade, curves: { ...grade.curves, [which]: v } })}
          onCommit={(v) => save(`${label} curve`, { ...grade, curves: { ...grade.curves, [which]: v } })}
        />
      </Section>
      <Section title="Curves by colour">
        <Segmented<HueCurveName> label="Curve by colour" options={HUE_CURVES} value={hue} onChange={setHue} />
        <CurveBox
          key={hue}
          round
          name={hue}
          label={`${hueLabel} by colour`}
          value={grade.hues[hue]}
          disabled={disabled || grade.off.includes("curves")}
          onDrag={(v) => drag({ ...grade, hues: { ...grade.hues, [hue]: v } })}
          onCommit={(v) => save(`${hueLabel} by colour`, { ...grade, hues: { ...grade.hues, [hue]: v } })}
        />
      </Section>
    </>
  );
}

const SWATCHES: [Exclude<ColourName, "picked">, string][] = [
  ["red", "Red"],
  ["skin", "Skin"],
  ["yellow", "Yellow"],
  ["green", "Green"],
  ["blue", "Blue"],
  ["purple", "Purple"],
];
const MOVES: ["shade" | "saturation" | "brightness", string][] = [
  ["shade", "Shade"],
  ["saturation", "Saturation"],
  ["brightness", "Brightness"],
];

export interface ColourPickState {
  name: ColourName;
  /** what each colour is before it has been moved: its hue (a picked one's) and range */
  kept: Partial<Record<ColourName, OneColour>>;
  alone: boolean;
}
export const FIRST_COLOUR: ColourPickState = { name: "red", kept: {}, alone: false };
export const currentColour = (grade: Grade, s: ColourPickState): OneColour => grade.colours[s.name] ?? s.kept[s.name] ?? oneColour(s.name === "picked" ? 0 : HUES[s.name]);

export function ColoursTool({ grading, disabled: locked, stage, projectId, state, setState }: ToolProps & { stage: ColourStage; projectId: string; state: ColourPickState; setState: Dispatch<SetStateAction<ColourPickState>> }) {
  const { grade, drag, save } = grading;
  const toast = useToast();
  const disabled = locked || grade.off.includes("colours");
  const c = currentColour(grade, state);
  const picking = stage.picking?.what === "colour";
  const pick = () =>
    stage.setPicking(
      picking
        ? null
        : {
            what: "colour",
            done: async ({ rec, of, rgb }) => {
              const at = grading.now();
              const got = await colourApi.pick(projectId, { rec_id: rec, of, ...at.level, grade: at.grade, rgb }).catch(() => null);
              if (grading.now().key !== at.key) return;
              if (!got) return void toast("Couldn't read that spot. Try again.");
              const { hue } = got;
              if (hue === null) return void toast("That spot has no colour. Pick a stronger one.");
              setState((s) => ({ ...s, name: "picked", kept: { ...s.kept, picked: oneColour(hue) } }));
              // the moves made on the last picked colour go with it
              const now = grading.now().grade;
              const was = now.colours.picked;
              if (was) save("Picked colour", withColour(now, "picked", { ...was, hue }));
            },
          },
    );
  const hasPicked = !!(grade.colours.picked ?? state.kept.picked);
  const commit = (label: string, next: OneColour) => {
    setState({ ...state, kept: { ...state.kept, [state.name]: oneColour(next.hue, next.range) } });
    save(label, withColour(grade, state.name, next));
  };
  const swatch = (name: ColourName, label: string, style?: React.CSSProperties): ReactNode => (
    <button key={name} type="button" className="swatch" data-colour={name} style={style} aria-pressed={state.name === name} aria-label={grade.colours[name] ? `${label}, changed` : label} title={label} disabled={disabled} onClick={() => setState({ ...state, name })}>
      {grade.colours[name] && <span className="swatch-dot" />}
    </button>
  );
  return (
    <Section title="Pick a colour" action={<ToolActions tool="colours" name="Colours" grading={grading} disabled={locked} />}>
      <div className="swatches" role="group" aria-label="Colour">
        {SWATCHES.map(([name, label]) => swatch(name, label))}
        {hasPicked && swatch("picked", "Picked", { "--hue": (grade.colours.picked ?? state.kept.picked)!.hue } as React.CSSProperties)}
      </div>
      <Button size="sm" aria-pressed={picking} disabled={disabled} title="Click a colour in the picture" onClick={pick}>
        From picture
      </Button>
      <div className="grade-rows">
        {MOVES.map(([key, label]) => (
          <AmountRow key={key} label={label} field={AMOUNT} unit="" rest={0} value={c[key]} disabled={disabled} onDrag={(v) => drag(withColour(grade, state.name, { ...c, [key]: v }))} onCommit={(v) => commit(`${label} of a colour`, { ...c, [key]: v })} />
        ))}
        <AmountRow label="Range" field={{ min: 0, max: 100, step: 1 }} unit="" rest={40} value={c.range} disabled={disabled} onDrag={(v) => drag(withColour(grade, state.name, { ...c, range: v }))} onCommit={(v) => commit("Range of a colour", { ...c, range: v })} />
      </div>
      <Switch label="Show only this colour" title="The rest of the picture goes grey, to see what is picked" checked={state.alone} disabled={disabled} onChange={() => setState({ ...state, alone: !state.alone })} />
    </Section>
  );
}
