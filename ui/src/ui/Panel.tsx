import { createContext, useContext, useEffect, useId, useState, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { Icon, type IconName } from "./Icon";
import { IconButton } from "./Button";

interface PanelProps {
  title: string;
  /** The section's name when the title alone would not say enough. */
  label?: string;
  icon?: IconName;
  /** How many things the panel holds, after its title. */
  count?: ReactNode;
  /** At the header's right: icon buttons, a More menu. */
  actions?: ReactNode;
  /** A panel that is only here while something is picked: a Close button, last in the header. */
  onClose?: () => void;
  /** The panel's buttons, under a rule and always in view: the primary one full width, the others in equal columns under it. */
  foot?: ReactNode;
  children: ReactNode;
  className?: string;
  /** The title takes focus when a screen moves you here. */
  titleRef?: Ref<HTMLHeadingElement>;
}

/** What the step says about itself (where things stand, a quiet link): the first line of its panel's body. */
export const PanelNote = createContext<ReactNode>(null);

interface StepNoteProps {
  /** One fact about where things stand. */
  status: ReactNode;
  /** The rest of it, read out but not shown. */
  detail?: ReactNode;
  /** Quiet links under it. */
  links?: ReactNode;
}

export function StepNote({ status, detail, links }: StepNoteProps) {
  return (
    <div className="step-note" role="region" aria-label="Status">
      <p className="t-label">
        {status}
        {detail && <span className="sr-only"> {detail}</span>}
      </p>
      {links && <div className="step-note-links">{links}</div>}
    </div>
  );
}

/** How many side panels are on screen: the app frame's "Skip to the panel" is there while one is. */
let panels = 0;
const watchers = new Set<() => void>();
const addPanels = (by: number) => {
  panels += by;
  for (const w of watchers) w();
};
export const usePanelShown = () =>
  useSyncExternalStore(
    (w) => {
      watchers.add(w);
      return () => void watchers.delete(w);
    },
    () => panels > 0,
  );

/** A side panel: a 48px header (the layout drags by it), a body that scrolls, and a foot for its buttons. */
export function Panel({ title, label, icon, count, actions, onClose, foot, children, className, titleRef }: PanelProps) {
  const note = useContext(PanelNote);
  useEffect(() => {
    addPanels(1);
    return () => addPanels(-1);
  }, []);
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
        {onClose && (
          <IconButton label="Close" onClick={onClose}>
            <Icon name="close" />
          </IconButton>
        )}
      </div>
      <div className="panel-body">
        {note}
        {children}
      </div>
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
