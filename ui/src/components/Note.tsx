/** One quiet line in a panel with its mark: something to know (info), or something to look at (warn). */
import type { ReactNode } from "react";
import { Icon } from "../ui/Icon";

export function Note({ level = "info", as: As = "p", id, className, role, title, children }: { level?: "info" | "warn"; as?: "p" | "li"; id?: string; className?: string; role?: "alert"; title?: string; children: ReactNode }) {
  return (
    <As id={id} role={role} title={title} className={["reason", "note", level, className].filter(Boolean).join(" ")}>
      <Icon name={level === "info" ? "info" : "warning"} />
      <span>
        {level === "info" && <span className="sr-only">Note: </span>}
        {children}
      </span>
    </As>
  );
}
