import { useLayoutEffect } from "react";
import { setZero } from "./setClock";

/** The open project's clock, from its first drawing on; back to 0 when it is left. */
export function useSetClock(zeroS: number): void {
  setZero(zeroS);
  useLayoutEffect(() => {
    setZero(zeroS);
    return () => setZero(0);
  }, [zeroS]);
}
