import type { EventSet, ProjectSummary } from "../api/types";
import { folderMissing, lastTouched } from "./projectFacts";
import { readStored, writeNow } from "./storage";

/** One of an event's marked sets, and its project: null before it is made, and after it was taken off the list. */
export interface NightSet {
  mark: EventSet;
  p: ProjectSummary | null;
}
/** What the Projects home lists: a project, or an event together with the projects made from it. */
export type Entry = { event: null; p: ProjectSummary } | { event: ProjectSummary; sets: NightSet[] };

export const entryKey = (e: Entry) => (e.event ?? e.p).id;
export const touched = (e: Entry) => (e.event ? [e.event, ...e.sets.flatMap((s) => s.p ?? [])].map(lastTouched).reduce((a, b) => (a > b ? a : b)) : lastTouched(e.p));

/** The list, newest first. An event with marked sets holds them, in the order of the night; a set whose event is off the list stands alone. */
export function homeEntries(projects: ProjectSummary[]): Entry[] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const inNight = new Set<string>();
  const nights = new Map<string, NightSet[]>();
  for (const e of projects) {
    if (!e.event?.sets.length) continue;
    const sets = [...e.event.sets].sort((a, b) => a.start - b.start || a.end - b.end).map((mark) => ({ mark, p: (mark.project_id && byId.get(mark.project_id)) || null }));
    nights.set(e.id, sets);
    for (const s of sets) if (s.p) inNight.add(s.p.id);
  }
  return projects
    .filter((p) => !inNight.has(p.id))
    .map((p): Entry => (nights.has(p.id) ? { event: p, sets: nights.get(p.id)! } : { event: null, p }))
    .sort((a, b) => touched(b).localeCompare(touched(a)));
}

/** Does a search find it: its own name, or the name of any of its sets. */
export const finds = (e: Entry, q: string) =>
  (e.event ? [e.event.name, ...e.sets.map((s) => s.p?.name ?? s.mark.name)] : [e.p.name]).some((n) => n.toLowerCase().includes(q));

const LAST = "boothsync:night:";
/** Remember which set of its event was open last, so the event's Continue goes back to it. */
export const rememberSet = (eventId: string, projectId: string) => writeNow(LAST + eventId, projectId);

const exported = (p: ProjectSummary) => p.home?.stage.key === "exported";
export const exportedCount = (sets: NightSet[]) => sets.filter((s) => s.p && exported(s.p)).length;

/** The set an event's Continue opens: the one worked on last, or when that is exported the next one that isn't. */
export function nextSet(eventId: string, sets: NightSet[]): ProjectSummary | null {
  const open = sets.flatMap((s) => (s.p && !folderMissing(s.p) ? [s.p] : []));
  const last = open.find((p) => p.id === readStored(LAST + eventId));
  return (last && !exported(last) ? last : open.find((p) => !exported(p))) ?? last ?? open[0] ?? null;
}
