import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { Job } from "../api/types";
import { job } from "../test/fixtures";
import JobProgress from "./JobProgress";

it("a failed job says why in plain words; the engine's own error is not on screen", () => {
  const failed: Job = { id: "j1", kind: "proxy", project_id: "p1", target: "r1", status: "failed", progress: 0.4, message: "", error: "CalledProcessError: ffmpeg exited 1", error_code: "disk_full", retryable: true };
  render(<JobProgress job={failed} />);
  expect(screen.queryByText(/CalledProcessError/)).toBeNull();
  expect(screen.getByText(/Try again|try again/)).toBeInTheDocument();
});

it("a job still running never reads 100%", () => {
  const { rerender } = render(<JobProgress job={job("j", { status: "running", progress: 0.996 })} minutes={0} />);
  expect(screen.getByText(/^99%, /)).toBeInTheDocument();
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "99");
  rerender(<JobProgress job={job("j", { status: "done", progress: 1 })} />);
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
});
