/**
 * Looks: four ready-made ways to cut the set, at the top of the Cuts panel. A look is nothing new to learn or
 * store: it sets Energy, the shot plan and the Style switches in one step (one undo), and the rows under it show
 * exactly what it set. Changing any of those by hand leaves no look lit ("Your own look").
 * Per-section and per-song settings are left alone.
 */
import type { EditSettings, EditSettingsPatch, ShotPlan } from "../../api/types";
import type { EditActions } from "../../lib/useEditActions";
import { planOf, type Energy } from "../../lib/editPanel";
import { Section } from "../../ui/Section";
import { TileGrid } from "../../ui/Tile";
import { STYLE_SWITCHES } from "./Style";
import "../../styles/cutfeatures.css";

export interface Look {
  id: "smooth" | "club" | "hype" | "dj";
  name: string;
  /** one short line */
  line: string;
  energy: Energy;
  plan: ShotPlan;
  strobe: boolean;
  /** the picture on its tile: shot lengths in beats, drawn in the camera colours */
  pattern: number[];
}

export const LOOKS: Look[] = [
  { id: "smooth", name: "Smooth", line: "Long shots, gentle", energy: 0.5, plan: "club", strobe: false, pattern: [16, 16, 8, 16, 8] },
  { id: "club", name: "Club", line: "Faster on drops", energy: 1, plan: "club", strobe: false, pattern: [8, 8, 4, 4, 8, 4, 4, 8, 8, 8] },
  { id: "hype", name: "Hype", line: "Fast, flips into drops", energy: 2, plan: "crowd", strobe: true, pattern: [4, 4, 2, 2, 4, 2, 2, 1, 1, 1, 1, 4, 4, 2, 2, 4, 2, 2, 4, 4, 2, 2, 4, 4] },
  { id: "dj", name: "DJ focus", line: "Mostly on the DJ", energy: 1, plan: "dj", strobe: false, pattern: [8, 4, 8, 8, 4, 8, 8, 4, 8, 4] },
];

const flag = (s: EditSettings, key: (typeof STYLE_SWITCHES)[number]["key"]) => s[key] ?? STYLE_SWITCHES.find((w) => w.key === key)!.fallback;

/** What a look sets. The other Style switches go to their defaults, so a look always means the same cut. */
export function lookPatch(l: Look): EditSettingsPatch {
  return { energy: l.energy, plan: l.plan, strobe: l.strobe, hero_drops: true, pace_from_energy: true, role_rules: true };
}

/** The look these settings are, or null when they were changed by hand. */
export function lookOf(s: EditSettings): Look | null {
  return (
    LOOKS.find((l) => l.energy === s.energy && l.plan === planOf(s) && l.strobe === flag(s, "strobe") && flag(s, "hero_drops") && flag(s, "pace_from_energy") && flag(s, "role_rules")) ?? null
  );
}

/** A tile's picture: which camera each shot of the pattern is on (the DJ look stays on one colour more). */
const camOf = (l: Look, i: number) => (l.id === "dj" ? (i % 3 === 1 ? 2 : 3) : (i % 3) + 1);

export function Looks({ settings: s, actions: a, disabled, describedBy }: { settings: EditSettings; actions: EditActions; disabled: boolean; describedBy?: string }) {
  const cur = lookOf(s);
  const pick = (id: Look["id"]) => {
    const l = LOOKS.find((x) => x.id === id);
    if (disabled || !l || cur?.id === id) return;
    a.setCutFeature(lookPatch(l), `Look: ${l.name}.`, `Change look to ${l.name}`);
  };
  return (
    <Section title="Look" tour="looks" action={cur ? undefined : <span className="t-caption">Your own</span>}>
      <TileGrid
        label="Look"
        className="looks"
        options={LOOKS.map((l) => ({
          value: l.id,
          name: l.name,
          caption: l.line,
          picture: (
            <span className="look-strip" aria-hidden="true">
              {l.pattern.map((beats, k) => (
                <span key={k} style={{ flexGrow: beats, background: `var(--cam-${camOf(l, k)})` }} />
              ))}
            </span>
          ),
        }))}
        value={cur?.id ?? null}
        onChange={pick}
        disabled={disabled}
        describedBy={disabled ? describedBy : undefined}
      />
    </Section>
  );
}
