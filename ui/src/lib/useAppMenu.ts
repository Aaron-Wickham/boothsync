/** The menu bar's actions that belong to the app frame (projects, steps, files, tours), and its part of the menu state. */
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { api, isTimeout } from "../api/client";
import { describeError } from "./errors";
import type { Project } from "../api/types";
import { KEY_ACTIONS, SCREEN_ACTIONS, handlerFor, pressKey, runScreenAction, useMenuState } from "./appMenu";
import { closeLayers, dialogOpen, topLayerOpen, useDialogOpen } from "../ui/layers";
import { useToast } from "../ui/Toast";
import { desktop } from "./desktop";
import { blockedText } from "./exportPanel";
import type { HelpTour } from "./help";
import { isTyping } from "./shortcuts";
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
function runWhenReady(id: Parameters<typeof runScreenAction>[0], arg?: string, left = RETRIES) {
  if (runScreenAction(id, arg) || left <= 0) return;
  later(() => runWhenReady(id, arg, left - 1), RETRY_MS);
}

/** ms before Copy YouTube Chapters says it is still at it */
export const CHAPTERS_WAIT_MS = 1000;

/** File › Copy YouTube Chapters, from any step: the list on the clipboard, or one line saying why it isn't. */
async function copyChapters(pid: string, toast: ReturnType<typeof useToast>) {
  let dismiss = () => {};
  const wait = window.setTimeout(() => (dismiss = toast("Getting your chapters. This can take a minute.", { ms: 60_000 })), CHAPTERS_WAIT_MS);
  let say: string;
  try {
    let view;
    try {
      view = await api.getExport(pid);
    } catch (e) {
      if (!isTimeout(e)) throw e;
      view = await api.getExport(pid); // a busy Mac just after opening: once more
    }
    const text = view.chapters?.text;
    if (text) {
      try {
        await navigator.clipboard.writeText(text);
        say = "Chapters copied";
      } catch {
        say = "Couldn't copy. Copy them from the Export step.";
      }
    } else if (view.blocked_reason === "no_analysis" && (await api.getAnalysis(pid)).status === "failed") say = "No chapters yet. The music analysis failed.";
    else say = view.status === "blocked" ? `No chapters yet. ${blockedText(view.blocked_reason).title}.` : "No chapters yet. They come from your songs.";
  } catch (e) {
    say = isTimeout(e) ? "The chapters aren't ready yet. Try again in a minute." : "Couldn't get the chapters. Try again.";
  } finally {
    window.clearTimeout(wait);
    dismiss();
  }
  toast(say);
}

/** Once the layers just closed are really gone (a tick or two later): until then the screens' keys still hold back. */
function whenClosed(then: () => void, tries = 20) {
  later(() => (topLayerOpen() && tries > 0 ? whenClosed(then, tries - 1) : dialogOpen() ? undefined : then()), 16);
}

export function useAppMenu({ projectId, project, pathname, tour }: { projectId?: string; project: Project | null; pathname: string; tour: HelpTour | null }) {
  const navigate = useNavigate();
  const screen = screenOf(pathname);
  useMenuState("frame", {
    projectId: projectId ?? null,
    projectName: project?.name ?? null,
    event: !!project?.event,
    screen,
    cameras: project?.cameras.length ?? 0,
    cameraNames: project?.cameras.map((c) => c.label) ?? [],
    tour: tour?.label ?? null,
    dialog: useDialogOpen(),
  });
  const toast = useToast();
  const live = useRef({ projectId, screen, tour, navigate, toast });
  live.current = { projectId, screen, tour, navigate, toast };

  useEffect(() => {
    const app = desktop();
    if (!app?.onMenu) return;
    const run = (id: string, arg?: string) => {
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
          return void api.pick("tracks").then(
            (r) => (r.paths.length ? api.addTrackFiles(pid, r.paths).catch((e) => void live.current.toast(describeError(e, "Couldn't add the track files. Try again."))) : null),
            (e) => void live.current.toast(describeError(e, "Couldn't open the picker. Try again.", { plainOnly: true })),
          );
        case "file.soundcloud":
          return step("import", () => {
            const card = document.querySelector<HTMLElement>(".import-tracklist");
            card?.scrollIntoView({ block: "center" });
            // a saved list shows as rows: the panel opens its text field when it has registered the action
            if (!card?.querySelector(".tracklist-field")) runScreenAction(SCREEN_ACTIONS.editTracklist);
            later(() => card?.querySelector<HTMLTextAreaElement>(".tracklist-field")?.focus(), 50);
          });
        case "file.reanalyze":
          return pid ? void api.reanalyze(pid).catch((e) => void live.current.toast(describeError(e, "Couldn't start the music analysis. Try again."))) : undefined;
        case "file.export":
          return step("export");
        case "file.chapters":
          if (!pid) return;
          return void copyChapters(pid, live.current.toast);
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
      const camera = /^tl\.camera(\d+)$/.exec(id)?.[1]; // past the ones with a key
      if (camera) step("cuts", () => runWhenReady(SCREEN_ACTIONS.putCamera, camera));
    };
    return app.onMenu((id, arg) => {
      const undo = id === "edit.undo" || id === "edit.redo";
      // typing in a popover or dialog (a project's new name): Undo is that field's, and nothing closes
      if (undo && topLayerOpen() && isTyping(document.activeElement)) return void document.execCommand(id === "edit.undo" ? "undo" : "redo");
      // a dialog is answered first (the menu greys these out; this is for a choice made as one opens)
      if (dialogOpen()) return undo ? handlerFor(`dialog.${id}`)?.() : undefined; // (All settings has its own history)
      // a menu, popover or tour card closes, as a click on the page would; the screens' keys only act with none open.
      // Show Jobs folds the jobs popover itself, so with that open it is left for the key
      if (!topLayerOpen() || (id === "view.jobs" && document.querySelector('.jobs-btn[aria-expanded="true"]'))) return run(id, arg);
      closeLayers();
      whenClosed(() => run(id, arg));
    });
  }, []);
}

export { STEP_PATHS };
