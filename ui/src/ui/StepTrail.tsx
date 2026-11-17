import { Link } from "react-router-dom";

export interface TrailStep {
  id: string;
  label: string;
  state: "done" | "current" | "next";
  href: string;
}

export function StepTrail({ steps }: { steps: TrailStep[] }) {
  return (
    <nav className="step-trail" aria-label="Project steps">
      {steps.map((s) => (
        <Link key={s.id} to={s.href} className={`trail-step ${s.state}`} aria-current={s.state === "current" ? "page" : undefined} aria-label={s.state === "done" ? `${s.label}, done` : s.label}>
          {s.state === "done" && (
            <span className="trail-check" aria-hidden="true">
              ✓
            </span>
          )}
          {s.label}
        </Link>
      ))}
    </nav>
  );
}
