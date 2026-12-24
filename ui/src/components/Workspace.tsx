/**
 * The timeline steps' workspace pieces: the rails a folded panel or picture leaves behind, the side panel's slot
 * (its collapse button on the divider edge, and dragging its title to the other side), and the Layout picker beside
 * Fit (Edit / Timeline / Watch / My layout tiles, Side: Left / Right, Reset layout).
 */
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, useEffect } from "react";
import type { LayoutPreset, PanelSide, WorkspaceApi } from "../lib/useWorkspaceLayout";
import { Popover } from "../ui/Popover";
import { Segmented } from "../ui/Segmented";

/** The key that folds or opens the side panels (Backslash alone is Zoom to fit). */
export const SIDE_KEY_LABEL = "⇧\\";

/** A folded side panel: a thin full-height button with the panel's name; a dot when its content changed meanwhile. */
export function SideRail({ name, side, attention, onOpen }: { name: string; side: PanelSide; attention?: boolean; onOpen: () => void }) {
  return (
    <button type="button" className="ws-rail ws-rail-side" data-side={side} aria-expanded={false} aria-label={`Show ${name}`} title={`Show ${name} (${SIDE_KEY_LABEL})`} onClick={onOpen}>
      <span className="ws-rail-chev" aria-hidden="true">
        {side === "right" ? "‹" : "›"}
      </span>
      <span className="ws-rail-name">{name}</span>
      {attention && <span className="ws-rail-dot" aria-hidden="true" />}
      {attention && <span className="sr-only"> (changed)</span>}
    </button>
  );
}

/** The folded picture: a thin bar across the top. Playback goes on (the master audio leads); only the picture hides. */
export function VideoRail({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" className="ws-rail ws-rail-video" aria-expanded={false} aria-label="Show video" title="Show video" onClick={onOpen}>
      <span>Video</span>
      <span aria-hidden="true">›</span>
    </button>
  );
}

const NOT_DRAG = "button, a, input, textarea, select, [role='menu'], [role='radiogroup'], [role='tablist'], [role='slider'], [contenteditable]";
/** A press becomes a move once the pointer has travelled this far (px), so a click on the title stays a click. */
const MOVE_AFTER = 6;

interface MoveState {
  /** the workspace's box */
  box: { left: number; top: number; width: number; height: number };
  /** where the pointer is */
  x: number;
  y: number;
  to: PanelSide;
}

/**
 * A side panel's slot: the panel, its collapse button on the divider edge, and moving it by dragging its title
 * (`.panel-head`). While it moves, both places it can go are outlined at the panel's own width, the nearer one
 * lit, and a tag with the panel's name follows the pointer. Escape, or letting go where it already is, leaves it.
 */
export function SideSlot({ name, side, width, onCollapse, onMove, screenRef, children, className }: { name: string; side: PanelSide; width: number; onCollapse: () => void; onMove: (s: PanelSide) => void; screenRef: React.RefObject<HTMLElement | null>; children: ReactNode; className?: string }) {
  const drag = useRef<{ x: number; y: number; id: number; moving: boolean } | null>(null);
  const [move, setMove] = useState<MoveState | null>(null);

  const at = (x: number, y: number): MoveState | null => {
    const r = screenRef.current?.getBoundingClientRect();
    if (!r) return null;
    return { box: { left: r.left, top: r.top, width: r.width, height: r.height }, x, y, to: x < r.left + r.width / 2 ? "left" : "right" };
  };
  const stop = (el: HTMLElement | null) => {
    const d = drag.current;
    drag.current = null;
    setMove(null);
    if (d?.moving) {
      document.body.classList.remove("ws-moving");
      el?.releasePointerCapture?.(d.id);
    }
    return d;
  };
  // Escape puts it back; unmounted mid-move, the page's cursor goes with it
  useEffect(() => {
    if (!move) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      stop(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [move !== null]);
  useEffect(() => () => document.body.classList.remove("ws-moving"), []);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (e.button !== 0 || !t.closest(".panel-head") || t.closest(NOT_DRAG)) return;
    drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId, moving: false };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moving) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < MOVE_AFTER) return;
      d.moving = true;
      e.currentTarget.setPointerCapture?.(d.id);
      document.body.classList.add("ws-moving");
    }
    setMove(at(e.clientX, e.clientY));
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = stop(e.currentTarget);
    if (!d?.moving || e.type === "pointercancel") return;
    const m = at(e.clientX, e.clientY);
    if (m && m.to !== side) onMove(m.to);
  };
  const zone = (z: PanelSide, m: MoveState) => {
    const w = Math.min(width, m.box.width / 2);
    return (
      <div key={z} className={m.to === z ? "ws-zone on" : "ws-zone"} style={{ left: z === "left" ? m.box.left : m.box.left + m.box.width - w, top: m.box.top, width: w, height: m.box.height }}>
        <span>{z === side ? "Stays here" : z === "left" ? "Left" : "Right"}</span>
      </div>
    );
  };
  return (
    <div className={`ws-side-slot${move ? " ws-lifted" : ""}${className ? ` ${className}` : ""}`} data-side={side} data-panel={name} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
      <button type="button" className="ws-collapse" aria-expanded={true} aria-label={`Collapse ${name}`} title={`Collapse ${name} (${SIDE_KEY_LABEL})`} onClick={onCollapse}>
        <span aria-hidden="true">{side === "right" ? "›" : "‹"}</span>
      </button>
      {children}
      {move && (
        <div className="ws-move" aria-hidden="true">
          {zone("left", move)}
          {zone("right", move)}
          <div className="ws-ghost" style={{ left: move.x, top: move.y }}>
            {name}
          </div>
        </div>
      )}
    </div>
  );
}

const TILES: { value: LayoutPreset; label: string; title: string }[] = [
  { value: "edit", label: "Edit", title: "Picture and panel side by side, the timeline below" },
  { value: "timeline", label: "Timeline", title: "A short picture so the timeline gets the room" },
  { value: "watch", label: "Watch", title: "A tall picture; the panel folds away" },
  { value: "custom", label: "My layout", title: "The last arrangement you made by hand" },
];

/** A tiny drawing of the arrangement: picture (V), panel (P), timeline (T). */
function Schematic({ preset }: { preset: LayoutPreset }) {
  return (
    <span className={`ws-schem ws-schem-${preset}`} aria-hidden="true">
      <span className="v" />
      <span className="p" />
      <span className="t" />
    </span>
  );
}

/** Layout tiles as a radiogroup: arrow keys move and pick, like Segmented. */
function LayoutTiles({ value, hasMine, onPick }: { value: LayoutPreset; hasMine: boolean; onPick: (p: LayoutPreset) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const usable = (p: LayoutPreset) => p !== "custom" || hasMine;
  const onKeyDown = (e: KeyboardEvent<HTMLElement>, i: number) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    for (let k = 1; k <= TILES.length; k++) {
      const j = (i + d * k + TILES.length) % TILES.length;
      if (usable(TILES[j].value)) {
        onPick(TILES[j].value);
        refs.current[j]?.focus();
        return;
      }
    }
  };
  const checked = TILES.findIndex((t) => t.value === value);
  return (
    <div className="ws-tiles" role="radiogroup" aria-label="Layout">
      {TILES.map((t, i) => {
        const off = !usable(t.value);
        return (
          <button
            key={t.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={value === t.value}
            aria-disabled={off || undefined}
            tabIndex={i === (checked >= 0 ? checked : 0) ? 0 : -1}
            className={`ws-tile${value === t.value ? " on" : ""}${off ? " off" : ""}`}
            title={off ? "Arrange the screen to make one" : t.title}
            onClick={() => !off && onPick(t.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            <Schematic preset={t.value} />
            <span className="ws-tile-name">{t.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The grid button beside Fit and its popover. */
export function LayoutPicker({ ws }: { ws: WorkspaceApi }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button ref={anchor} type="button" className="btn icon-btn ws-layout-btn" aria-label="Layout" title="Layout" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
          <rect x="1.5" y="2" width="13" height="12" rx="1.5" />
          <path d="M10 2v7M1.5 9h13" />
        </svg>
      </button>
      <Popover anchorRef={anchor} open={open} onClose={() => setOpen(false)} label="Layout">
        <div className="ws-picker stack-tight">
          <LayoutTiles value={ws.layout.preset} hasMine={!!ws.mine} onPick={ws.applyPreset} />
          <div className="row ws-picker-foot">
            <span className="muted term">Side</span>
            <Segmented<PanelSide>
              label="Side"
              size="sm"
              options={[
                { value: "left", label: "Left" },
                { value: "right", label: "Right" },
              ]}
              value={ws.layout.side}
              onChange={ws.setSide}
            />
            <span className="grow" />
            <button type="button" className="btn ghost sm" onClick={ws.reset}>
              Reset layout
            </button>
          </div>
        </div>
      </Popover>
    </>
  );
}
