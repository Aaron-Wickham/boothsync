// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { job } from "../test/fixtures";
import { keepLostJobs, resetDismissedJobs, runAgain } from "./jobs";

vi.mock("../api/client", async (orig) => ({ ...(await orig<object>()), api: { retryJob: vi.fn(), processRecording: vi.fn() } }));
const { api } = await import("../api/client");

describe("jobs lost to an engine restart", () => {
  beforeEach(resetDismissedJobs);

  it("one that was under way stays, as failed; finished ones go with the old engine", () => {
    const before = [job("a", { kind: "proxy", target: "r1" }), job("b", { status: "done" }), job("c", { kind: "render", target: "full_set", status: "queued" })];
    const kept = keepLostJobs(before, []);
    expect(kept.map((j) => [j.id, j.status, j.error_code, j.retryable])).toEqual([
      ["a", "failed", "restarted", true],
      ["c", "failed", "restarted", false],
    ]);
    // and through the next reads, until it is dismissed or a newer job for the same thing takes its place
    expect(keepLostJobs(kept, [job("n")]).map((j) => j.id)).toEqual(["a", "c", "n"]);
  });

  it("the same list comes back when nothing was lost", () => {
    const fresh = [job("a", { status: "done" })];
    expect(keepLostJobs([job("a")], fresh)).toBe(fresh);
  });

  it("Try again asks for what its recording is missing; any other job is retried by its id", async () => {
    vi.mocked(api.processRecording).mockResolvedValue([job("n", { kind: "proxy", target: "r1" })]);
    vi.mocked(api.retryJob).mockResolvedValue(job("m"));
    const [lost] = keepLostJobs([job("a", { kind: "proxy", target: "r1" })], []);
    expect((await runAgain(lost)).map((j) => j.id)).toEqual(["n"]);
    expect(api.processRecording).toHaveBeenCalledWith("p1", "r1");
    expect((await runAgain(job("f", { status: "failed" }))).map((j) => j.id)).toEqual(["m"]);
    expect(api.retryJob).toHaveBeenCalledWith("f");
  });
});
