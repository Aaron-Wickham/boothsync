/**
 * The timeline steps' workspace pieces: the rails a folded panel or picture leaves behind, the side panel's slot
 * (its collapse button on the divider edge, and dragging its title to the other side), and the Layout picker beside
 * Fit (Edit / Timeline / Watch / My layout tiles, Side: Left / Right, Reset layout).
 */
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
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

const NOT_DRAG = "button, a, input, textarea, select, [role='menu'], [role='radiogroup'], [role='tablist'], [contenteditable]";

/**
 * A side panel's slot: the panel, its collapse button on the divider edge, and moving it by dragging its title
 * (`.panel-head`) past the screen's middle; a hint shows where it will land.
 */
export function SideSlot({ name, side, onCollapse, onMove, screenRef, children, className }: { name: string; side: PanelSide; onCollapse: () => void; onMove: (s: PanelSide) => void; screenRef: React.RefObject<HTMLElement | null>; children: ReactNode; className?: string }) {
  const drag = useRef<{ x: number; id: number; moving: boolean } | null>(null);
  const [hint, setHint] = useState<{ left: number; top: number; width: number; height: number; to: PanelSide } | null>(null);

  const target = (x: number): { to: PanelSide; rect: DOMRect } | null => {
    const r = screenRef.current?.getBoundingClientRect();
    if (!r) return null;
    return { to: x < r.left + r.width / 2 ? "left" : "right", rect: r };
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (e.button !== 0 || !t.closest(".panel-head") || t.closest(NOT_DRAG)) return;
    drag.current = { x: e.clientX, id: e.pointerId, moving: false };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moving) {
      if (Math.abs(e.clientX - d.x) < 8) return;
      d.moving = true;
      e.currentTarget.setPointerCapture?.(d.id);
      document.body.classList.add("ws-dragging-x");
    }
    const tg = target(e.clientX);
    if (!tg) return;
    const half = tg.rect.width / 2;
    setHint({ left: tg.to === "left" ? tg.rect.left : tg.rect.left + half, top: tg.rect.top, width: half, height: tg.rect.height, to: tg.to });
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    setHint(null);
    if (!d?.moving) return;
    document.body.classList.remove("ws-dragging-x");
    e.currentTarget.releasePointerCapture?.(d.id);
    const tg = target(e.clientX);
    if (tg && tg.to !== side) onMove(tg.to);
  };
  return (
    <div className={`ws-side-slot${className ? ` ${className}` : ""}`} data-side={side} data-panel={name} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
      <button type="button" className="ws-collapse" aria-expanded={true} aria-label={`Collapse ${name}`} title={`Collapse ${name} (${SIDE_KEY_LABEL})`} onClick={onCollapse}>
        <span aria-hidden="true">{side === "right" ? "›" : "‹"}</span>
      </button>
      {children}
      {hint && (
        <div className="ws-drop-hint" aria-hidden="true" style={{ left: hint.left, top: hint.top, width: hint.width, height: hint.height }}>
          <span>{hint.to === side ? "Stays here" : `Move ${name} to the ${hint.to}`}</span>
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
