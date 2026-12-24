import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import { describeError, jobErrorReason, plainImportError, plainJobError } from "./errors";

describe("describeError", () => {
  it("names the engine when it cannot be reached", () => {
    expect(describeError(new ApiError(0, "network", "Failed to fetch"), "x")).toBe(
      "Can't reach the engine. Start it with BoothSync.command, then try again.",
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
    expect(describeError(new ApiError(500, "boom", "disk full"), "x")).toBe("disk full");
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
      "Can't reach the engine. Start it with BoothSync.command, then try again.",
    );
  });
});

describe("plainJobError", () => {
  it("says what failed, short, naming the camera when it can", () => {
    expect(plainJobError("sync", "encoder busy", "GOPRO 2")).toBe("Couldn't sync GOPRO 2.");
    expect(plainJobError("proxy", null, "GOPRO 2")).toBe("Couldn't make GOPRO 2's preview.");
    expect(plainJobError("sync", "x")).toBe("Couldn't sync it.");
    expect(plainJobError("proxy", "x")).toBe("Couldn't make the preview.");
  });
});

describe("jobErrorReason", () => {
  it.each([
    ["[mov,mp4] moov atom not found", "The file looks cut short. It may not have finished copying from the card. Copy it again, then Try again, or remove this recording."],
    ["write failed: No space left on device", "The disk is full. Free some space, then Try again."],
    ["/Volumes/T7/x.MP4: No such file or directory", "The file isn't where it was. Connect its drive, then Try again."],
    ["path does not exist", "The file isn't where it was. Connect its drive, then Try again."],
    ["Invalid data found when processing input", "BoothSync can't read this file. Remove it, or convert it and add it again."],
    ["Could not find codec parameters", "BoothSync can't read this file. Remove it, or convert it and add it again."],
    ["unsupported codec hevc_foo", "BoothSync can't read this file. Remove it, or convert it and add it again."],
    ["No master audio set", "There's no master audio yet."],
    ["encoder busy", "Something went wrong. Try again; if it keeps failing, remove this recording."],
  ] as const)("%s", (raw, line) => {
    expect(jobErrorReason(raw)).toBe(line);
  });
  it("says something went wrong when there is no error text", () => {
    expect(jobErrorReason(null)).toBe("Something went wrong. Try again; if it keeps failing, remove this recording.");
  });
});

describe("plainImportError", () => {
  it.each([
    ["no media files found", "Couldn't read the footage: there are no video files there."],
    ["no readable media files: a.MP4: ffprobe exited 1", "Couldn't read the footage: BoothSync can't read these files."],
    ["[Errno 2] No such file or directory: '/Volumes/T7/x'", "Couldn't read the footage: the files aren't where they were. Connect their drive."],
    ["path does not exist", "Couldn't read the footage: the files aren't where they were. Connect their drive."],
    ["ffprobe exited 1", "Couldn't read the footage. Try again."],
    [null, "Couldn't read the footage. Try again."],
  ] as const)("%s", (raw, line) => {
    expect(plainImportError(raw)).toBe(line);
  });
  it("an unmapped error without known paths does not say Try again (the card says Add the files again)", () => {
    expect(plainImportError("ffprobe exited 1", false)).toBe("Couldn't read the footage.");
    // a missing tool is not a missing file
    expect(plainImportError("ffprobe not found", false)).toBe("Couldn't read the footage.");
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
