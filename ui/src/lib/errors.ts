import { ApiError } from "../api/client";

export const ENGINE_LOST_COPY = "Can't reach the engine. Start it with SetCut.command, then retry.";

const KNOWN: Record<string, string> = {
  folder_exists: "That folder already has a SetCut project. Choose another.",
  project_offline: "Project folder is offline. Connect its drive, then try again.",
  project_exists: "There's already a SetCut project there. Choose another folder or name.",
  not_retryable: "That job can't be retried.",
};

/** Plain-language message for an error: never a raw code or exception text. `fallback` names the failed action. */
export function describeError(e: unknown, fallback: string): string {
  if (!(e instanceof ApiError)) return fallback;
  if (e.status === 0) return ENGINE_LOST_COPY;
  if (KNOWN[e.code]) return KNOWN[e.code];
  return e.detail || fallback;
}
