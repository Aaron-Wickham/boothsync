import { useCallback, useEffect, useRef } from "react";
import { withAbort } from "../api/client";

/**
 * Reads that end with the screen (audit U6). `read(() => api.getX(id))` runs the call so that its GETs
 * are cancelled when `key` changes (another project, another clip) or the component unmounts; they
 * then reject with ApiError `aborted`, which callers already ignore (their sequence number moved on).
 * Changes are never cancelled: only GETs listen to the scope.
 */
export function useAbortScope(key: unknown): <T>(call: () => T) => T {
  const ctl = useRef<AbortController | null>(null);
  useEffect(() => {
    const mine = (ctl.current = new AbortController());
    return () => {
      mine.abort();
      if (ctl.current === mine) ctl.current = null;
    };
  }, [key]);
  return useCallback(<T,>(call: () => T): T => {
    // before the first effect (or between scopes) there is nothing to cancel with: run it plain
    const c = ctl.current;
    return c ? withAbort(c.signal, call) : call();
  }, []);
}
