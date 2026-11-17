import type { ReactNode } from "react";

export function NextStepStrip({ title, children, action, secondary }: { title: string; children: ReactNode; action?: ReactNode; secondary?: ReactNode }) {
  return (
    <div className="next-step" role="region" aria-label="Next step">
      <div className="next-step-text grow">
        <strong>{title}</strong>
        <span className="muted">{children}</span>
      </div>
      {secondary}
      {action}
    </div>
  );
}
