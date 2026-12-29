import { useEffect, useState, type ReactNode } from "react";
import { music } from "../../api/client";
import type { AnalysisData, EffectiveDrop } from "../../api/types";
import { intensityWord, shapeWhy, shapeWord } from "../../lib/musicWords";
import { fmtShort } from "../../lib/songMap";

/** A card's words: the song, then its time and one short line. */
export const CardText = ({ t, name, line }: { t: number; name: string; line: ReactNode }) => (
  <span className="drop-card-text">
    <span className="drop-card-song" title={name}>
      {name}
    </span>
    <span className="drop-card-meta t-caption">
      <span className="t-data">{fmtShort(t)}</span>
      {line}
    </span>
  </span>
);

/** A drop's strength as the engine's music/drops tells it: the intensity with the crowd blended in, and its rank. */
export type DropStrength = { intensity: number | null; rank: number | null };

/**
 * Each shown drop's intensity with the crowd (GET …/music/drops), by time. Asked again when the drops change;
 * null until its first answer (the cards say no
 * strength yet, so "Lands big" never turns into "Lands huge"); when it can't answer, the music's own stands.
 */
export function useDropStrength(projectId: string, a: AnalysisData | null): Map<number, DropStrength> | null {
  const [byT, setByT] = useState<Map<number, DropStrength> | null>(null);
  const key = a ? a.drops.filter((d) => d.visible).map((d) => d.t.toFixed(3)).join(",") : "";
  useEffect(() => {
    if (!key) return;
    let live = true;
    void (async () => {
      try {
        const r = await music.drops(projectId);
        if (!live) return;
        setByT(new Map(r.drops.filter((d) => d.visible).map((d) => [d.t, { intensity: d.intensity, rank: d.rank ?? null }])));
      } catch {
        // the engine away or no analysis: the music's own intensity stands
        if (live) setByT((m) => m ?? new Map());
      }
    })();
    return () => {
      live = false;
    };
  }, [projectId, key]);
  return byT;
}

const strengthOf = (d: EffectiveDrop, s: DropStrength | undefined) => (s && s.intensity != null ? s.intensity : (d.intensity ?? null));

/** ", Kick roll, lands big": for the card's accessible name. */
export const feelText = (d: EffectiveDrop, s: DropStrength | undefined) => {
  const shape = shapeWord(d.shape);
  const word = intensityWord(strengthOf(d, s));
  return `${shape ? `, ${shape}` : ""}${word ? `, lands ${word}` : ""}`;
};

/** A card's line: how big it lands; how it was found ("Kick roll") and its rank are the tooltip. */
export function DropFeel({ d, strength, found }: { d: EffectiveDrop; strength?: DropStrength; found?: number }) {
  const word = intensityWord(strengthOf(d, strength));
  if (!word) return null;
  const rank = strength?.rank && found && found > 1 ? (strength.rank === 1 ? "The biggest in this set" : `Number ${strength.rank} of ${found}`) : null;
  return (
    <span aria-hidden="true" title={[shapeWhy(d.shape), rank].filter(Boolean).join(". ") || undefined}>
      {`Lands ${word}`}
    </span>
  );
}
