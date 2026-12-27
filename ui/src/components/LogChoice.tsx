/** Whose log, then which of theirs: tiles, a maker first. "Other" for one nobody knows the maker of. */
import type { ColourSettings, LogProfileId } from "../api/types";
import { TileGrid } from "../ui/Tile";

export function LogChoice({ name, profiles, value, disabled, onChange }: { name: string; profiles: ColourSettings["profiles"]; value: LogProfileId; disabled?: boolean; onChange: (p: LogProfileId) => void }) {
  const who = profiles.find((p) => p.id === value)?.maker ?? null;
  const makers = [...new Set(profiles.map((p) => p.maker))];
  const theirs = profiles.filter((p) => p.maker === who);
  return (
    <>
      <TileGrid<LogProfileId>
        label={`${name}, whose camera`}
        min={96}
        disabled={disabled}
        options={makers.map((m) => ({ value: m === who ? value : profiles.find((p) => p.maker === m)!.id, name: m ?? "Other" }))}
        value={value}
        onChange={onChange}
      />
      {theirs.length > 1 && <TileGrid<LogProfileId> label={`${name}, which log`} min={148} disabled={disabled} options={theirs.map((p) => ({ value: p.id, name: p.name }))} value={value} onChange={onChange} />}
    </>
  );
}
