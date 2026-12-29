import { useEdgeDrag } from "../../lib/edgeDrag";
import { useWindowDrag } from "../useWindowDrag";
import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { AnalysisData, GridBeat } from "../../api/types";
import { beatPeriod } from "../../lib/songMap";
import { xToTime, type View } from "../../lib/timeline";
import { DRAG_THRESHOLD_PX, EDGE_PAN_PX } from "../../lib/songMapEdit";
import type { DragSpec, DragState, StripEditor } from "./rows";

/**
 * Press-and-drag of a drop, a song start, a section edge or a music edge: 4 px before it starts,
 * snapped to downbeats (sections and music: any beat while ⌥ is held), the view pans near the
 * track's edges (faster further out), `Esc` cancels, release sends one edit.
 */
export function useDrag(view: View, widthPx: number, editor: StripEditor | undefined, data: AnalysisData | null) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const report = useEdgeDrag();
  const live = useRef({ view, widthPx, editor, data, report });
  live.current = { view, widthPx, editor, data, report };
  const start = useWindowDrag();

  const startDrag = useCallback((e: ReactPointerEvent<HTMLElement>, row: HTMLElement, spec: DragSpec) => {
    const left = row.getBoundingClientRect().left;
    const x0 = e.clientX;
    let lastX = e.clientX;
    let alt = e.altKey;
    let active = false;
    let target: GridBeat | null = null;
    const compute = () => {
      const p = live.current;
      const x = Math.min(p.widthPx, Math.max(0, lastX - left));
      const b = spec.target(xToTime(x, p.view, p.widthPx), alt);
      if (b && b.t !== target?.t) {
        target = b;
        setDrag({ kind: spec.kind, originT: spec.originT, to: b });
        p.editor?.onPreview(spec.preview(b.t));
        p.report(b.t);
      }
    };
    // ⌥ pressed or let go mid-drag: snap again (any beat / bar lines)
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Alt") return;
      alt = ev.type === "keydown";
      if (active) compute();
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    start({
      pointerId: e.pointerId,
      move: (ev) => {
        if (ev.clientX !== lastX) alt = ev.altKey; // asked again by a pan, the pointer still: ⌥ is as the keys left it
        lastX = ev.clientX;
        if (!active && Math.abs(ev.clientX - x0) > DRAG_THRESHOLD_PX) {
          active = true;
          live.current.editor?.onDragActive(true);
        }
        if (active) compute();
      },
      pan: (_, dt) => {
        const p = live.current;
        const x = lastX - left;
        const depth = x < EDGE_PAN_PX ? x - EDGE_PAN_PX : x > p.widthPx - EDGE_PAN_PX ? x - (p.widthPx - EDGE_PAN_PX) : 0;
        if (!active || !depth || !p.data) return false;
        // a bar every 1/60 s, faster further out
        p.editor?.onPan(Math.sign(depth) * 4 * beatPeriod(p.data.grid) * dt * 60 * (1 + Math.abs(depth) / EDGE_PAN_PX));
        return true;
      },
      end: (cancelled) => {
        window.removeEventListener("keydown", key, true);
        window.removeEventListener("keyup", key, true);
        if (!active) return;
        const ed = live.current.editor;
        ed?.onPreview(null);
        ed?.onDragActive(false);
        live.current.report(null, cancelled);
        setDrag(null);
        if (!cancelled && target && Math.abs(target.t - spec.originT) > 1e-6) ed?.onEdit(spec.commit(target));
      },
    });
  }, [start]);

  return { drag, startDrag };
}
