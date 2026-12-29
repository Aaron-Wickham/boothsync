/** Told on the window when any request finds the project's folder gone, so the screen says that and not just "Not saved". */
export const OFFLINE_EVENT = "boothsync:project-offline";
export const tellOffline = () => window.dispatchEvent(new Event(OFFLINE_EVENT));
