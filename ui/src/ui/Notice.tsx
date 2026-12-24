import type { ReactNode } from "react";

/** `.notice` (error adds `.error`). A warning or an error starts with its status dot. `id` names its words (a disabled control's aria-describedby). */
export function Notice({ tone, children, action, id }: { tone: "info" | "warning" | "error"; children: ReactNode; action?: { label: string; onClick: () => void }; id?: string }) {
  return (
    <div className={`notice${tone === "error" ? " error" : tone === "warning" ? " warning" : ""}`}>
      <p id={id} className="grow">
        {children}
      </p>
      {action && (
        <button type="button" className="btn" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}
