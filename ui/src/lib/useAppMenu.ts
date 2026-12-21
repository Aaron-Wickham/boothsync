/** The menu bar's actions that belong to the app frame (projects, steps, files, tours), and its part of the menu state. */
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { Project } from "../api/types";
import { KEY_ACTIONS, SCREEN_ACTIONS, handlerFor, pressKey, runScreenAction, useMenuState } from "./appMenu";
import { desktop } from "./desktop";
import type { HelpTour } from "./help";
import { STEP_PATHS } from "./steps";

/** The step a path is on ("drops" for /p/x/drops, "clips" for /p/x/clips/c1), "home" off a project. */
export function screenOf(pathname: string): string {
  const m = /^\/p\/[^/]+\/([^/]+)/.exec(pathname);
  if (m) return m[1];
  return pathname.startsWith("/settings") ? "settings" : "home";
}

const later = (fn: () => void, ms = 250) => window.setTimeout(fn, ms);
/** How long a step is given to mount before its action is asked for, and how often it is asked again until it is there. */
const STEP_WAIT_MS = 400;
const RETRY_MS = 100;
const RETRIES = 10;
/** A screen's action (see SCREEN_ACTIONS), asked again for a second if its screen hasn't registered it yet (a step still mounting). */
function runWhenReady(id: Parameters<typeof runScreenAction>[0], left = RETRIES) {
  if (runScreenAction(id) || left <= 0) return;
  later(() => runWhenReady(id, left - 1), RETRY_MS);
}

export function useAppMenu({ projectId, project, pathname, tour }: { projectId?: string; project: Project | null; pathname: string; tour: HelpTour | null }) {
  const navigate = useNavigate();
  const screen = screenOf(pathname);
  useMenuState("frame", {
    projectId: projectId ?? null,
    projectName: project?.name ?? null,
    screen,
    cameras: project?.cameras.length ?? 0,
    tour: tour?.label ?? null,
  });
  const live = useRef({ projectId, screen, tour, navigate });
  live.current = { projectId, screen, tour, navigate };

  useEffect(() => {
    const app = desktop();
    if (!app?.onMenu) return;
    return app.onMenu((id: string, arg?: string) => {
      const { projectId: pid, screen: here, tour: t, navigate: go } = live.current;
      const own = handlerFor(id);
      if (own) return own();
      const step = (s: string, then?: () => void) => {
        if (!pid) return;
        if (here !== s) {
          go(`/p/${pid}/${s}`);
          if (then) later(then, STEP_WAIT_MS);
        } else then?.();
      };
      switch (id) {
        case "file.new":
          go("/");
          return later(() => pressKey({ key: "n", code: "KeyN" }));
        case "file.projects":
        case "file.close":
          return go("/");
        case "file.open":
          return arg ? go(`/p/${arg}`) : undefined;
        case "file.master":
          return step("import", () => pressKey({ key: "M", code: "KeyM", shift: true }));
        case "file.camera":
          return step("import", () => pressKey({ key: "A", code: "KeyA", shift: true }));
        case "file.trackFiles":
          if (!pid) return;
          return void api.pick("tracks").then((r) => (r.paths.length ? api.addTrackFiles(pid, r.paths) : null)).catch(() => {});
        case "file.soundcloud":
          return step("import", () => {
            const card = document.querySelector<HTMLElement>(".import-tracklist");
            card?.scrollIntoView({ block: "center" });
            // a saved list shows as rows: the panel opens its text field when it has registered the action
            if (!card?.querySelector(".tracklist-field")) runScreenAction(SCREEN_ACTIONS.editTracklist);
            later(() => card?.querySelector<HTMLTextAreaElement>(".tracklist-field")?.focus(), 50);
          });
        case "file.reanalyze":
          return pid ? void api.reanalyze(pid).catch(() => {}) : undefined;
        case "file.export":
          return step("export");
        case "file.chapters":
          if (!pid) return;
          return void api.getExport(pid).then((v) => {
            const text = (v as { chapters?: { text?: string } | null }).chapters?.text;
            if (text) void navigator.clipboard.writeText(text);
          }).catch(() => {});
        case "go.step":
          return arg ? step(arg) : undefined;
        case "edit.undo":
        case "edit.redo":
          return void document.execCommand(id === "edit.undo" ? "undo" : "redo"); // a text field's own (the timeline registers its history)
        case "tl.watch":
          return step("drops", () => runWhenReady(SCREEN_ACTIONS.watchAll));
        case "tl.rerollAll":
          return step("cuts", () => runWhenReady(SCREEN_ACTIONS.rerollAll));
        case "help.tour":
          return t?.start();
        case "help.tourStep": {
          if (!arg) return;
          try {
            localStorage.removeItem(`boothsync:tour:${arg}`); // unseen again: it opens on that step
          } catch {
            /* storage off: the step's Help menu still has it */
          }
          if (here === arg && t) return t.start();
          return step(arg);
        }
      }
      const k = KEY_ACTIONS[id];
      if (k) return k.step ? step(k.step, () => pressKey(k.key)) : pressKey(k.key);
    });
  }, []);
}

export { STEP_PATHS };
