/**
 * What a Look preview plays: its cuts, and just the seconds of picture they use. The timeline's own players hold most
 * of the six connections a browser has per address, so a preview that streamed whole files beside them would stop for
 * want of one; a few seconds are read at once and let it go.
 */
import { previewLook, proxyPart } from "../api/client";
import type { LookSettings, Project, Shot } from "../api/types";
import { previewRecordings, previewShots, proxyTime, type Span } from "./clipPreview";

/** seconds of picture before and after what plays, so a player that runs a little late still has frames */
const SPARE_S = 0.5;

export interface LookFootage {
  shots: Shot[];
  /** recording id -> its seconds, and the recording time they start at */
  pictures: Record<string, { src: string; start: number }>;
}

/** The recording seconds each recording plays over the span. */
export function neededParts(project: Pick<Project, "cameras" | "sync">, shots: Shot[], span: Span): Record<string, Span> {
  const out: Record<string, Span> = {};
  for (const rec of previewRecordings(shots)) {
    const at = shots.filter((s) => s.recording_id === rec).flatMap((s) => [Math.max(span.start, s.start), Math.min(span.end, s.end)].map((t) => proxyTime(project, s, t)));
    out[rec] = { start: Math.max(0, Math.min(...at) - SPARE_S), end: Math.max(...at) + SPARE_S };
  }
  return out;
}

/** Rejects when the cuts or a picture can't be had. */
export async function lookFootage(project: Pick<Project, "id" | "cameras" | "sync">, span: Span, settings: LookSettings): Promise<LookFootage> {
  const { shots } = await previewLook(project.id, span.start, span.end, settings);
  const parts = Object.entries(neededParts(project, previewShots(project, shots, span), span));
  const pictures = await Promise.all(parts.map(async ([rec, p]) => [rec, await proxyPart(project.id, rec, p.start, p.end)] as const));
  return { shots, pictures: Object.fromEntries(pictures) };
}
