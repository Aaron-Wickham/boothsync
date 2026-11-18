/**
 * The picture the Premiere export holds before the first cut and after the last, so the Export
 * step's monitor shows what Premiere will get there. Mirrors engine/src/setcut/export/full_set.py:
 * the first cut runs back to the start handle and the last on to the end handle on their own
 * recordings where those have footage (`_video_items`); where they don't, `_fill` chains stand-ins
 * from the same camera's other recordings first, then any camera, each time taking the recording
 * that runs on longest. Where nothing has picture the stretch stays empty (black).
 *
 * The engine works in sequence frames; this works in master seconds, which picks the same footage.
 */
import type { Shot } from "../api/types";
import type { FadePlan } from "./exportFades";

/** a placed recording's master span (a timeline coverage block) */
export interface PictureBlock {
  recId: string;
  cameraId: string;
  start: number;
  end: number;
}

const EPS = 1e-6;

const stand = (from: Shot, b: PictureBlock, start: number, end: number): Shot => ({
  ...from,
  start,
  end,
  camera_id: b.cameraId,
  recording_id: b.recId,
  locked: false,
  flags: [],
  effects: [],
});

/** Stand-ins over [from, to): the camera's own recordings first, then any; gaps where nothing has picture. */
function fill(like: Shot, blocks: PictureBlock[], from: number, to: number): Shot[] {
  const out: Shot[] = [];
  let cursor = from;
  while (cursor < to - EPS) {
    const live = blocks.filter((b) => b.start <= cursor + EPS && b.end > cursor + EPS);
    if (!live.length) {
      const ahead = blocks.map((b) => b.start).filter((x) => x > cursor && x < to);
      if (!ahead.length) break;
      cursor = Math.min(...ahead);
      continue;
    }
    const mine = live.filter((b) => b.cameraId === like.camera_id);
    const pick = (mine.length ? mine : live).reduce((a, b) => (b.end > a.end ? b : a));
    const end = Math.min(pick.end, to);
    out.push(stand(like, pick, cursor, end));
    cursor = end;
  }
  return out;
}

const ownBlock = (shot: Shot, blocks: PictureBlock[]) =>
  shot.flags.includes("no_footage") || !shot.recording_id ? null : (blocks.find((b) => b.recId === shot.recording_id) ?? null);

/** The edit's shots with the stretches before the first and after the last added as stand-in shots. */
export function exportShots(shots: Shot[], blocks: PictureBlock[], plan: FadePlan | null): Shot[] {
  if (!plan || !shots.length) return shots;
  const first = shots[0];
  const last = shots[shots.length - 1];
  const lead: Shot[] = [];
  const tail: Shot[] = [];
  // a cut whose recording has no picture during it gets no stretch (the engine's pieces come back empty)
  const own0 = plan.start < first.start ? ownBlock(first, blocks) : null;
  if (own0 && own0.start < first.end && own0.end > plan.start) {
    const a = Math.max(plan.start, own0.start);
    // the first cut's own recording, held back as far as it has picture; stand-ins before that
    if (a > plan.start) lead.push(...fill(first, blocks, plan.start, Math.min(a, first.start)));
    if (a < first.start) lead.push(stand(first, own0, a, first.start));
  }
  const own1 = plan.end > last.end ? ownBlock(last, blocks) : null;
  if (own1 && own1.end > last.start && own1.start < plan.end) {
    const b = Math.min(plan.end, own1.end);
    if (b > last.end) tail.push(stand(last, own1, last.end, b));
    if (b < plan.end) tail.push(...fill(last, blocks, Math.max(b, last.end), plan.end));
  }
  return lead.length || tail.length ? [...lead, ...shots, ...tail] : shots;
}
