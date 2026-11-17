import { useCallback, useMemo, useRef, useState } from "react";
import type { AnalysisData, Clip } from "../api/types";
import { addFailure, clipOp, existingClip, ENGINE_DOWN, specKey, TOO_SHORT, tooShort, type ClipSpec } from "./clipBank";
import type { ClipsHook } from "./useClips";

/** What the "Add as clip" controls and the Clips tab need from the screen. */
export interface ClipUi {
  clips: Clip[];
  data: AnalysisData | null;
  frame: number;
  /** engine lost: adds, renames and deletes wait ("Reconnecting to the engine…") */
  blocked: string | null;
  /** the spec key an add is in flight for */
  adding: string | null;
  failed: { key: string; text: string } | null;
  /** the clip whose span the panel is showing (a Jump to, a fresh add): "In clips as …" */
  currentId: string | null;
  add: (spec: ClipSpec) => void;
  /** switch to the Clips tab and focus that row */
  show: (id: string) => void;
}

interface Options {
  clips: ClipsHook;
  data: AnalysisData | null;
  frame: number;
  engineLost: boolean;
  speak: (text: string) => void;
  /** a clip was added or found: remember it as the current row */
  onRow: (id: string) => void;
  show: (id: string) => void;
  currentId: string | null;
}

/**
 * Add as clip, wherever it is offered: one request at a time, the answer announced ("Added clip: {name}." /
 * "Already in clips: {name}."), the row remembered. Nothing else moves: not the tab, the selection or the
 * playhead (UX spec Ruling 10). `addFromKey` is the `C` key: it says why when there is nothing to add.
 */
export function useClipBank(o: Options): { ui: ClipUi; addFromKey: (spec: ClipSpec | null) => void } {
  const live = useRef(o);
  live.current = o;
  const [adding, setAdding] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ key: string; text: string } | null>(null);
  const blocked = o.engineLost ? ENGINE_DOWN : null;

  const add = useCallback(async (spec: ClipSpec) => {
    const k = specKey(spec);
    const { clips, speak, onRow } = live.current;
    setAdding(k);
    setFailed(null);
    const ok = await clips.add(clipOp(spec));
    setAdding(null);
    const out = clips.lastOutcome();
    if (!ok) {
      const text = addFailure(out.error);
      setFailed({ key: k, text });
      speak(text);
      return;
    }
    const id = out.added ?? out.existing;
    const name = out.clips.find((c) => c.id === id)?.name ?? "";
    if (out.added) speak(`Added clip: ${name}.`);
    else if (out.existing) speak(`Already in clips: ${name}.`);
    if (id) onRow(id);
  }, []);

  const addFromKey = useCallback(
    (spec: ClipSpec | null) => {
      const k = live.current;
      if (!spec) return k.speak("Select a drop, part or range to add a clip.");
      if (k.engineLost) return k.speak(ENGINE_DOWN);
      const have = existingClip(k.clips.clips, spec, k.data, k.frame);
      if (have) {
        k.onRow(have.id);
        return k.speak(`Already in clips: ${have.name}.`);
      }
      if (tooShort(spec, k.data?.grid ?? null)) return k.speak(TOO_SHORT);
      void add(spec);
    },
    [add],
  );

  const ui = useMemo<ClipUi>(
    () => ({ clips: o.clips.clips, data: o.data, frame: o.frame, blocked, adding, failed, currentId: o.currentId, add: (s) => void add(s), show: (id) => live.current.show(id) }),
    [o.clips.clips, o.data, o.frame, blocked, adding, failed, o.currentId, add],
  );
  return { ui, addFromKey };
}
