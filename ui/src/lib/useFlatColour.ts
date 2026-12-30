/** The cameras whose strong colored light comes out as one flat patch (engine colour_flat.py), for the "To check" list. */
import { useEffect, useState } from "react";
import { colourApi } from "../api/client";
import type { FlatColour } from "../api/types";
import type { ColourHook } from "./colour";

const NONE: FlatColour[] = [];

export function useFlatColour(projectId: string, { view, auto }: Pick<ColourHook, "view" | "auto">): FlatColour[] {
  const [found, setFound] = useState<{ projectId: string; list: FlatColour[] }>({ projectId, list: NONE });
  // asked again once a change is saved; the last answer stays until then
  useEffect(() => {
    if (!view || auto) return;
    let here = true;
    colourApi.flat(projectId).then(
      (f) => here && setFound({ projectId, list: f.length ? f : NONE }),
      () => here && setFound({ projectId, list: NONE }), // only a hint: nothing to say about it
    );
    return () => {
      here = false;
    };
  }, [projectId, view, auto]);
  return found.projectId === projectId ? found.list : NONE;
}
