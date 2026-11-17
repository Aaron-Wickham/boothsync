/** The camera's number on its colour. The number is the cue; the colour only helps. */
export default function CamChip({ n, color, reuse = false }: { n: number | null; color: string; reuse?: boolean }) {
  return (
    <span className={`cam-chip${reuse ? " reuse" : ""}`} style={{ backgroundColor: color }} aria-hidden="true">
      {n ?? "–"}
    </span>
  );
}
