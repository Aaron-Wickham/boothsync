/**
 * The picture the Premiere export holds before the first cut and after the last, so the Export
 * step's monitor shows what Premiere will get there. Mirrors engine/src/boothsync/export/full_set.py:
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

/** The cut stretched to [start, end]: its Motion re-spanned over the stretch, as the engine's Scale keys run. */
const stretch = (s: Shot, start: number, end: number): Shot =>
  start === s.start && end === s.end
    ? s
    : {
        ...s,
        start,
        end,
        effects: s.effects.map((e) => (e.kind === "motion" ? { ...e, start: e.start === s.start ? start : e.start, end: e.end === s.end ? end : e.end } : e)),
      };

/**
 * The edit's shots as the export holds them: the first cut stretched back to the start handle and the last
 * on to the end handle on their own recordings (keeping their Motion over the stretch, spec §6.5), with
 * effect-less stand-ins where those have no picture. A first or last cut with no footage stays black and
 * the stand-ins fill the stretch up to it.
 */
export function exportShots(shots: Shot[], blocks: PictureBlock[], plan: FadePlan | null): Shot[] {
  if (!plan || !shots.length) return shots;
  const out = [...shots];
  const lead: Shot[] = [];
  const tail: Shot[] = [];
  const first = out[0];
  if (plan.start < first.start) {
    // the engine's pieces: the cut's own recording where it has picture between S and the cut's end
    const own = ownBlock(first, blocks);
    const a = own && own.start < first.end && own.end > plan.start ? Math.max(plan.start, own.start) : first.start;
    const from = Math.min(a, first.start);
    if (from > plan.start) lead.push(...fill(first, blocks, plan.start, from));
    out[0] = stretch(first, from, first.end);
  }
  const last = out[out.length - 1];
  if (plan.end > last.end) {
    const own = ownBlock(last, blocks);
    const b = own && own.end > last.start && own.start < plan.end ? Math.min(plan.end, own.end) : last.end;
    const to = Math.max(b, last.end);
    out[out.length - 1] = stretch(last, last.start, to);
    if (to < plan.end) tail.push(...fill(last, blocks, to, plan.end));
  }
  const same = lead.length === 0 && tail.length === 0 && out.every((s, i) => s === shots[i]);
  return same ? shots : [...lead, ...out, ...tail];
}
