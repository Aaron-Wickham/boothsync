import { useId, useState, type ReactNode, type Ref } from "react";
import { Icon, type IconName } from "./Icon";

interface PanelProps {
  title: string;
  /** The section's name when the title alone would not say enough. */
  label?: string;
  icon?: IconName;
  /** How many things the panel holds, after its title. */
  count?: ReactNode;
  /** At the header's right: icon buttons, a More menu. */
  actions?: ReactNode;
  /** The panel's buttons, under a rule and always in view: the primary one full width, the others in equal columns under it. */
  foot?: ReactNode;
  children: ReactNode;
  className?: string;
  /** The title takes focus when a screen moves you here. */
  titleRef?: Ref<HTMLHeadingElement>;
}

/** A side panel: a 48px header (the layout drags by it), a body that scrolls, and a foot for its buttons. */
export function Panel({ title, label, icon, count, actions, foot, children, className, titleRef }: PanelProps) {
  return (
    <section className={className ? `panel side-panel ${className}` : "panel side-panel"} aria-label={label ?? title}>
      <div className="panel-head">
        {icon && <Icon name={icon} className="panel-icon" />}
        <h2 ref={titleRef} className="t-title side-title" tabIndex={-1}>
          {title}
        </h2>
        {count != null && <span className="panel-count t-data">{count}</span>}
        <span className="grow" />
        {actions}
      </div>
      <div className="panel-body">{children}</div>
      {foot && <div className="panel-foot">{foot}</div>}
    </section>
  );
}

interface DisclosureProps {
  title: string;
  summary?: string;
  defaultOpen?: boolean;
  /** Controlled: pass both to open it from outside (a shortcut that reveals a field). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export function Disclosure({ title, summary, defaultOpen = false, open: openProp, onOpenChange, children }: DisclosureProps) {
  const [own, setOwn] = useState(defaultOpen);
  const open = openProp ?? own;
  const id = useId();
  const toggle = () => {
    if (openProp === undefined) setOwn(!open);
    onOpenChange?.(!open);
  };
  return (
    <div className="disclosure">
      <button type="button" className="disclosure-btn" aria-expanded={open} aria-controls={id} onClick={toggle}>
        <span className="disclosure-title">{title}</span>
        {summary && <span className="disclosure-summary muted">{summary}</span>}
        <span className="disclosure-glyph">
          <Icon name="chevronRight" />
        </span>
      </button>
      <div id={id} hidden={!open}>
        {children}
      </div>
    </div>
  );
}
