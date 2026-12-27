/** What is being graded on the Colour step: the whole set, a camera, or the section or cut under the playhead. */
import type { AnalysisData, ColourLevel, ColourLook, ColourSettings, Grade, GradeBack, Shot } from "../api/types";
import { shotAt } from "./edit";
import { runOf } from "./editSelection";
import { NEW_GRADE, plainGrade } from "./grading";
import { cutNumber, sectionName } from "./ladder";

export type Level = "set" | "camera" | "section" | "cut";
interface Stretch {
  start: number;
  end: number;
  name: string;
}
export type Target =
  | { kind: "set" }
  | { kind: "camera"; id: string }
  | ({ kind: "section" } & Stretch)
  /** `locked`: as the edit has it now */
  | ({ kind: "cut"; camera: string | null; locked: boolean; /** what it has become at its end is graded */ atEnd?: boolean } & Stretch);

export const SET: Target = { kind: "set" };
export const targetKey = (t: Target): string => (t.kind === "set" ? "set" : t.kind === "camera" ? `camera:${t.id}` : `${t.kind}:${t.start}${t.kind === "cut" && t.atEnd ? ":end" : ""}`);
/** the middle: it stays inside when an edge moves a little */
const mid = (s: Stretch) => (s.start + s.end) / 2;
export const levelOf = (t: Target): ColourLevel => (t.kind === "set" ? { camera_id: null } : t.kind === "camera" ? { camera_id: t.id } : t.kind === "section" ? { section_t: mid(t) } : { cut_t: mid(t), ...(t.atEnd && { end: true }) });

type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;

export function sectionAt(data: Data | null, t: number): Target | null {
  const p = data?.parts.find((x) => x.start <= t && t < x.end);
  return p ? { kind: "section", start: p.start, end: p.end, name: sectionName(p, data!, true) } : null;
}

/** The whole cut, over every file of its camera. */
export function cutAt(shots: Shot[], t: number): Extract<Target, { kind: "cut" }> | null {
  const s = shotAt(shots, t);
  if (!s) return null;
  const [a, b] = runOf(shots, shots.indexOf(s));
  return { kind: "cut", start: shots[a].start, end: shots[b].end, name: `Cut ${cutNumber(shots, a)}`, camera: shots[a].camera_id, locked: shots[a].locked };
}

const holds = (x: { start: number; end: number }, t: number) => x.start <= t && t < x.end;
/** What a level has of its own now. */
export function savedOf(view: ColourSettings | null, target: Target): { grade: Grade; look: ColourLook | null; back?: GradeBack } {
  const g = view?.grade;
  if (target.kind === "set") return { grade: g?.all ?? NEW_GRADE, look: view?.look ?? null };
  if (target.kind === "camera") return { grade: g?.cameras[target.id] ?? NEW_GRADE, look: g?.looks[target.id] ?? null, ...(g?.lights?.length && { back: { lights: !g.unlit?.includes(target.id) } }) };
  const own = target.kind === "section" ? g?.sections?.find((s) => holds(s, mid(target))) : g?.cuts?.find((c) => holds(c, mid(target)));
  if (target.kind === "cut" && target.atEnd && own && "grade_to" in own && own.grade_to) // Detail stays as it starts
    return { grade: { ...own.grade_to, detail: own.grade.detail, off: [...own.grade_to.off.filter((t) => t !== "detail"), ...own.grade.off.filter((t) => t === "detail")] }, look: own.look, back: { locked: own.locked } };
  return { grade: own?.grade ?? NEW_GRADE, look: own?.look ?? null, ...(target.kind === "cut" && { back: { locked: own && "locked" in own ? own.locked : target.locked } }) };
}

/** What the cut's grade has become at its end; null while it has one colour all through. */
export const endOf = (view: ColourSettings | null, target: Target | null): Grade | null => (target?.kind === "cut" && view?.grade?.cuts?.find((c) => holds(c, mid(target)))?.grade_to) || null;

/** The look a level shows while it has none of its own. */
export function lookAround(view: ColourSettings | null, target: Target): ColourLook {
  const g = view?.grade;
  const around = target.kind === "cut" ? (g?.sections?.find((s) => holds(s, mid(target)))?.look ?? (target.camera ? g?.looks[target.camera] : null)) : null;
  return around ?? view?.look ?? { name: "natural", strength: 100 };
}

/** Nothing is graded on the levels around it. */
export function plainAround(view: ColourSettings | null, target: Target): boolean {
  const g = view?.grade;
  if (!g || target.kind === "set") return true;
  const more = target.kind === "cut" ? [target.camera ? g.cameras[target.camera] : null, g.sections?.find((s) => holds(s, mid(target)))?.grade] : [];
  return [g.all, ...more].every((x) => !x || plainGrade(x));
}
