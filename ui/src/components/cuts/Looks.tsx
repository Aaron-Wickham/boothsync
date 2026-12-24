/**
 * Looks: four ready-made ways to cut the set, at the top of the Cuts panel. A look is nothing new to learn or
 * store: it sets Energy, the shot plan and the Style switches in one step (one undo), and the rows under it show
 * exactly what it set. Changing any of those by hand leaves no look lit ("Your own look").
 * Per-section and per-song settings are left alone.
 */
import { useId, type KeyboardEvent } from "react";
import type { EditSettings, EditSettingsPatch, ShotPlan } from "../../api/types";
import type { EditActions } from "../../lib/useEditActions";
import { planOf, type Energy } from "../../lib/editPanel";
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
  { id: "club", name: "Club", line: "Steady, faster on drops", energy: 1, plan: "club", strobe: false, pattern: [8, 8, 4, 4, 8, 4, 4, 8, 8, 8] },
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
  const uid = useId();
  const cur = lookOf(s);
  const pick = (l: Look) => {
    if (disabled || cur?.id === l.id) return;
    a.setCutFeature(lookPatch(l), `Look: ${l.name}.`, `Change look to ${l.name}`);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    e.stopPropagation(); // the timeline's arrow keys stay out of it
    const at = cur ? LOOKS.indexOf(cur) : -1;
    const next = LOOKS[(at + d + LOOKS.length) % LOOKS.length];
    pick(next);
    e.currentTarget.querySelector<HTMLElement>(`[data-look="${next.id}"]`)?.focus();
  };
  return (
    <section className="stack-tight looks" aria-labelledby={`${uid}-title`} data-tour="looks">
      <h3 className="side-sub" id={`${uid}-title`}>
        Look
        {!cur && <span className="looks-own">Your own</span>}
      </h3>
      <div className="looks-grid" role="radiogroup" aria-labelledby={`${uid}-title`} aria-describedby={disabled ? describedBy : undefined} onKeyDown={onKeyDown}>
        {LOOKS.map((l, i) => {
          const on = cur?.id === l.id;
          return (
            <button
              key={l.id}
              type="button"
              role="radio"
              data-look={l.id}
              aria-checked={on}
              aria-label={`${l.name}: ${l.line}`}
              tabIndex={on || (!cur && i === 0) ? 0 : -1}
              className={on ? "look-tile on" : "look-tile"}
              disabled={disabled}
              onClick={() => pick(l)}
            >
              <span className="look-name">{l.name}</span>
              <span className="look-strip" aria-hidden="true">
                {l.pattern.map((beats, k) => (
                  <span key={k} style={{ flexGrow: beats, background: `var(--cam-${camOf(l, k)})` }} />
                ))}
              </span>
              <span className="look-line">{l.line}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
