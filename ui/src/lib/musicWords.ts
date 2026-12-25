/**
 * The music features in words: a drop's shape and how big it lands, a song's key, how a DJ history's times
 * were lined up, where a track is heard. Pure helpers; the engine decides every value.
 */
import type { DropShape, EffectiveSong, HistoryAlignment } from "../api/types";

/** How a drop was found, in words for its card: "Bass returns", "Kick roll", "Break". */
export const shapeWord = (s: DropShape | null | undefined): string | null =>
  s === "roll" ? "Kick roll" : s === "break" ? "Break" : s === "return" ? "Bass returns" : null;

/** The longer wording, for a title and screen readers. */
export const shapeWhy = (s: DropShape | null | undefined): string | null =>
  s === "roll" ? "A kick roll leads into it" : s === "break" ? "It lands after a break" : s === "return" ? "The kick and bass return" : null;

/** How big a drop lands (0–1), in a word. */
export function intensityWord(v: number | null | undefined): string | null {
  if (v == null || !Number.isFinite(v)) return null;
  return v >= 0.75 ? "huge" : v >= 0.5 ? "big" : v >= 0.25 ? "medium" : "gentle";
}

/** A song's key in Camelot ("8A"), null when the analysis has none. */
export const songKey = (s: Pick<EffectiveSong, "key">): string | null => (s.key ? s.key : null);

/** "8A · A minor", "8A · A minor · unclear": the key's title. */
export function songKeyTitle(s: Pick<EffectiveSong, "key" | "key_name" | "key_confidence">): string | null {
  if (!s.key) return null;
  const unclear = s.key_confidence != null && s.key_confidence < 0.4;
  return [s.key, s.key_name, unclear ? "unclear" : null].filter(Boolean).join(" · ");
}

const FORMAT: Record<string, string> = {
  rekordbox_xml: "rekordbox",
  rekordbox_txt: "rekordbox",
  serato_csv: "Serato",
  traktor_nml: "Traktor",
  cue: "CUE sheet",
};
export const historyFormat = (f: string) => FORMAT[f] ?? "DJ history";

/** A DJ history's times on the set's clock, how sure: "sure", "fairly sure", "a guess". */
export const ALIGN_WORD: Record<HistoryAlignment["confidence"], string> = { high: "sure", medium: "fairly sure", low: "a guess" };

/** The one line under the tracklist's head after a DJ history: "From rekordbox · times sure". */
export function alignmentLine(a: HistoryAlignment): string {
  return `From ${historyFormat(a.format)} · ${a.timed ? `times ${ALIGN_WORD[a.confidence]}` : "order only"}`;
}

/** The detail, for its title: how many tracks agreed and how closely. */
export function alignmentDetail(a: HistoryAlignment): string {
  if (!a.timed) return "The history had no times: only the order was used.";
  const n = a.anchors;
  const agree = n ? `${n} ${n === 1 ? "track" : "tracks"} placed in the set agree` : "Nothing in the set to check the times against";
  const spread = a.spread_s != null && n ? `, within ${a.spread_s < 1 ? "a second" : `${Math.round(a.spread_s)} s`}` : "";
  return `${agree}${spread}.`;
}

/** "12:34", or "1:02:03" past an hour. */
export function clock(s: number): string {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** "Heard 4:48–9:57, 12:01–12:30" (null with none). */
export function heardText(spans: readonly (readonly [number, number])[] | null | undefined): string | null {
  if (!spans?.length) return null;
  return `Heard ${spans.map(([a, b]) => `${clock(a)}–${clock(b)}`).join(", ")}`;
}
