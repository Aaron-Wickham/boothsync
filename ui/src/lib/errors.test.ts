// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import { describeError, jobErrorReason, plainDetail, plainImportError, plainJobError } from "./errors";

describe("describeError", () => {
  it("names the engine when it cannot be reached", () => {
    expect(describeError(new ApiError(0, "network", "Failed to fetch"), "x")).toBe(
      "BoothSync isn't responding. Quit and reopen it, then try again.",
    );
  });
  it("maps known codes to plain copy", () => {
    expect(describeError(new ApiError(409, "folder_exists", ""), "x")).toBe(
      "That folder already has a BoothSync project. Choose another.",
    );
    expect(describeError(new ApiError(409, "not_retryable", ""), "x")).toBe("That job can't be retried.");
    expect(describeError(new ApiError(404, "project_offline", ""), "x")).toBe(
      "Project folder is offline. Connect its drive, then try again.",
    );
  });
  it("uses the engine detail, else the fallback; never a raw code or exception", () => {
    expect(describeError(new ApiError(500, "boom", "disk full"), "x")).toBe("x");
    expect(describeError(new ApiError(409, "boom", "Pick a camera first."), "x")).toBe("Pick a camera first.");
    expect(describeError(new ApiError(500, "http_500", ""), "Couldn't create the project.")).toBe("Couldn't create the project.");
    expect(describeError(new TypeError("Failed to fetch"), "Couldn't do it.")).toBe("Couldn't do it.");
  });
  it("plainOnly: an unknown code shows the fallback, never the engine detail; known codes and a lost engine still win", () => {
    const plain = { plainOnly: true };
    expect(describeError(new ApiError(500, "boom", "Traceback: disk full"), "Couldn't remove the recording. Try again.", plain)).toBe(
      "Couldn't remove the recording. Try again.",
    );
    expect(describeError(new ApiError(404, "project_offline", ""), "x", plain)).toBe("Project folder is offline. Connect its drive, then try again.");
    expect(describeError(new ApiError(0, "network", "Failed to fetch"), "x", plain)).toBe(
      "BoothSync isn't responding. Quit and reopen it, then try again.",
    );
  });
});

describe("plainDetail", () => {
  it("is the engine's sentence for people, never raw text", () => {
    expect(plainDetail(new ApiError(409, "x", "Wait for the music analysis to finish, then add the track files."))).toBe("Wait for the music analysis to finish, then add the track files.");
    expect(plainDetail(new ApiError(500, "x", "[Errno 28] No space left on device"))).toBeFalsy();
    expect(plainDetail(new TypeError("undefined is not a function"))).toBeFalsy();
  });
});

describe("plainJobError", () => {
  it("says what failed, short, naming the camera when it can", () => {
    expect(plainJobError("sync", "GOPRO 2")).toBe("Couldn't sync GOPRO 2.");
    expect(plainJobError("proxy", "GOPRO 2")).toBe("Couldn't make GOPRO 2's preview.");
    expect(plainJobError("sync")).toBe("Couldn't sync it.");
    expect(plainJobError("proxy")).toBe("Couldn't make the preview.");
  });
});

describe("jobErrorReason", () => {
  const raw = "FFmpegError: x";
  it.each([
    ["cut_short", "The file looks cut short. It may not have finished copying from the card. Copy it again, then Try again."],
    ["disk_full", "The disk is full. Free some space, then Try again."],
    ["file_missing", "A file isn't where it was. Connect its drive, then Try again."],
    ["unreadable", "BoothSync can't read this file. Remove it, or convert it and add it again."],
    ["ffmpeg_failed", "Reading or making the video stopped partway. Try again."],
    ["no_music", "There's no music yet. Add it on Import, then Try again."],
    ["closing", "BoothSync closed before this was done. Try again."],
    ["restarted", "BoothSync restarted before this was done. Try again."],
    [null, "BoothSync couldn't finish this. Try again."],
    [undefined, "BoothSync couldn't finish this. Try again."],
  ] as const)("%s", (error_code, line) => {
    expect(jobErrorReason({ error: raw, error_code, retryable: true })).toBe(line);
  });
  it("never says Try again where there is no such button", () => {
    expect(jobErrorReason({ error: raw, error_code: "disk_full" })).toBe("The disk is full. Free some space, then start it again.");
    expect(jobErrorReason({ error: raw, error_code: null })).toBe("BoothSync couldn't finish this. Start it again.");
  });
  it("shows words the engine wrote for the user, without the error's name", () => {
    expect(jobErrorReason({ error: "HistoryError: That CSV has no tracks.", error_code: "said" })).toBe("That CSV has no tracks.");
  });
});

describe("plainImportError", () => {
  it.each([
    ["no_media", "Couldn't read the footage: there are no video files there."],
    ["unreadable", "Couldn't read the footage: BoothSync can't read these files."],
    ["file_missing", "Couldn't read the footage: the files aren't where they were. Connect their drive."],
    ["ffmpeg_failed", "Couldn't read the footage. Try again."],
    [null, "Couldn't read the footage. Try again."],
  ] as const)("%s", (error_code, line) => {
    expect(plainImportError({ error_code })).toBe(line);
  });
  it("an unmapped error without known paths does not say Try again (the card says Add the files again)", () => {
    expect(plainImportError({ error_code: null }, false)).toBe("Couldn't read the footage.");
  });
});

describe("timeouts (U6)", () => {
  it("a change that ran out of time says it wasn't saved; a read says it didn't load", async () => {
    const { ApiError } = await import("../api/client");
    const { describeError, CHANGE_TIMEOUT_COPY, READ_TIMEOUT_COPY, ENGINE_LOST_COPY } = await import("./errors");
    expect(describeError(new ApiError(0, "timeout", "change"), "Couldn't save.")).toBe(CHANGE_TIMEOUT_COPY);
    expect(describeError(new ApiError(0, "timeout", "read"), "Couldn't load.")).toBe(READ_TIMEOUT_COPY);
    expect(CHANGE_TIMEOUT_COPY).toMatch(/wasn't saved/);
    expect(describeError(new ApiError(0, "network", "x"), "Couldn't save.")).toBe(ENGINE_LOST_COPY);
  });
});
