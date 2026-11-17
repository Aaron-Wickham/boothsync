import type { ReactNode } from "react";

/** `.notice` (error adds `.error`). Warning and info share the quiet border. */
export function Notice({ tone, children, action }: { tone: "info" | "warning" | "error"; children: ReactNode; action?: { label: string; onClick: () => void } }) {
  return (
    <div className={`notice${tone === "error" ? " error" : tone === "warning" ? " warning" : ""}`}>
      <p className="grow">{children}</p>
      {action && (
        <button type="button" className="btn" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}
