import type { HelpTour } from "../lib/help";
import { Icon } from "../ui/Icon";
import { MenuButton, type MenuItem } from "../ui/Menu";

/**
 * The app bar's Help. On a screen with a tour it is a menu ("Show the Import tour", "Keyboard
 * shortcuts"); with the shortcut sheet as its only item it opens the sheet directly, never a menu of one. It is
 * the same button either way, so it keeps its place and its focus as screens change.
 */
export default function HelpMenu({ tour, onShortcuts }: { tour: HelpTour | null; onShortcuts: () => void }) {
  const shortcuts: MenuItem = { label: "Keyboard shortcuts", detail: "?", onSelect: onShortcuts };
  // tour.start stays current: useHelpTour registers a wrapper that calls the screen's latest start through a ref
  const items: MenuItem[] = tour ? [{ label: tour.label, onSelect: tour.start }, shortcuts] : [shortcuts];
  return (
    <MenuButton
      label="Help"
      items={items}
      direct={tour ? undefined : onShortcuts}
      triggerClass="btn ghost icon-btn help-btn"
      triggerLabel="Help"
      triggerTitle={tour ? "Help (?)" : "Keyboard shortcuts (?)"}
      trigger={<Icon name="help" />}
    />
  );
}
