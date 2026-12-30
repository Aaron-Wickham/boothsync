import { useMemo } from "react";
import type { ColourSettings } from "../api/types";
import { savedOf, targetKey, type Target } from "./colourLevel";
import { shortHash } from "./hash";

/** The looks' and presets' pictures change with everything but the look itself. Null until the color is read. */
export function useLookVersion(view: ColourSettings | null, target: Target): string | null {
  const key = targetKey(target);
  return useMemo(
    () => view && shortHash([view.cameras.map((c) => [c.profile, c.own_file, c.stale]), view.match, view.grade?.all, target.kind === "set" ? null : [view.grade?.cameras, savedOf(view, target).grade, target.kind === "cut" && view.grade?.sections?.map((s) => [s.start, s.grade])], view.files]),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by its key: the same cut is a new object each time
    [view, key],
  );
}
