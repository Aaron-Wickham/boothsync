import { createContext, useContext, useEffect, useRef } from "react";

/** A screen's tour, offered in the Help menu. */
export interface HelpTour {
  label: string;
  start: () => void;
}

export interface HelpContextValue {
  setTour(t: HelpTour | null): void;
}

/** Provided by AppFrame: lets the screen inside it put its tour in the Help menu. */
export const HelpContext = createContext<HelpContextValue>({ setTour: () => {} });

/** Offers `start` in the Help menu as `label` while the calling screen is mounted. */
export function useHelpTour(label: string, start: () => void) {
  const { setTour } = useContext(HelpContext);
  const run = useRef(start);
  run.current = start;
  useEffect(() => {
    setTour({ label, start: () => run.current() });
    return () => setTour(null);
  }, [label, setTour]);
}
