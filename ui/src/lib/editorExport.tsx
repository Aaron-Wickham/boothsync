/**
 * An editors' file (Premiere, or Resolve / Final Cut) that waits for its graded clips. The wait can be long, so it
 * isn't the Export panel's: `EditorExports` sits at the top of the app, hears the clips finish wherever the user is,
 * and writes the file then. The wait is stored, so a reload doesn't lose it. The panel says what it is waiting for
 * (`useEditorExport`) and shows how it ended; with the panel away, a toast says it.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api, ApiError, exportFcpxml } from "../api/client";
import type { Exists, ExportResult, FcpxmlResult, Job } from "../api/types";
import { desktop } from "./desktop";
import { useEngineEvents } from "./engine";
import { exportErrorText, fileName } from "./exportPanel";
import { readStored, writeNow } from "./storage";
import { useToast } from "../ui/Toast";

export type Editor = "premiere" | "fcp";
export interface EditorWait {
  to: Editor;
  exists: Exists;
  /** the job making the clips */
  job: string;
  /** the project's name, for a toast on another screen */
  name: string;
}
export type EditorEnd =
  | { to: "premiere"; exists: Exists; result: ExportResult; error?: undefined }
  | { to: "fcp"; exists: Exists; result: FcpxmlResult; error?: undefined }
  | { to: Editor; exists: Exists; result?: undefined; error: unknown };
interface State {
  waiting: EditorWait | null;
  writing: Editor | null;
  /** how it ended, until the panel has taken it */
  ended: EditorEnd | null;
}

const KEY = "boothsync:editor-wait:";
const states = new Map<string, State>();
const listeners = new Set<() => void>();
/** the projects whose Export panel is up: it says how it ended itself */
const shown = new Map<string, number>();

const stored = (projectId: string): EditorWait | null => {
  const w = readStored(KEY + projectId) as Partial<EditorWait> | null;
  return w && (w.to === "premiere" || w.to === "fcp") && typeof w.job === "string" ? { to: w.to, exists: w.exists ?? "ask", job: w.job, name: w.name ?? "" } : null;
};
const read = (projectId: string): State => {
  let s = states.get(projectId);
  if (!s) states.set(projectId, (s = { waiting: stored(projectId), writing: null, ended: null }));
  return s;
};
const set = (projectId: string, p: Partial<State>) => {
  states.set(projectId, { ...read(projectId), ...p });
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** the runner: a wait that starts may be over already (the clips finished before the engine's answer was read) */
const onWait = new Set<() => void>();

/** Write the file once `wait.job` is done. */
export function waitForClips(projectId: string, wait: EditorWait): void {
  writeNow(KEY + projectId, wait);
  set(projectId, { waiting: wait, ended: null });
  onWait.forEach((l) => l());
}
/** Take the wait: whoever has it writes the file, once. */
function take(projectId: string): EditorWait | null {
  const w = stored(projectId) ?? read(projectId).waiting;
  writeNow(KEY + projectId, null);
  set(projectId, { waiting: null });
  return w;
}
function waitingProjects(): string[] {
  const ids = new Set([...states].filter(([, s]) => s.waiting).map(([id]) => id));
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k?.startsWith(KEY)) ids.add(k.slice(KEY.length));
    }
  } catch {
    /* no storage: those of this window */
  }
  return [...ids];
}

/** For the Export panel: what is waited for or being written, and `onEnd` once with how it ended (also when that was before it opened). */
export function useEditorExport(projectId: string, onEnd: (end: EditorEnd) => void): State {
  const state = useSyncExternalStore(subscribe, () => read(projectId));
  const latest = useRef(onEnd);
  latest.current = onEnd;
  useEffect(() => {
    shown.set(projectId, (shown.get(projectId) ?? 0) + 1);
    return () => void shown.set(projectId, (shown.get(projectId) ?? 1) - 1);
  }, [projectId]);
  const { ended } = state;
  useEffect(() => {
    if (!ended || read(projectId).ended !== ended) return;
    set(projectId, { ended: null });
    latest.current(ended);
  }, [ended, projectId]);
  return state;
}

const TERMINAL = ["done", "failed", "cancelled"];

/** At the top of the app, on every screen. */
export function EditorExports() {
  const { pathname } = useLocation();
  // the Mac app's Settings is a window of its own: the main window does this
  return pathname === "/settings" && desktop() ? null : <Runner />;
}

function Runner() {
  const toast = useToast();
  const navigate = useNavigate();

  const settle = useCallback(
    async (projectId: string, status: Job["status"] | "gone") => {
      const wait = take(projectId);
      if (!wait) return;
      const toExport = { action: { label: "Go to Export", onClick: () => navigate(`/p/${projectId}/export`) } };
      const away = () => !shown.get(projectId);
      const of = wait.name ? ` ${wait.name}` : "";
      if (status !== "done") {
        // stopped by hand: nothing to say. The panel shows a failure where its bar was
        if (status !== "cancelled" && (status === "gone" || away())) toast(`Didn't export${of}: its graded clips weren't finished.`, away() ? toExport : undefined);
        return;
      }
      set(projectId, { writing: wait.to });
      let ended: EditorEnd;
      try {
        ended =
          wait.to === "premiere"
            ? { to: "premiere", exists: wait.exists, result: await api.exportPremiere(projectId, wait.exists) }
            : { to: "fcp", exists: wait.exists, result: await exportFcpxml(projectId, undefined, wait.exists) };
        toast(`Exported: ${fileName(ended.result.path)}`);
      } catch (error) {
        ended = { to: wait.to, exists: wait.exists, error };
        if (away()) toast(error instanceof ApiError && error.code === "file_exists" ? `${wait.name || "Your export"}: a file with this name is already there.` : exportErrorText(error).text, toExport);
      }
      set(projectId, { writing: null, ended });
    },
    [toast, navigate],
  );

  /** the clips can have finished before anyone listened: a reload, or a lost connection */
  const check = useCallback(() => {
    for (const id of waitingProjects()) {
      const waiting = stored(id) ?? read(id).waiting;
      if (waiting !== null && read(id).waiting?.job !== waiting.job) set(id, { waiting });
      const job = waiting?.job;
      api.projectJobs(id).then(
        (jobs) => {
          if (!job || read(id).waiting?.job !== job) return;
          const status = jobs.find((j) => j.id === job)?.status ?? "gone";
          if (status === "gone" || TERMINAL.includes(status)) void settle(id, status);
        },
        (e: unknown) => {
          if (e instanceof ApiError && e.status === 404 && e.code !== "project_offline") take(id); // the project is gone
        },
      );
    }
  }, [settle]);
  useEffect(() => {
    check();
    onWait.add(check);
    return () => void onWait.delete(check);
  }, [check]);
  useEngineEvents((e) => {
    if (e.type === "reconnected") check();
    else if (e.type === "job" && TERMINAL.includes(e.job.status) && e.job.project_id && read(e.job.project_id).waiting?.job === e.job.id) void settle(e.job.project_id, e.job.status);
  });
  return null;
}
