/**
 * While an edge is dragged on the timeline (a song start, a section or music edge, a drop, a cut's edge, the
 * Export or clip handles), the drag reports the time it is at: the screen moves the playhead there, so the
 * picture shows that frame, and draws a guide line through every row. `null` ends the drag; `cancelled`: it was
 * taken away (Esc, the window lost focus), so the playhead goes back to where it was.
 */
import { createContext, useContext } from "react";

export type EdgeDragReport = (t: number | null, cancelled?: boolean) => void;

export const EdgeDragContext = createContext<EdgeDragReport>(() => {});

export const useEdgeDrag = () => useContext(EdgeDragContext);
