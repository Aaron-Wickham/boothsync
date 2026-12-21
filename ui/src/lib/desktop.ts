/**
 * The desktop app's native features (desktop/src/preload.js), when BoothSync runs as the app; null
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
  /** the menu bar's choices (an action id, maybe an argument); returns the unsubscribe */
  onMenu?: (cb: (id: string, arg?: string) => void) => () => void;
  /** what is open and selected, for the menu bar (lib/appMenu.ts) */
  setMenuState?: (state: object) => void;
  /** show a file or folder in Finder */
  reveal?: (path: string) => Promise<void>;
  /** open the app's logs folder */
  showLogs?: () => Promise<void>;
  /** open the Settings window */
  openSettings?: () => Promise<void>;
}

declare global {
  interface Window {
    boothsync?: DesktopBridge;
  }
}

export const desktop = (): DesktopBridge | null => (typeof window !== "undefined" && window.boothsync?.isApp ? window.boothsync : null);
