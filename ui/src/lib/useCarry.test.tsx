import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { api, ApiError } from "../api/client";
import type { CarrySet, CarryView, Project } from "../api/types";
import { ToastProvider } from "../ui/Toast";
import { useCarry } from "./useCarry";

const set = (id: string, name: string, more: Partial<CarrySet> = {}): CarrySet => ({ id, name, order: 1, offline: false, has_cuts: false, exported: false, thumb_key: null, ...more });
const SETS = [set("m", "Marisol", { has_cuts: true }), set("c", "Closer"), set("w", "Warmup", { exported: true, has_cuts: true }), set("x", "Away", { offline: true })];
const PROJECT = { id: "b", name: "Browny", from_event: { event_id: "ev" } } as unknown as Project;

function Harness({ project = PROJECT }: { project?: Project }) {
  const carry = useCarry(project);
  return (
    <>
      <button onClick={() => void carry.load()}>load</button>
      <button onClick={carry.open}>open</button>
      <button onClick={carry.undoHere}>undo here</button>
      <span>{`used ${carry.used}`}</span>
      {carry.dialog}
    </>
  );
}

const view: CarryView = { sets: SETS, undo: null };
beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(api, "getCarry").mockResolvedValue(view);
});

async function opened() {
  render(
    <ToastProvider>
      <Harness />
    </ToastProvider>,
  );
  await act(async () => fireEvent.click(screen.getByText("load")));
  fireEvent.click(screen.getByText("open"));
  return screen.getByRole("dialog", { name: "Use these settings on other sets" });
}

test("everything is on but a finished set, and one that is away can't be picked", async () => {
  const d = within(await opened());
  expect(d.getByRole("button", { name: "Marisol" })).toHaveAttribute("aria-pressed", "true");
  expect(d.getByRole("button", { name: "Marisol" })).toHaveAccessibleDescription("Has cuts. They stay.");
  expect(d.getByRole("button", { name: "Closer" })).toHaveAccessibleDescription("No cuts yet");
  expect(d.getByRole("button", { name: "Warmup" })).toHaveAttribute("aria-pressed", "false");
  expect(d.getByRole("button", { name: "Away" })).toBeDisabled();
  for (const s of d.getAllByRole("switch")) expect(s).toBeChecked();
  expect(d.getByRole("button", { name: "Apply to 2 sets" })).toBeEnabled();
});

test("what is switched off isn't sent, and nothing at all can't be", async () => {
  const carry = vi.spyOn(api, "carry").mockResolvedValue({ done: [{ id: "c", name: "Closer", kept_cuts: false }], failed: [] });
  const d = within(await opened());
  fireEvent.click(d.getByRole("button", { name: "Marisol" }));
  for (const s of d.getAllByRole("switch")) fireEvent.click(s);
  expect(d.getByRole("button", { name: "Pick a setting" })).toBeDisabled();
  fireEvent.click(d.getByRole("switch", { name: "Color" }));
  fireEvent.click(d.getByRole("switch", { name: "Cameras" }));
  await act(async () => fireEvent.click(d.getByRole("button", { name: "Apply to 1 set" })));
  expect(carry).toHaveBeenCalledWith("b", ["c"], ["color", "cameras"]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("used 1")).toBeInTheDocument();
});

test("it says what it did, re-cuts what kept its cuts, and one Undo takes it off every set", async () => {
  vi.spyOn(api, "carry").mockResolvedValue({
    done: [{ id: "m", name: "Marisol", kept_cuts: true }, { id: "c", name: "Closer", kept_cuts: false }],
    failed: [{ id: "x", name: "Away", detail: "Its drive isn't connected." }],
  });
  let recutDone = () => {};
  const recut = vi.spyOn(api, "recutCarried").mockReturnValue(new Promise((r) => (recutDone = () => r({ ok: true }))));
  const undo = vi.spyOn(api, "undoCarry").mockImplementation((id) => (id === "m" ? Promise.reject(new ApiError(409, "changed_since", "changed_since")) : Promise.resolve({ ok: true })));
  const d = within(await opened());
  await act(async () => fireEvent.click(d.getByRole("button", { name: "Apply to 2 sets" })));
  expect(screen.getByText("Browny's settings are on 2 sets")).toBeInTheDocument();
  expect(screen.getByText("Away wasn't changed. Its drive isn't connected.")).toBeInTheDocument();
  expect(screen.getByText("Marisol kept its cuts")).toBeInTheDocument();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Re-cut" })));
  expect(recut.mock.calls).toEqual([["m"]]);
  expect(screen.getByText("Re-cutting 1 set…")).toBeInTheDocument();
  await act(async () => recutDone());
  expect(screen.queryByText("Re-cutting 1 set…")).toBeNull();
  expect(screen.getByText("1 set re-cut")).toBeInTheDocument();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));
  expect(undo.mock.calls.map((c) => c[0])).toEqual(["m", "c"]);
  expect(screen.getByText("Browny's settings are off 1 set")).toBeInTheDocument();
  expect(screen.getByText("Marisol was changed since. Undo it from its own menu.")).toBeInTheDocument();
});

test("a refusal stays in the dialog", async () => {
  vi.spyOn(api, "carry").mockRejectedValue(new Error("no"));
  const d = within(await opened());
  await act(async () => fireEvent.click(d.getByRole("button", { name: "Apply to 2 sets" })));
  expect(d.getByRole("alert")).toBeInTheDocument();
  expect(d.getByRole("button", { name: "Apply to 2 sets" })).toBeEnabled();
});

test("undo in the set itself asks when something was changed since", async () => {
  const undo = vi.spyOn(api, "undoCarry").mockImplementation((_id, sure) => (sure ? Promise.resolve({ ok: true }) : Promise.reject(new ApiError(409, "changed_since", "changed_since"))));
  render(
    <ToastProvider>
      <Harness />
    </ToastProvider>,
  );
  await act(async () => fireEvent.click(screen.getByText("undo here")));
  const d = screen.getByRole("dialog", { name: "Undo the copied settings?" });
  await act(async () => fireEvent.click(within(d).getByRole("button", { name: "Undo settings" })));
  expect(undo.mock.calls).toEqual([["b", false], ["b", true]]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Settings are back as they were")).toBeInTheDocument();
});

test("other sets that can't be looked up are said once, with another try", async () => {
  vi.mocked(api.getCarry).mockRejectedValue(new Error("no"));
  render(
    <ToastProvider>
      <Harness />
    </ToastProvider>,
  );
  await act(async () => fireEvent.click(screen.getByText("load")));
  await act(async () => fireEvent.click(screen.getByText("load")));
  expect(screen.getAllByText("Couldn't look up this event's other sets.")).toHaveLength(1);
  vi.mocked(api.getCarry).mockResolvedValue(view);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
  fireEvent.click(screen.getByText("open"));
  expect(screen.getByRole("dialog")).toBeInTheDocument();
});

test("a set of its own asks for nothing", async () => {
  render(<Harness project={{ ...PROJECT, from_event: undefined }} />);
  await act(async () => fireEvent.click(screen.getByText("load")));
  expect(api.getCarry).not.toHaveBeenCalled();
});
