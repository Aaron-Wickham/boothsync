import type { ReactNode } from "react";

export function NextStepStrip({ title, children, action, secondary }: { title: string; children: ReactNode; action?: ReactNode; secondary?: ReactNode }) {
  return (
    <div className="next-step" role="region" aria-label="Next step">
      <div className="next-step-text grow">
        <strong>{title}</strong>
        {/* the explanation is for screen readers and the tours: on screen the line says one thing */}
        {children ? <span className="sr-only">{children}</span> : null}
      </div>
      {secondary}
      {action}
    </div>
  );
}
