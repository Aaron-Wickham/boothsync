/** Over the picture of a 360 cut: dragged to aim it. In an open clip it also cuts the picture down to the clip's shape. */
import { useLayoutEffect, useRef } from "react";
import type { CutAim, CutAiming } from "../lib/useCutAim";
import { PHONE_BOTTOM, PHONE_TOP } from "../lib/verticalWindow";
import { PICK_TIP } from "./clips/VerticalWindow";
import { useAimHand } from "./useAimHand";

const WIDE = 16 / 9;
const pct = (f: number) => `${f * 100}%`;

/** What a drag on the picture does. */
export const aimHint = (a: CutAim): string =>
  a.picking
    ? PICK_TIP
    : a.all
    ? "Drag to aim this angle"
    : a.aim.mode === "move"
      ? `Drag to aim the ${a.end} of the move`
      : a.own
        ? "Drag to aim this cut"
        : "Drag to give this cut its own aim";

export function AimOver({ aiming, a, aspect, clip = false, phone = false, playing = false, blocked }: { aiming: CutAiming; a: CutAim; aspect: number; clip?: boolean; phone?: boolean; playing?: boolean; blocked: string | null }) {
  const width = Math.min(1, aspect / WIDE);
  const box = useRef<HTMLDivElement>(null);
  const hand = useAimHand({ off: !!blocked, aspect, grab: () => aiming.grab(a, true), show: aiming.show, commit: aiming.commit, cancel: aiming.cancel, step: (to) => aiming.step(a, to), pick: a.picking ? (at) => (at ? aiming.pickAt(a, at) : aiming.setPicking(a, false)) : null });
  useLayoutEffect(() => {
    const picture = box.current?.closest<HTMLElement>(".video-grid");
    if (!picture || !clip) return;
    picture.style.setProperty("--crop-w", String(width));
    picture.style.setProperty("--crop-l", String((1 - width) / 2));
    picture.dataset.crop = "on";
  }, [clip, width]);
  const hint = aimHint(a);
  return (
    <div ref={box} className="aim-over" data-testid="aim-over">
      { }
      <div
        className={`aim-hand${hand.grabbing ? " grabbing" : ""}${blocked ? " off" : ""}${a.picking ? " picking" : ""}`}
        style={{ left: pct((1 - width) / 2), width: pct(width) }}
        role="group"
         
        tabIndex={blocked ? -1 : 0}
        aria-label={blocked ?? `${hint}${a.all ? `, ${a.camera.label}` : ""}. ${a.picking ? "Enter picks who is in the middle, Escape stops." : "The arrow keys aim it, plus and minus zoom."}`}
        {...hand.picture}
      >
        {phone && Math.abs(aspect - 9 / 16) < 0.01 && (
          <>
            <span className="vw-phone top" style={{ height: pct(PHONE_TOP) }} />
            <span className="vw-phone bottom" style={{ height: pct(PHONE_BOTTOM) }} />
          </>
        )}
        {!blocked && !playing && !hand.grabbing && <span className="angles-tag hint-tag aim-hint">{hint}</span>}
      </div>
    </div>
  );
}
