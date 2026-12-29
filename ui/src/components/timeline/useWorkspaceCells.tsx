/** Where the timeline's parts go: the main column, the divider and the side panels (or their rail), and the sizes a drag sets. */
import { useEffect, useRef, type ReactNode } from "react";
import { PanelNote } from "../../ui/Panel";
import { SideRail, SideSlot } from "../Workspace";
import { Divider } from "../../ui/Divider";
import { MAIN_MIN_W, SIDE_W, workRows } from "../../lib/useWorkspaceLayout";
import type { WorkspaceApi } from "../../lib/useWorkspaceLayout";

interface Inputs {
  ws: WorkspaceApi;
  /** there is a camera: the picture shows */
  hasPicture: boolean;
  /** the step's panel: whether it shows, its name, its note and itself */
  topShown: boolean;
  topName: string;
  topNote: ReactNode;
  stepPanel: ReactNode;
  /** the panel stacked under it, if any */
  bottom: { name: string; el: ReactNode } | null;
}

export function useWorkspaceCells({ ws, hasPicture, topShown, topName, topNote, stepPanel, bottom }: Inputs) {
  const L = ws.layout;
  const onLeft = L.side === "left";
  // the side column (audit U14): the step's panel, stacked over the song map's or the cut's when one shows, runs the
  // window's height beside the picture and the timeline (never a box squeezed in beside the picture)
  const sideStack = [...(topShown ? [{ name: topName, el: <PanelNote.Provider value={topNote}>{stepPanel}</PanelNote.Provider> }] : []), ...(bottom ? [bottom] : [])];
  const bodySide = sideStack.length > 0;
  const stackName = sideStack.map((x) => x.name).join(" · ");
  // a dot on a folded panel's rail when something new opened in it meanwhile
  const foldedAs = useRef<string | null>(null);
  useEffect(() => {
    foldedAs.current = L.sideCollapsed ? stackName : null;
    // only when it folds: what it showed then is what "new" is measured against
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [L.sideCollapsed]);
  const attention = L.sideCollapsed && foldedAs.current !== null && stackName !== "" && stackName !== foldedAs.current;
  const screenRef = useRef<HTMLDivElement>(null);
  const workRef = useRef<HTMLDivElement>(null);
  const sideDivider = (key: string) => (
    <Divider
      key={key}
      orientation="vertical"
      label="Panel width"
      value={L.sideW}
      min={SIDE_W.min}
      max={SIDE_W.max}
      sign={onLeft ? 1 : -1}
      onChange={ws.setSideW}
      onDrag={(w) => screenRef.current?.style.setProperty("--side-w", `${w}px`)}
      onCancel={() => screenRef.current?.style.setProperty("--side-w", `${L.sideW}px`)}
      measure={() => {
        const work = workRef.current;
        const slot = work?.querySelector<HTMLElement>(":scope > .ws-side-slot");
        // not laid out (a test, a hidden window): the stored width and its own limits stand
        return work && slot && slot.offsetWidth > 0 ? { value: slot.offsetWidth, max: Math.min(SIDE_W.max, work.clientWidth - MAIN_MIN_W) } : null;
      }}
      onReset={() => ws.setSideW(SIDE_W.def)}
    />
  );
  /** the main column's parts, then the divider and the panel (or its rail): the grid's areas place them */
  // every part carries its own key: the timeline and the picture never remount when a panel comes, goes or moves
  const cells = (main: ReactNode, name: string, panel: ReactNode, dividerKey: string): ReactNode[] => {
    const nodes = L.sideCollapsed
      ? [main, <SideRail key={`${dividerKey}-rail`} name={name} side={L.side} attention={attention} onOpen={() => ws.setSideCollapsed(false)} />]
      : [
          main,
          sideDivider(dividerKey),
          <SideSlot key={`${dividerKey}-slot`} name={name} side={L.side} width={L.sideW} onCollapse={() => ws.setSideCollapsed(true)} onMove={ws.setSide} screenRef={workRef}>
            {panel}
          </SideSlot>,
        ];
    // on the left the panel also comes first in the page, so Tab reaches things in the order they are seen
    return onLeft ? nodes.reverse() : nodes;
  };
  const videoBox = useRef<HTMLDivElement>(null);
  const screenStyle = { "--side-w": `${L.sideW}px` } as React.CSSProperties;
  const rowsFor = (h: number | null) => workRows(h, hasPicture && !L.videoCollapsed);

  return { screenRef, workRef, videoBox, screenStyle, rowsFor, bodySide, sideStack, stackName, cells };
}
