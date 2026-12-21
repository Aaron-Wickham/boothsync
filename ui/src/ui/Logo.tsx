/**
 * BoothSync logo: the "lanes in sync" mark, then booth/sync, both in the text colour (the brand is black and
 * white). The paths come from docs/brand/kit.py (logoPaths.ts).
 */
import { GAP, MARK, MARK_BOX, MARK_SCALE, WORD, WORD_ASC, WORD_DESC, WORD_W } from "./logoPaths";

interface Props {
  variant?: "lockup" | "mark";
  height?: number;
}

export default function Logo({ variant = "lockup", height = 22 }: Props) {
  if (variant === "mark") {
    const { x, y, w, h } = MARK_BOX;
    return (
      <svg role="img" aria-label="BoothSync" viewBox={`${x} ${y} ${w} ${h}`} width={(height * w) / h} height={height} xmlns="http://www.w3.org/2000/svg">
        <g style={{ fill: "var(--text)" }}>
          {MARK.map((d) => (
            <path key={d} d={d} />
          ))}
        </g>
      </svg>
    );
  }
  // the lockup's own units: the word's ascender to descender is its height
  const markW = MARK_BOX.w * MARK_SCALE;
  const w = markW + GAP + WORD_W;
  const h = WORD_ASC + WORD_DESC;
  return (
    <svg role="img" aria-label="BoothSync" viewBox={`0 0 ${w} ${h}`} width={(height * w) / h} height={height} xmlns="http://www.w3.org/2000/svg">
      <g style={{ fill: "var(--text)" }}>
        <g transform={`scale(${MARK_SCALE}) translate(${-MARK_BOX.x},${-MARK_BOX.y})`}>
          {MARK.map((d) => (
            <path key={d} d={d} />
          ))}
        </g>
        <g transform={`translate(${markW + GAP},${WORD_ASC})`}>
          {WORD.map((d) => (
            <path key={d} d={d} />
          ))}
        </g>
      </g>
    </svg>
  );
}
