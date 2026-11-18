import { ApiError } from "../api/client";

export const ENGINE_LOST_COPY = "Can't reach the engine. Start it with SetCut.command, then try again.";

const KNOWN: Record<string, string> = {
  folder_exists: "That folder already has a SetCut project. Choose another.",
  project_offline: "Project folder is offline. Connect its drive, then try again.",
  project_exists: "There's already a SetCut project there. Choose another folder or name.",
  not_retryable: "That job can't be retried.",
};

/**
 * Plain-language message for an error: never a raw code. `fallback` names the failed action.
 * An unknown code shows the engine's detail, unless `plainOnly` (the screen has no Details
 * disclosure to put raw engine text in), when it shows the fallback.
 */
export function describeError(e: unknown, fallback: string, opts: { plainOnly?: boolean } = {}): string {
  if (!(e instanceof ApiError)) return fallback;
  if (e.status === 0) return ENGINE_LOST_COPY;
  if (KNOWN[e.code]) return KNOWN[e.code];
  return (!opts.plainOnly && e.detail) || fallback;
}

const JOB_ERRORS: Array<[string[], string]> = [
  [["moov atom not found"], "the file looks cut short. It may not have finished copying from the card. Copy it again, then Try again, or remove this recording."],
  [["no space left"], "the disk is full. Free some space, then Try again."],
  [["no such file", "does not exist"], "the file isn't where it was. Connect its drive, then Try again."],
  [["invalid data found", "could not find codec", "unsupported codec"], "SetCut can't read this file. Remove it, or convert it and add it again."],
  [["no master audio"], "there's no master audio yet."],
];

/** One plain sentence for a failed proxy or sync job; the raw engine text belongs only in a Details disclosure. */
export function plainJobError(kind: "proxy" | "sync", raw: string | null): string {
  const low = (raw ?? "").toLowerCase();
  const hit = JOB_ERRORS.find(([needles]) => needles.some((n) => low.includes(n)));
  const mapped = hit?.[1] ?? "something went wrong. Try again; if it keeps failing, remove this recording.";
  return `${kind === "proxy" ? "Couldn't make the proxy" : "Couldn't sync it"}: ${mapped}`;
}

const IMPORT_ERRORS: Array<[string[], string]> = [
  [["no media files found"], "there are no video files there."],
  [["no readable media files"], "SetCut can't read these files."],
  [["no such file", "does not exist", "not found"], "the files aren't where they were. Connect the drive, then try again."],
];

/**
 * One plain sentence for a failed import; the raw engine text belongs only in a Details disclosure.
 * An unmapped error says "Try again." only when `canRetry` (the card knows the paths to re-run).
 */
export function plainImportError(raw: string | null, canRetry = true): string {
  const low = (raw ?? "").toLowerCase();
  const hit = IMPORT_ERRORS.find(([needles]) => needles.some((n) => low.includes(n)));
  if (hit) return `Couldn't read the footage: ${hit[1]}`;
  return canRetry ? "Couldn't read the footage. Try again." : "Couldn't read the footage.";
}
