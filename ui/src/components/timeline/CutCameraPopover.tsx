import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLayer } from "../../ui/layers";
import { CutCameraTiles } from "../cuts/CutLevel";
import type { Shot } from "../../api/types";

/** The right-click "Camera…": the cut's camera as picture tiles in a small popover at the pointer. Esc, a click outside or a pick closes it. */
export function CutCameraPopover({
  x,
  y,
  shot,
  project,
  blocks,
  blocked,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  shot: Shot;
  project: React.ComponentProps<typeof CutCameraTiles>["project"];
  blocks: React.ComponentProps<typeof CutCameraTiles>["blocks"];
  blocked: string | null;
  onPick: (cameraId: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [before] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  const close = useRef(() => {});
  close.current = () => {
    onClose();
    before?.focus();
  };
  useLayer(true, () => close.current());
  const [pos, setPos] = useState({ x, y });
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos({ x: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) });
  }, [x, y]);
  useEffect(() => {
    const root = ref.current;
    (root?.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? root?.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus();
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close.current();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);
  return (
    <div
      ref={ref}
      className="popover cut-camera-pop"
      role="dialog"
      aria-label="Choose the camera"
      style={{ left: `${pos.x}px`, top: `${pos.y}px` }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <CutCameraTiles
        project={project}
        shot={shot}
        blocks={blocks}
        label="Camera for this shot"
        disabled={!!blocked}
        onPick={(id) => {
          onPick(id);
          close.current();
        }}
      />
      {blocked && <p className="muted field-hint">{blocked}</p>}
    </div>
  );
}
