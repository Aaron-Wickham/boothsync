import type { ReactNode } from "react";

/** The few pictures an empty state can show (inline, so they follow the text colour). */
const ICONS = {
  footage: (
    <>
      <rect x="3" y="6" width="13" height="12" rx="2" />
      <path d="M16 10l5-3v10l-5-3z" />
    </>
  ),
  project: (
    <>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </>
  ),
  clips: (
    <>
      <rect x="6" y="3" width="12" height="18" rx="2" />
      <path d="M10 9l4 3-4 3z" />
    </>
  ),
};

/**
 * An empty place: a small picture, a 2–3 word heading and one way forward. Anything longer is the
 * heading's tooltip (`hint`), or `children` when a screen really needs a line.
 */
export function EmptyState({ title, children, action, icon, hint }: { title?: string; children?: ReactNode; action?: ReactNode; icon?: keyof typeof ICONS; hint?: string }) {
  return (
    <div className={`empty${icon ? " with-icon" : ""}`}>
      {icon && (
        <svg className="empty-icon" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {ICONS[icon]}
        </svg>
      )}
      {title && (
        <h3 className="empty-title" title={hint}>
          {title}
        </h3>
      )}
      {children && <p className="muted">{children}</p>}
      {action}
    </div>
  );
}
