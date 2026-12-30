/**
 * What a connected AI changed in the open project, in the Timeline's own undo line: ⌘Z takes an AI's change back like the
 * user's. The engine keeps how (engine/src/boothsync/ai/steps.py); a step it can't take back any more answers 404, and
 * the history drops it (lib/settingSteps.ts).
 */
import { useCallback, useEffect, useRef } from "react";
import { aiApi } from "../api/client";
import { useEngineEvents } from "./engine";
import type { SettingSteps } from "./settingSteps";

export function useAiSteps(projectId: string, change: SettingSteps["change"]) {
  /** the steps already in the line: a redo announces its step again */
  const known = useRef({ project: projectId, steps: new Set<number>() });
  const add = useCallback(
    (n: number, label: string) => {
      if (known.current.project !== projectId) known.current = { project: projectId, steps: new Set() };
      if (known.current.steps.has(n)) return;
      known.current.steps.add(n);
      const move = (undo: boolean) => () => aiApi.move(projectId, n, undo).then(() => true);
      void change(label, () => Promise.resolve({ undo: move(true), redo: move(false) }));
    },
    [projectId, change],
  );
  const read = useCallback(() => {
    aiApi.steps(projectId).then(
      (all) => all.forEach((s) => !s.undone && add(s.n, s.label)),
      () => {}, // asked again when the engine is back
    );
  }, [projectId, add]);
  useEffect(read, [read]);
  useEngineEvents((e) => {
    if (e.type === "reconnected") read();
    else if (e.type === "ai_step" && e.project_id === projectId && !e.undone) add(e.n, e.label);
  });
}
