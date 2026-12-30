/** A line per camera whose strong colored light comes out as one flat patch, with the way to see it. Quiet when all is fine. */
import { useEffect, useState } from "react";
import { colourApi } from "../../api/client";
import type { FlatColour } from "../../api/types";
import type { ColourHook } from "../../lib/colour";
import { clock } from "../../lib/exportPanel";
import { Notice } from "../../ui/Notice";
import type { StageCamera } from "./Stage";

export function FlatLight({ projectId, colour, cameras, seekTo }: { projectId: string; colour: ColourHook; cameras: StageCamera[]; seekTo: (t: number) => void }) {
  const [found, setFound] = useState<FlatColour[]>([]);
  const { view, auto } = colour;
  // asked again once a change is saved; the last answer stays until then
  useEffect(() => {
    if (!view || auto) return;
    let here = true;
    colourApi.flat(projectId).then(
      // nothing before and nothing now is no change: the same list back, so nothing is drawn again
      (f) => here && setFound((was) => (was.length === 0 && f.length === 0 ? was : f)),
      () => here && setFound((was) => (was.length === 0 ? was : [])), // only a hint: nothing to say about it
    );
    return () => {
      here = false;
    };
  }, [projectId, view, auto]);
  const lines = found.flatMap((f) => {
    const cam = cameras.find((c) => c.camera.id === f.camera_id);
    return cam
      ? [
          <Notice key={f.camera_id} tone="warning" action={{ label: "Show", onClick: () => seekTo(f.t) }}>
            {`${cam.camera.label} loses detail in strong ${f.color} light around ${clock(f.t)}.`}
          </Notice>,
        ]
      : [];
  });
  return lines.length > 0 ? <div className="flat-light">{lines}</div> : null;
}
