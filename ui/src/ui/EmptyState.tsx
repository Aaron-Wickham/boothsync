import type { ReactNode } from "react";

export function EmptyState({ title, children, action }: { title?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {title && <h3 className="empty-title">{title}</h3>}
      <p className="muted">{children}</p>
      {action}
    </div>
  );
}
