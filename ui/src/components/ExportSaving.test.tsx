import { act, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { api } from "../api/client";
import type { CarrySet, ExportItem, Project } from "../api/types";
import type { Exports } from "../lib/useExports";
import { ExportSaving } from "./ExportSaving";

const item = (more: Partial<ExportItem> = {}) => ({ id: "v", project_id: "b", clip_id: null, label: null, file: "Browny.mp4", bytes: 10, status: "done", job: null, ...more }) as ExportItem;
const set = (id: string, exported: boolean) => ({ id, name: id, order: 0, offline: false, has_cuts: exported, exported, thumb_key: null }) satisfies CarrySet;
const project = (from_event?: object) => ({ id: "b", name: "Browny", from_event }) as unknown as Project;

async function shown(p: Project, items: ExportItem[]) {
  await act(async () => void render(<ExportSaving project={p} exports={{ paused: false, items, jobs: [], apply: vi.fn() } as unknown as Exports} items={items} clips={[]} picture={() => null} onLeave={vi.fn()} disabled={false} />));
}
const offer = () => screen.queryByRole("button", { name: "Use on other sets…" });

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(api, "getCarry").mockResolvedValue({ sets: [set("m", false), set("c", false), set("w", true)], undo: null });
});

test("once the full video is saved, the sets that aren't finished can start with its settings", async () => {
  await shown(project({ event_id: "ev" }), [item()]);
  expect(screen.getByText("2 more sets from this event")).toBeInTheDocument();
  expect(offer()).toHaveClass("primary");
  expect(screen.getByRole("button", { name: "Save something else" })).not.toHaveClass("primary"); // one white button
});

test("not for clips alone, a save still going, a night that is finished or a set of its own", async () => {
  await shown(project({ event_id: "ev" }), [item({ clip_id: "k", label: "Drop 1" })]);
  await shown(project({ event_id: "ev" }), [item(), item({ id: "w", clip_id: "k", label: "Drop 1", status: "waiting" })]);
  await shown(project(), [item()]);
  expect(api.getCarry).not.toHaveBeenCalled();
  vi.mocked(api.getCarry).mockResolvedValue({ sets: [set("w", true)], undo: null });
  await shown(project({ event_id: "ev" }), [item()]);
  expect(offer()).toBeNull();
});
