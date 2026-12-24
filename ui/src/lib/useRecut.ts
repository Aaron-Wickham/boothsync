import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";

export interface Recut {
  /** the clips still to be re-cut, the one under way first */
  busy: string[];
  failed: string[];
  /** Re-cut these, one after the other; answers how many worked */
  run: (ids: string[]) => Promise<number>;
}

/**
 * Re-cut clips from the Clips page, without opening them: each gets new cuts for its own span (the engine keeps
 * its length, framing and motion). One failing doesn't stop the rest.
 */
export function useRecut(projectId: string, refetch: () => Promise<unknown>): Recut {
  const [busy, setBusy] = useState<string[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const queue = useRef<string[]>([]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const run = useCallback(
    async (ids: string[]) => {
      const mine = ids.filter((id) => !queue.current.includes(id));
      queue.current = [...queue.current, ...mine];
      setBusy(queue.current);
      setFailed((f) => f.filter((id) => !mine.includes(id)));
      let ok = 0;
      for (const id of mine) {
        // leaving the page stops after the clip under way: nothing would show the rest
        if (!alive.current) break;
        const worked = await api
          .clipEdit(projectId, id)
          .generateEdit({})
          .then(
            () => true,
            () => false,
          );
        if (worked) ok++;
        else setFailed((f) => [...f, id]);
        await refetch(); // before "Re-cutting…" goes, so the card never flashes back to "Needs a re-cut"
        queue.current = queue.current.filter((x) => x !== id);
        setBusy(queue.current);
      }
      queue.current = queue.current.filter((x) => !mine.includes(x));
      return ok;
    },
    [projectId, refetch],
  );
  return { busy, failed, run };
}
