import type { HelpTour } from "../lib/help";
import { MenuButton, type MenuItem } from "../ui/Menu";

/** The app bar's Help menu: the shortcut sheet, and the screen's tour when it has one. */
export default function HelpMenu({ tour, onShortcuts }: { tour: HelpTour | null; onShortcuts: () => void }) {
  const items: MenuItem[] = [{ label: "Keyboard shortcuts", detail: "?", onSelect: onShortcuts }];
  // tour.start stays current: useHelpTour registers a wrapper that calls the screen's latest start through a ref
  if (tour) items.push({ label: tour.label, onSelect: tour.start });
  return (
    <MenuButton
      label="Help"
      items={items}
      triggerClass="btn ghost"
      trigger={
        <>
          Help{" "}
          <span className="caret" aria-hidden="true">
            ▾
          </span>
        </>
      }
    />
  );
}
