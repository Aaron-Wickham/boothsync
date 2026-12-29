import { useRowStop } from "../../lib/useRowStop";
import { useWindowDrag } from "../useWindowDrag";
import { useMemo, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { AnalysisData, EffectiveDrop } from "../../api/types";
import { barNumbers, barsIn, chipLayout, dropAccessibleName, fitLabel, fmtTime, HIT_PX, hiddenPossible, possibleHeadHidden, hitTest, kindWord, needsCheck, partLabel, partSong, songName, type Resolved } from "../../lib/songMap";
import { timeToX, xToTime } from "../../lib/timeline";
import { downbeatTicks, dropDragTarget, edits, partEdgeTarget, partWord } from "../../lib/songMapEdit";
import { itemMenu } from "../SongMapActions";
import { gripKeys, hasMark, inView, ownSuffix, span, stepLine, type DragSpec, type RowEdit, type StripProps } from "./rows";

/** The possible-drop head is this tall (`--hit-min`): a press there promotes, below it selects. */
const HEAD_PX = 24;

const selectedDrop = (sel: Resolved | null, d: EffectiveDrop) => (sel?.kind === "drop" || sel?.kind === "possible") && sel.drop === d;

/** Parts row: parts, grid spans, possible drops and drops in time order (stacked by z-index), bar numbers. */
export function PartsRow({ data, view, widthPx, selection, rawSelection, onSelect, edit, hidePossible, hideWarnings, marks }: { data: AnalysisData; edit: RowEdit } & Pick<StripProps, "view" | "widthPx" | "selection" | "rawSelection" | "onSelect" | "hidePossible" | "hideWarnings" | "marks">) {
  const startPress = useWindowDrag();
  const stop = useRowStop();
  const markers = useMemo(
    () => data.drops.filter((d) => d.visible || !hidePossible).map((d) => ({ kind: d.visible ? ("drop" as const) : ("possible" as const), t: d.t, drop: d })),
    [data.drops, hidePossible],
  );
  const songOf = (p: AnalysisData["parts"][number]) => {
    const s = partSong(data, p);
    return s ? songName(s.song, s.index) : "";
  };

  // the edges between adjacent sections that take a grip: in view, and not under a drop's mark (a
  // drop starts its drop section: drag the drop)
  const edges = useMemo(() => data.parts.flatMap((p, i) => (i > 0 && Math.abs(data.parts[i - 1].end - p.start) < 1e-6 ? [{ index: i, t: p.start }] : [])), [data.parts]);
  const gripEdges = edit.editable
    ? edges.filter((g) => inView(g.t, g.t, view) && !markers.some((m) => Math.abs(timeToX(m.t, view, widthPx) - timeToX(g.t, view, widthPx)) <= HIT_PX))
    : [];
  const edgeSpec = (index: number): DragSpec => {
    const from = data.parts[index].start;
    return {
      kind: "edge",
      originT: from,
      target: (t, anyBeat) => partEdgeTarget(data, index, t, anyBeat),
      commit: (to) => edits.movePartEdge(data, index, to),
      preview: (to) => ({ kind: "edge", from, to }),
    };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return; // a right-click opens the menu for what's under it: it never selects or drags
    if (e.button !== 0 || widthPx <= 0) return;
    const row = e.currentTarget;
    const box = row.getBoundingClientRect();
    const x = e.clientX - box.left;
    const m = hitTest(markers, x, view, widthPx);
    if (m) {
      e.preventDefault();
      e.stopPropagation(); // pointer down on a drop never starts a scrub
      const d = m.drop;
      // the possible drop's head promotes it in one click; the dashed line below it (or a possible
      // drop whose head is hidden because another marker is close) selects
      if (m.kind === "possible" && edit.editable && edit.editor && e.clientY - box.top < HEAD_PX && !possibleHeadHidden(d, data.drops, view, widthPx)) {
        // promote on release inside the head: a press that drags off cancels
        const ed = edit.editor;
        const inHead = (ev: PointerEvent) => {
          const r = row.getBoundingClientRect();
          return Math.abs(ev.clientX - r.left - timeToX(d.t, view, widthPx)) <= HEAD_PX / 2 && ev.clientY - r.top >= 0 && ev.clientY - r.top < HEAD_PX;
        };
        startPress({ pointerId: e.pointerId, up: (ev) => inHead(ev) && ed.onEdit(edits.promote(data, d)) });
        return;
      }
      onSelect({ kind: m.kind, t: m.t }, m.t);
      if (m.kind === "drop" && edit.editable)
        edit.startDrag(e, row, {
          kind: "drop",
          originT: d.t,
          target: (t) => dropDragTarget(data, d, t),
          commit: (to) => edits.moveDrop(data, d, to),
          preview: (to) => ({ kind: "move", from: d.t, to }),
        });
      return;
    }
    // a section edge: drag it (a press without a drag selects the section under the pointer)
    const g = gripEdges.reduce<{ index: number; t: number; d: number } | null>((best, q) => {
      const d = Math.abs(timeToX(q.t, view, widthPx) - x);
      return d <= HIT_PX && (!best || d < best.d) ? { ...q, d } : best;
    }, null);
    if (g) {
      e.preventDefault();
      e.stopPropagation(); // a grip drags, never scrubs
      const at = xToTime(x, view, widthPx);
      onSelect({ kind: "part", t: at }, null);
      edit.startDrag(e, row, edgeSpec(g.index));
      return;
    }
    const chip = (e.target as Element).closest<HTMLElement>("[data-span]");
    const t = xToTime(x, view, widthPx);
    if (chip) {
      onSelect({ kind: chip.dataset.span as "unsure" | "contested", t: Number(chip.dataset.t) }, null);
      return;
    }
    if (!data.parts.some((p) => t >= p.start && t < p.end)) return;
    const anchor = rawSelection && (rawSelection.kind === "part" || rawSelection.kind === "range") ? rawSelection.t : null;
    if (e.shiftKey && anchor !== null) onSelect({ kind: "range", t: anchor, t2: t }, null);
    else onSelect({ kind: "part", t }, null);
  };

  const onContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!edit.ctx || widthPx <= 0) return;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const m = hitTest(markers, x, view, widthPx);
    const tx = xToTime(x, view, widthPx);
    // the section whose chip was right-clicked (a short one's chip can be wider than its time), else the one at the pointer
    // (an edge grip may sit over a short chip: look under it too)
    const under = typeof document.elementsFromPoint === "function" ? document.elementsFromPoint(e.clientX, e.clientY) : [];
    const chip =
      (e.target as HTMLElement).closest<HTMLElement>("button.part[data-t]") ??
      (under.find((el) => el instanceof HTMLElement && el.matches("button.part[data-t]")) as HTMLElement | undefined) ??
      null;
    const byChip = chip ? data.parts.find((q) => q.start === Number(chip.dataset.t)) : undefined;
    const p = byChip ?? data.parts.find((q) => tx >= q.start && tx < q.end);
    const t = p ? Math.min(Math.max(tx, p.start), p.end) : tx;
    const item = m ? ({ kind: m.kind, drop: m.drop } as const) : p ? ({ kind: "part", part: p } as const) : null;
    if (!item) return;
    edit.openMenu(e, itemMenu(item, edit.ctx, item.kind === "part" ? t : undefined));
  };

  const inRange = (p: AnalysisData["parts"][number]) =>
    (selection?.kind === "part" && selection.part === p) || (selection?.kind === "range" && selection.parts.includes(p));

  // one list in time order (tab order follows time; stacking comes from z-index), ties by layer
  const items: { t: number; layer: number; node: ReactNode }[] = [];
  for (const [i, p] of data.parts.entries()) {
    if (!inView(p.start, p.end, view)) continue;
    const g = span(p.start, p.end, view, widthPx);
    const label = fitLabel(g.width, [partLabel(p)]);
    const bars = barsIn(data.grid, p.start, p.end);
    const song = songOf(p);
    const current = inRange(p);
    const own = hasMark(marks, "section", p.start);
    items.push({
      t: p.start,
      layer: 0,
      node: (
        <button
          key={`p${i}`}
          type="button"
          className={`part ${p.kind}${g.clipL ? " clip-l" : ""}${g.clipR ? " clip-r" : ""}${current ? " selected" : ""}`}
          style={{ left: `${g.left}px`, width: `${g.width}px` }}
          title={partLabel(p)}
          data-t={p.start}
          aria-label={ownSuffix(`${p.name ? `${p.name}, ` : ""}${kindWord(p.kind)}${song ? `, ${song}` : ""}${bars ? (bars[0] === bars[1] ? `, bar ${bars[0]}` : `, bars ${bars[0]} to ${bars[1]}`) : ""}.`, own)}
          aria-current={current || undefined}
          onClick={(e) => e.detail === 0 && onSelect({ kind: "part", t: p.start }, p.start)}
        >
          {label && <span className="part-label">{label}</span>}
          {own && <span className="custom-dot" aria-hidden="true" />}
        </button>
      ),
    });
  }
  for (const g of gripEdges) {
    const left = data.parts[g.index - 1];
    const right = data.parts[g.index];
    const on = inRange(left) || inRange(right);
    items.push({
      t: g.t,
      layer: -1, // between the two sections in tab order
      node: (
        <button
          key={`e${g.index}`}
          type="button"
          className={`part-edge grip${on ? " grip-on" : ""}`}
          style={{ left: `${timeToX(g.t, view, widthPx)}px` }}
          data-t={g.t}
          title="Drag to move this edge; hold ⌥ to snap to any beat."
          aria-label={`Edge between ${partWord(left)} and ${partWord(right)}, ${fmtTime(g.t)}. Drag to move.`}
          aria-keyshortcuts="ArrowLeft ArrowRight Alt+ArrowLeft Alt+ArrowRight"
          onKeyDown={gripKeys((n, beats) => {
            const line = stepLine(data, g.t, n, beats);
            const to = line && partEdgeTarget(data, g.index, line.t, beats);
            if (to && to.t === line.t) edit.editor?.onEdit(edits.movePartEdge(data, g.index, to));
          })}
        />
      ),
    });
  }
  const chips = hideWarnings ? [] : chipLayout(data.grid, view, widthPx);
  for (const c of chips) {
    const g = span(c.a, c.b, view, widthPx);
    const word = c.kind === "unsure" ? "Beat unsure" : "Bar start unsure";
    const current = selection?.kind === c.kind && selection.span[0] === c.a;
    items.push({
      t: c.a,
      layer: 1,
      node: (
        <div key={`${c.kind}${c.a}`} className={`grid-span ${c.kind}`} style={{ left: `${g.left}px`, width: `${g.width}px` }}>
          <button
            type="button"
            className={`span-chip${c.fits ? "" : " tight"}${current ? " selected" : ""}`}
            style={{ left: `${c.left - g.left}px` }}
            data-span={c.kind}
            data-t={c.a}
            aria-label={`${word}, ${fmtTime(c.a)} to ${fmtTime(c.b)}.`}
            aria-current={current || undefined}
            onClick={(e) => e.detail === 0 && onSelect({ kind: c.kind, t: c.a }, c.a)}
          >
            <span className="chip-text">{word}</span>
          </button>
        </div>
      ),
    });
  }
  for (const [i, d] of data.drops.entries()) {
    const current = selectedDrop(selection, d);
    // Show suggested drops off: the one the Drops › Maybe walk has selected is still drawn
    if (!inView(d.t, d.t, view) || (!d.visible && ((hidePossible && !current) || hiddenPossible(d, data.drops, view, widthPx)))) continue;
    const name = dropAccessibleName(data, d);
    const head = !d.visible && edit.editable && !possibleHeadHidden(d, data.drops, view, widthPx);
    items.push({
      t: d.t,
      layer: d.visible ? 3 : 2,
      node: d.visible ? (
        <button
          key={`d${i}`}
          type="button"
          className={`drop-flag${current ? " selected" : ""}`}
          style={{ left: `${timeToX(d.t, view, widthPx)}px` }}
          title={name}
          data-t={d.t}
          aria-label={name}
          aria-current={current || undefined}
          onClick={(e) => e.detail === 0 && onSelect({ kind: "drop", t: d.t }, d.t)}
        >
          <span className="flag" aria-hidden="true" />
          {needsCheck(d) && (
            <span className="drop-check" aria-hidden="true" />
          )}
        </button>
      ) : (
        <button
          key={`q${i}`}
          type="button"
          className={`drop-flag possible${head ? "" : " no-head"}${current ? " selected" : ""}`}
          style={{ left: `${timeToX(d.t, view, widthPx)}px` }}
          title={name}
          data-t={d.t}
          aria-label={name}
          aria-current={current || undefined}
          // keyboard activation selects (promote with the panel's Make it a drop, or D); the
          // mouse promotes from the head in onPointerDown
          onClick={(e) => e.detail === 0 && onSelect({ kind: "possible", t: d.t }, d.t)}
        >
          {head && (
            <span className="drop-head" aria-hidden="true">
              <span className="flag" />+
            </span>
          )}
        </button>
      ),
    });
  }
  items.sort((x, y) => x.t - y.t || x.layer - y.layer);

  return (
    <div {...stop} className="tl-parts" data-testid="parts-row" onPointerDown={onPointerDown} onContextMenu={onContextMenu}>
      {edit.drag && downbeatTicks(data.grid, view, widthPx).map((x) => <span key={`k${x}`} className="downbeat-tick" style={{ left: `${x}px` }} aria-hidden="true" />)}
      {(edit.drag?.kind === "drop" || edit.drag?.kind === "edge") && <span className="drag-origin" style={{ left: `${timeToX(edit.drag.originT, view, widthPx)}px` }} aria-hidden="true" />}
      {barNumbers(data.grid, view, widthPx, chips).map((b) => (
        <span key={`n${b.bar}`} className="bar-num mono" style={{ left: `${b.x}px` }} aria-hidden="true">
          {b.bar}
        </span>
      ))}
      {items.map((i) => i.node)}
    </div>
  );
}
