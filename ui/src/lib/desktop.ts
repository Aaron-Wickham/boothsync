/**
 * The desktop app's native features (desktop/src/preload.js), when MultiCut runs as the app; null
 * in a browser, where every caller keeps its browser way (the engine's picker, uploads).
 */
import type { PickKind, PickResult } from "../api/types";

export interface DesktopBridge {
  isApp: true;
  version: () => Promise<string>;
  /** Finder's own picker */
  pick: (kind: PickKind) => Promise<PickResult>;
  /** a dropped File's real place on disk */
  pathForFile: (file: File) => string;
  /** a notification while the window is in the background */
  notify: (title: string, body: string) => Promise<void>;
}

declare global {
  interface Window {
    multicut?: DesktopBridge;
  }
}

export const desktop = (): DesktopBridge | null => (typeof window !== "undefined" && window.multicut?.isApp ? window.multicut : null);
