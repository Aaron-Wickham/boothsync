import { Link } from "react-router-dom";
import { Badge, type BadgeTone } from "./Badge";
import { Icon, type IconName } from "./Icon";

const STEP_ICONS: Record<string, IconName> = { import: "import", sync: "sync", drops: "drops", cuts: "cuts", motion: "motion", export: "export", clips: "clips" };

export interface TrailStep {
  id: string;
  label: string;
  state: "done" | "current" | "next";
  href: string;
  /** A count or status after the label (e.g. recordings needing attention). */
  badge?: { text: string; tone: BadgeTone };
  /** The link's accessible name when the label alone would not say enough (e.g. "Sync, 2 need attention"). */
  name?: string;
}

export function StepTrail({ steps }: { steps: TrailStep[] }) {
  return (
    <nav className="step-trail" aria-label="Project steps">
      {steps.map((s) => (
        <Link
          key={s.id}
          to={s.href}
          data-step={s.id}
          className={`trail-step ${s.state}`}
          aria-current={s.state === "current" ? "page" : undefined}
          aria-label={s.name ?? (s.state === "done" ? `${s.label}, done` : s.label)}
        >
          {s.state === "done" ? (
            <Icon name="check" className="trail-check" />
          ) : STEP_ICONS[s.id] ? (
            <Icon name={STEP_ICONS[s.id]} className="trail-icon" />
          ) : null}
          {s.label}
          {s.badge && <Badge tone={s.badge.tone}>{s.badge.text}</Badge>}
        </Link>
      ))}
    </nav>
  );
}
