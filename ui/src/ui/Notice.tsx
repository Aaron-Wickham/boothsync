import { isValidElement, type ReactElement, type ReactNode } from "react";

interface NoticeProps {
  tone: "info" | "warning" | "error";
  children: ReactNode;
  /** Its one way forward: a label and what it does, or a button of your own. */
  action?: { label: string; onClick: () => void; disabled?: boolean } | ReactElement;
  /** Names its words (a disabled control's aria-describedby). */
  id?: string;
  /** Read out when it appears: "alert" for a failure, "status" for news. */
  role?: "alert" | "status";
  /** The full width of the window, under the app bar. */
  bar?: boolean;
}

/** `.notice` (error adds `.error`). A warning or an error starts with its status dot. */
export function Notice({ tone, children, action, id, role, bar }: NoticeProps) {
  return (
    <div className={["notice", tone !== "info" && tone, bar && "notice-bar"].filter(Boolean).join(" ")} role={role}>
      <div id={id} className="grow">
        {children}
      </div>
      {isValidElement(action) ? action : action && (
        <button type="button" className="btn" disabled={action.disabled} onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}
