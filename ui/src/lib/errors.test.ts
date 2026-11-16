import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import { describeError } from "./errors";

describe("describeError", () => {
  it("names the engine when it cannot be reached", () => {
    expect(describeError(new ApiError(0, "network", "Failed to fetch"), "x")).toBe(
      "Can't reach the engine. Start it with SetCut.command, then retry.",
    );
  });
  it("maps known codes to plain copy", () => {
    expect(describeError(new ApiError(409, "folder_exists", ""), "x")).toBe(
      "That folder already has a SetCut project. Choose another.",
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
});
