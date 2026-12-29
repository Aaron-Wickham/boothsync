/**
 * The Cuts row's edges, dragged or stepped with ⌥← ⌥→: drawn where they were let go until the engine answers, one save at a
 * time, and the picked cut followed as its own edges move.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { drawnEdge, stepEdge, type HeldEdge } from "../components/EditLane";
import { shotAt } from "./edit";
import { shotSelection, type EditSelection } from "./editSelection";
import type { Dispatch, SetStateAction } from "react";
import type { AnalysisData, Shot } from "../api/types";
import type { EditActions } from "./useEditActions";
import type { EditHook } from "./useEdit";

/** nothing held */
const NO_SHOTS: never[] = [];
const sameEdge = (a: HeldEdge, b: HeldEdge) => a.edge === b.edge && Math.abs(a.from - b.from) < 1e-3;

interface HeldInputs {
  /** the verbs and the edit of the cuts on screen: an open clip's, or the set's */
  actions: EditActions;
  edit: EditHook;
  shots: Shot[];
  editSel: EditSelection | null;
  setEditSel: Dispatch<SetStateAction<EditSelection | null>>;
  clipOpen: boolean;
  openClipId: string | null;
}

/** What is held and on its way, and what an answer (or a refusal) does to it. */
export function useHeldEdges({ actions, edit, shots, editSel, setEditSel, clipOpen, openClipId }: HeldInputs) {
  // a cut whose edges a shot op moved (length, split, merge, a moved edge) stays selected: the selection follows the cut at its start
  const opTick = actions.opTick;
  const shotsNow = useRef(shots);
  shotsNow.current = shots;
  /** which end of the selected cut stays put through the next shot op: its end when its start edge was dragged */
  const followEdge = useRef<"start" | "end">("start");
  /** a dragged edge drawn where it was dropped until the engine answers */
  const [heldEdges, setHeldEdges] = useState<HeldEdge[]>(NO_SHOTS);
  const heldNow = useRef(heldEdges);
  const holdEdges = useCallback((all: HeldEdge[]) => setHeldEdges((heldNow.current = [...all])), []);
  const holdEdge = useCallback((h: HeldEdge) => holdEdges([...heldNow.current.filter((x) => !sameEdge(x, h)), h]), [holdEdges]);
  /** the edge move on its way: where it goes, and where the steps pressed since would have it (one more save, when it is answered) */
  const edgeOut = useRef<(HeldEdge & { of: string | null; want: number }) | null>(null);
  /** edges dropped while another change of the cuts was on its way: each is sent when the one before it is answered (`in`: a time in its cut whatever that one did) */
  const edgeNext = useRef<(HeldEdge & { in: number })[]>([]);
  /** whose cuts these are: an open clip's, or the set's (null) */
  const edgesOf = clipOpen ? openClipId : null;
  const edgesOfNow = useRef(edgesOf);
  edgesOfNow.current = edgesOf;
  const sendEdge = useRef<(edge: "start" | "end", from: number, to: number) => void>(() => undefined);
  const sendNext = useRef(() => {});
  const editSelNow = useRef(editSel);
  editSelNow.current = editSel;
  useEffect(() => {
    if (!opTick) return;
    const by = followEdge.current;
    followEdge.current = "start";
    const out = edgeOut.current;
    edgeOut.current = null;
    holdEdges(edgeNext.current);
    let sent = false;
    const was = editSelNow.current;
    if (out && out.of === edgesOfNow.current && was?.kind === "shot" && Math.abs(out.want - out.to) > 1e-6) {
      const at = shotAt(shotsNow.current, by === "end" ? was.end - 1e-6 : was.start + 1e-6);
      const cut = at && shotSelection(at, shotsNow.current);
      if (cut && Math.abs(cut[out.edge] - out.want) > 1e-6) {
        sendEdge.current(out.edge, cut[out.edge], out.want);
        sent = true;
      }
    }
    if (!sent) sendNext.current();
    setEditSel((sel) => {
      if (sel?.kind !== "shot") return sel;
      const at = shotAt(shotsNow.current, by === "end" ? sel.end - 1e-6 : sel.start + 1e-6);
      return at && (Math.abs(at.start - sel.start) > 1e-6 || Math.abs(at.end - sel.end) > 1e-6) ? shotSelection(at, shotsNow.current) : sel;
    });
  }, [opTick, holdEdges, setEditSel]);
  // a refused or failed op ticks nothing: the next op follows the cut's start again, and a held edge goes back
  const opFailed = actions.opFail;
  const saveFailed = actions.saveFail;
  // said on the Motion row, not the Cuts row above it
  const motionFailed = actions.fxSave && !!saveFailed && edit.errorKind === "change";
  useEffect(() => {
    if (!opFailed && !saveFailed) return;
    followEdge.current = "start";
    edgeOut.current = null;
    // refused: the next one may still do. Not saved: the engine is away, so they go back too
    if (saveFailed) edgeNext.current = [];
    holdEdges(edgeNext.current);
    if (opFailed) sendNext.current();
  }, [opFailed, saveFailed, holdEdges]);
  // another clip (or the set) is open: the edge on its way is not one of its cuts'
  useEffect(() => {
    followEdge.current = "start";
    edgeOut.current = null;
    edgeNext.current = [];
    holdEdges(NO_SHOTS);
  }, [edgesOf, holdEdges]);

  return { shotsNow, editSelNow, heldEdges, heldNow, holdEdge, followEdge, edgeOut, edgeNext, edgesOfNow, sendEdge, sendNext, motionFailed };
}

/** Moving an edge: sent now, or once the change before it is answered. */
export function useCutEdges(held: ReturnType<typeof useHeldEdges>, actions: EditActions, mapData: AnalysisData | null, speak: (text: string) => void) {
  const { shotsNow, editSelNow, heldNow, holdEdge, followEdge, edgeOut, edgeNext, edgesOfNow, sendEdge, sendNext } = held;
  // the Cuts row's edges: a drag (either edge) or ⌥← ⌥→ (the end edge, one beat); the engine snaps, locks and may refuse
  const { moveEdge } = actions;
  const opState = useRef({ blocked: actions.blocked, busy: actions.busy });
  opState.current = { blocked: actions.blocked, busy: actions.busy };
  const onCutEdge = useCallback(
    (edge: "start" | "end", from: number, to: number) => {
      // blocked: moveEdge only says why; nothing will answer, so nothing is held or followed
      if (!opState.current.blocked) {
        followEdge.current = edge === "start" ? "end" : "start";
        edgeOut.current = { of: edgesOfNow.current, edge, from, to, want: to };
        holdEdge({ edge, from, to });
      }
      moveEdge(from, to);
    },
    [moveEdge, holdEdge, edgeOut, edgesOfNow, followEdge],
  );
  sendEdge.current = onCutEdge;
  sendNext.current = () => {
    for (let n = edgeNext.current.shift(); n; n = edgeNext.current.shift()) {
      const at = shotAt(shotsNow.current, n.in);
      const cut = at && shotSelection(at, shotsNow.current);
      if (cut && Math.abs(cut[n.edge] - n.to) > 1e-6) return onCutEdge(n.edge, cut[n.edge], n.to);
    }
  };
  /** An edge let go at `to`: saved now, or after the change of the cuts that is on its way (never refused). `from`: where the cuts have it. */
  const { opOut } = actions;
  const dropCutEdge = useCallback(
    (edge: "start" | "end", from: number, to: number) => {
      const held = { edge, from, to };
      const out = edgeOut.current;
      if (opState.current.blocked || !(out || opOut())) return onCutEdge(edge, from, to);
      if (out && sameEdge(out, held)) out.want = to;
      else {
        // just past its start: a length, a split or a merge leaves that where it is, and a start on its way may be refused
        const at = shotAt(shotsNow.current, edge === "end" ? from - 1e-6 : from + 1e-6);
        const start = (at && shotSelection(at, shotsNow.current)?.start) ?? from;
        edgeNext.current = [...edgeNext.current.filter((x) => !sameEdge(x, held)), { ...held, in: (edge === "end" ? Math.max(start, drawnEdge(heldNow.current, "start", start)) : start) + 1e-6 }];
      }
      holdEdge(held);
    },
    [onCutEdge, opOut, holdEdge, edgeNext, edgeOut, heldNow, shotsNow],
  );
  /** the selected cut's edge one beat on: from where the steps before it put it, while the first of them saves */
  const stepCutEdge = useCallback(
    (edge: "start" | "end", dir: 1 | -1) => {
      const all = shotsNow.current;
      const cut = editSelNow.current;
      if (cut?.kind !== "shot" || !mapData || opState.current.busy === "Updating…") return; // every cut is about to change
      const before = shotAt(all, cut.start - 1e-6);
      const after = shotAt(all, cut.end + 1e-6);
      if (edge === "end" && (!after || after.start < cut.end - 1e-6)) return void (dir === 1 && speak("That's the last cut."));
      const [lo, hi] = edge === "start" ? [before?.start ?? cut.start, cut.end] : [cut.start, after!.end];
      const to = stepEdge(mapData.grid, drawnEdge(heldNow.current, edge, cut[edge]), dir, lo, hi);
      if (to === null) return speak((dir === 1) === (edge === "end") ? `The ${edge === "end" ? "next cut" : "cut before"} would be shorter than 2 beats.` : "A cut is at least 2 beats.");
      dropCutEdge(edge, cut[edge], to);
    },
    [mapData, dropCutEdge, speak, editSelNow, heldNow, shotsNow],
  );
  return { dropCutEdge, stepCutEdge };
}
