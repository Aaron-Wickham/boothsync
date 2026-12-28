/** Areas: a part of the camera's picture with light of its own. The shape is moved on the picture (AreaShape), its light here. */
import { useEffect, useRef, useState } from "react";
import type { Area, AreaShape, Project } from "../../api/types";
import { AREAS_MOST, newArea, SHAPES } from "../../lib/areas";
import type { ColourStage } from "../../lib/useColourStage";
import { useFollowDj } from "../../lib/useFollowDj";
import { Button } from "../../ui/Button";
import { Section } from "../../ui/Section";
import { Segmented } from "../../ui/Segmented";
import { Switch } from "../../ui/Switch";
import { AmountRow } from "../motion/Numbers";
import { LightRows, ToolActions, type ToolProps } from "./Tools";

const NAMES: Record<AreaShape, string> = { oval: "Oval", rectangle: "Rectangle", gradient: "Gradient" };
const DRAWN: Record<AreaShape, React.ReactNode> = {
  oval: <ellipse cx="8" cy="8" rx="6.5" ry="4.5" />,
  rectangle: <rect x="2" y="3.5" width="12" height="9" />,
  gradient: <path d="M2 4H14M2 8H14M2 12H14" strokeDasharray="12 0 6 3 2 4" />,
};
const Shape = ({ of }: { of: AreaShape }) => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">{DRAWN[of]}</svg>;
/** "Oval", and "Oval 2" for the second */
const nameOf = (all: Area[], i: number) => {
  const n = all.slice(0, i + 1).filter((a) => a.shape === all[i].shape).length;
  return `${NAMES[all[i].shape]}${n > 1 ? ` ${n}` : ""}`;
};

export function AreasTool({ project, grading, disabled: locked, stage }: ToolProps & { project: Project; stage: ColourStage }) {
  const { grade, drag, save } = grading;
  const { areas } = grade;
  const [picked, setPicked] = useState(0);
  const at = Math.min(picked, areas.length - 1);
  const area: Area | undefined = areas[at];
  const off = grade.off.includes("areas");
  const disabled = locked || off;
  const put = (a: Area) => ({ ...grade, areas: areas.map((x, i) => (i === at ? a : x)) });

  const { camera_id, cut_t } = grading.now().level;
  const follow = useFollowDj(project, area, `${at} of ${areas.length}`, (label, a) => save(label, put(a)), camera_id == null && cut_t === undefined);

  // its shape is on the picture while this tool is open
  const live = useRef({ put, drag, save });
  live.current = { put, drag, save };
  const { setShaping } = stage;
  const shape = area && !disabled ? JSON.stringify(area) : null;
  useEffect(() => {
    setShaping(shape ? { area: JSON.parse(shape) as Area, onDrag: (a) => live.current.drag(live.current.put(a)), onCommit: (a) => live.current.save("Move an area", live.current.put(a)) } : null);
  }, [shape, at, setShaping]);
  useEffect(() => () => setShaping(null), [setShaping]);

  const add = (kind: AreaShape) => {
    setPicked(areas.length);
    save("Add an area", { ...grade, areas: [...areas, newArea(kind)] });
  };
  const full = areas.length >= AREAS_MOST;
  return (
    <>
      <Section title="Areas" action={<ToolActions tool="areas" name="Areas" grading={grading} disabled={locked} />}>
        <div className="area-add" role="group" aria-label="Add an area">
          {SHAPES.map((k) => (
            <Button key={k} size="sm" aria-label={`Add: ${NAMES[k]}`} title={full ? `${AREAS_MOST} areas is the most` : "Give a part of the picture its own light"} disabled={disabled || full} onClick={() => add(k)}>
              <Shape of={k} />
              {NAMES[k]}
            </Button>
          ))}
        </div>
        {areas.length > 1 && (
          <div className="area-list">
            <Segmented<number> label="Area" options={areas.map((_, i) => ({ value: i, label: nameOf(areas, i) }))} value={at} onChange={setPicked} />
          </div>
        )}
      </Section>
      {area && (
        <div key={at}>
          <Section
            title={nameOf(areas, at)}
            action={
              <Button variant="ghost" size="sm" aria-label={`Remove ${nameOf(areas, at)}`} disabled={disabled} onClick={() => save("Remove an area", { ...grade, areas: areas.filter((_, i) => i !== at) })}>
                Remove
              </Button>
            }
          >
            <LightRows of="light" value={area} disabled={disabled} onDrag={(a) => drag(put(a))} onCommit={(label, a) => save(`${label} of an area`, put(a))} />
            <LightRows of="colour" value={area} disabled={disabled} onDrag={(a) => drag(put(a))} onCommit={(label, a) => save(`${label} of an area`, put(a))} />
          </Section>
          {area.shape !== "gradient" && (
            <Section title="Where it is">
              <Switch label="Follow the DJ" title="It moves on the picture as the DJ does" checked={!!area.follow} disabled={disabled || follow.busy} onChange={follow.toggle} />
              {follow.note && <p className="t-caption" role="status">{follow.note}</p>}
            </Section>
          )}
          {area.shape !== "gradient" && (
            <Section title="Edge">
              <div className="grade-rows">
                <AmountRow label="Softness" field={{ min: 0, max: 100, step: 1 }} unit="" rest={50} value={area.soft} disabled={disabled} onDrag={(v) => drag(put({ ...area, soft: v }))} onCommit={(v) => save("Softness of an area", put({ ...area, soft: v }))} />
              </div>
              <Switch label="Everything outside it" title="The light goes on the rest of the picture instead" checked={area.outside} disabled={disabled} onChange={() => save("Turn an area inside out", put({ ...area, outside: !area.outside }))} />
            </Section>
          )}
        </div>
      )}
    </>
  );
}
