import { Icon } from "../ui/Icon";
import { TileGrid } from "../ui/Tile";

/** What a project starts as: one DJ set, or a whole night with several. */
export type Filmed = "set" | "event";

/** A recording's waveform, drawn: the same every time. */
const wave = (bars: number) =>
  Array.from({ length: bars }, (_, i) => {
    const half = (0.45 + 0.35 * Math.abs(Math.sin(i * 0.37)) + 0.2 * Math.abs(Math.sin(i * 1.7))) * 12;
    return `M${i + 0.5} ${(12 - half).toFixed(2)}V${(12 + half).toFixed(2)}`;
  }).join("");
const WAVES: Record<Filmed, { bars: number; d: string }> = { set: { bars: 90, d: wave(90) }, event: { bars: 260, d: wave(260) } };
const OUT: Record<Filmed, string[]> = { set: ["1 video"], event: ["Set 1", "Set 2", "Set 3", "Set 4"] };

/** What goes in (the music and the cameras) and what comes out of it. A picture: the words beside it say the same. */
export function FilmedPicture({ of }: { of: Filmed }) {
  return (
    <span className="filmed" aria-hidden="true">
      <svg className="filmed-wave" viewBox={`0 0 ${WAVES[of].bars} 24`} preserveAspectRatio="none">
        <path d={WAVES[of].d} />
      </svg>
      <span className="filmed-cam" />
      <span className="filmed-cam" />
      <Icon name="chevronDown" className="filmed-to" />
      <span className="filmed-out">
        {OUT[of].map((x) => (
          <span key={x}>{x}</span>
        ))}
      </span>
    </span>
  );
}

/** One set, or a whole event: both always in sight, one of them picked. */
export function FilmedTiles({ value, onChange }: { value: Filmed; onChange: (v: Filmed) => void }) {
  return (
    <div className="filmed-tiles">
      <TileGrid<Filmed>
        label="What did you film?"
        min={200}
        value={value}
        onChange={onChange}
        options={[
          { value: "set", name: "One set", caption: "One DJ set, one project", picture: <FilmedPicture of="set" /> },
          { value: "event", name: "A whole event", caption: "Several sets, a project for each", picture: <FilmedPicture of="event" /> },
        ]}
      />
    </div>
  );
}
