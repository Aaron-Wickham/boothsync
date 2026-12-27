import { useEffect, useState } from "react";

/** ms before a wait is worth a word: quicker ones would only flash it */
export const LOADING_AFTER_MS = 300;
/** ms before a wait is called slow, with Try again */
export const SLOW_AFTER_MS = 20_000;

/** How long something has been loading: null (not loading, or only just), "loading", or "slow". `key`: another thing to load starts the wait again. */
export function useSlowLoad(loading: boolean, key: unknown): null | "loading" | "slow" {
  const [state, setState] = useState<null | "loading" | "slow">(null);
  useEffect(() => {
    setState(null);
    if (!loading) return;
    const a = window.setTimeout(() => setState("loading"), LOADING_AFTER_MS);
    const b = window.setTimeout(() => setState("slow"), SLOW_AFTER_MS);
    return () => {
      window.clearTimeout(a);
      window.clearTimeout(b);
    };
  }, [loading, key]);
  return loading ? state : null;
}
