import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { Job } from "../api/types";
import JobProgress from "./JobProgress";

it("a failed job says why in plain words; the engine's own error is not on screen", () => {
  const job: Job = { id: "j1", kind: "proxy", project_id: "p1", target: "r1", status: "failed", progress: 0.4, message: "", error: "CalledProcessError: ffmpeg exited 1", error_code: "disk_full", retryable: true };
  render(<JobProgress job={job} />);
  expect(screen.queryByText(/CalledProcessError/)).toBeNull();
  expect(screen.getByText(/Try again|try again/)).toBeInTheDocument();
});
