import { useEffect, useState } from "react";

/** ms of loading before a screen says it is taking long */
export const SLOW_MS = 6000;

/** Under the grey placeholders once loading takes long (a busy Mac just after opening the app). */
export function SlowNote() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(t);
  }, []);
  if (!slow) return null;
  return (
    <p className="t-caption slow-note" role="status">
      Still loading. Your Mac is busy.
    </p>
  );
}
