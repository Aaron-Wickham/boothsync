import type { ReactNode } from "react";

interface PageHeaderProps {
  /** One fact about where things stand. */
  status: ReactNode;
  /** The rest of it, read out but not shown. */
  detail?: ReactNode;
  /** Quiet links after the status. */
  links?: ReactNode;
  /** The other way forward, a secondary or ghost button. */
  secondary?: ReactNode;
  /** The screen's one primary button. */
  action?: ReactNode;
  /** The region's name. */
  label?: string;
  className?: string;
}

/** The one line at the top of a screen: no box, what is true now at the left, what fixes it at the right. The way forward is the app bar's (NextStep). */
export function PageHeader({ status, detail, links, secondary, action, label = "Next step", className }: PageHeaderProps) {
  return (
    <div className={className ? `page-header ${className}` : "page-header"} role="region" aria-label={label}>
      <div className="page-header-status">
        {status}
        {detail && <span className="sr-only"> {detail}</span>}
      </div>
      {links && <div className="page-header-links">{links}</div>}
      {secondary}
      {action}
    </div>
  );
}
