import type { HelpTour } from "../lib/help";
import { MenuButton, type MenuItem } from "../ui/Menu";

/** The app bar's Help: a round ? that opens the screen's tour (when it has one) and the shortcut sheet. */
export default function HelpMenu({ tour, onShortcuts }: { tour: HelpTour | null; onShortcuts: () => void }) {
  const items: MenuItem[] = [];
  // tour.start stays current: useHelpTour registers a wrapper that calls the screen's latest start through a ref
  if (tour) items.push({ label: tour.label, onSelect: tour.start });
  items.push({ label: "Keyboard shortcuts", detail: "?", onSelect: onShortcuts });
  return <MenuButton label="Help" items={items} triggerClass="btn ghost help-btn" triggerLabel="Help" triggerTitle="Help (?)" trigger={<span aria-hidden="true">?</span>} />;
}
