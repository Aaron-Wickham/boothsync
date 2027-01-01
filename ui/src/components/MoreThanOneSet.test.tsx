import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../api/client";
import type { Project } from "../api/types";
import MoreThanOneSet, { mayHoldSets } from "./MoreThanOneSet";

const project = (duration_s: number, over: Partial<Project> = {}) => ({ id: "p1", master_audio: { duration_s }, ...over }) as Project;
const onChanged = vi.fn(async () => {});
const show = () =>
  render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<MoreThanOneSet project={project(16330)} primary disabled={false} onChanged={onChanged} />} />
        <Route path="/p/p1/sets" element={<div>the sets step</div>} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.restoreAllMocks();
  onChanged.mockClear();
});

describe("Is there more than one set in here?", () => {
  it("is asked of one set with more than 2 h 30 min of music, never of an event, its sets, or once answered", () => {
    expect(mayHoldSets(project(9000))).toBe(false);
    expect(mayHoldSets(project(9000.5))).toBe(true);
    expect(mayHoldSets(project(16330, { event: { sets: [] } }))).toBe(false);
    expect(mayHoldSets(project(16330, { from_event: {} as Project["from_event"] }))).toBe(false);
    expect(mayHoldSets(project(16330, { one_set: true }))).toBe(false);
    expect(mayHoldSets({ id: "p1", master_audio: null } as Project)).toBe(false);
  });

  it("says how long the music is; Split into sets makes it an event and opens Sets", async () => {
    const make = vi.spyOn(api, "makeEvent").mockResolvedValue({} as never);
    show();
    expect(screen.getByText("The music is 4:32:10 long")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Split into sets" }));
    expect(make).toHaveBeenCalledWith("p1", false);
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText("the sets step")).toBeInTheDocument();
  });

  it("asks first when there are cuts, and goes on only with a yes", async () => {
    const make = vi.spyOn(api, "makeEvent").mockRejectedValueOnce(new ApiError(409, "has_edits", "")).mockResolvedValue({} as never);
    show();
    await userEvent.click(screen.getByRole("button", { name: "Split into sets" }));
    const dialog = await screen.findByRole("dialog", { name: "Split this into sets?" });
    expect(make).toHaveBeenCalledTimes(1);
    await userEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Split into sets")!);
    expect(make).toHaveBeenLastCalledWith("p1", true);
  });

  it("It's one set is kept; when it can't be, it says so and can be pressed again", async () => {
    const one = vi.spyOn(api, "itIsOneSet").mockRejectedValueOnce(new ApiError(500, "internal", "x")).mockResolvedValue({ ok: true });
    show();
    const button = screen.getByRole("button", { name: "It's one set" });
    await userEvent.click(button);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
    await userEvent.click(button);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(one).toHaveBeenCalledTimes(2);
  });
});
