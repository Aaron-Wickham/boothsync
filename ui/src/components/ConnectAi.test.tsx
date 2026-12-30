import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return { ...actual, subscribe: vi.fn(() => () => {}), aiApi: { get: vi.fn(), turn: vi.fn(), newKey: vi.fn(), steps: vi.fn(), move: vi.fn() } };
});

import { aiApi, ApiError, subscribe } from "../api/client";
import type { AiConnection, EngineEvent } from "../api/types";
import { EngineProvider } from "../lib/engine";
import { useSettingHistory } from "../lib/settingSteps";
import { useAiSteps } from "../lib/useAiSteps";
import { ConnectAi } from "./ConnectAi";

const ai = vi.mocked(aiApi);
const OFF: AiConnection = { on: false, key: null, apps: [], used_at: null };
const on = (key: string, used_at: number | null = null): AiConnection => ({
  on: true, key, used_at,
  apps: [
    { id: "claude", name: "Claude", how: "file", text: `{"key": "${key}"}`, where: "Settings, Developer, Edit Config", then: "Quit Claude and open it again." },
    { id: "claude-code", name: "Claude Code", how: "terminal", text: `claude mcp add ${key}`, where: "Terminal", then: "Start Claude Code again." },
  ],
});
const writeText = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(subscribe).mockReturnValue(() => {});
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});

describe("Connect an AI", () => {
  it("is off, and shows nothing to paste, until it is turned on", async () => {
    ai.get.mockResolvedValue(OFF);
    ai.turn.mockResolvedValue(on("k1"));
    render(<ConnectAi />);
    const sw = await screen.findByRole("switch", { name: "Let an AI work in BoothSync" });
    expect(sw).not.toBeChecked();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    fireEvent.click(sw);
    expect(await screen.findByRole("radio", { name: "Claude" })).toBeChecked();
    expect(ai.turn).toHaveBeenCalledWith(true);
    expect(screen.getByText("Not connected yet")).toBeInTheDocument();
  });

  it("copies the text with the key, and never shows the key", async () => {
    ai.get.mockResolvedValue(on("k1-secret", 12));
    const { container } = render(<ConnectAi />);
    fireEvent.click(await screen.findByRole("radio", { name: "Claude Code" }));
    expect(screen.getByText("Terminal")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy what to paste for Claude Code" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("claude mcp add k1-secret"));
    expect(await screen.findByText("Copied")).toBeInTheDocument();
    expect(container.innerHTML).not.toContain("k1-secret");
    expect(screen.getByText("Connected")).toBeInTheDocument();
  });

  it("asks before a new key", async () => {
    ai.get.mockResolvedValue(on("k1"));
    ai.newKey.mockResolvedValue(on("k2"));
    render(<ConnectAi />);
    fireEvent.click(await screen.findByRole("button", { name: "New key…" }));
    expect(ai.newKey).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Make a new key" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Copy what to paste for Claude" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('{"key": "k2"}'));
  });

  it("says when it can't be read or changed", async () => {
    ai.get.mockRejectedValueOnce(new Error("down")).mockResolvedValue(OFF);
    ai.turn.mockRejectedValue(new Error("no"));
    render(<ConnectAi />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    fireEvent.click(await screen.findByRole("switch"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't change that. Try again.");
    expect(screen.getByRole("switch")).not.toBeChecked();
  });
});

describe("an AI's changes in the Timeline's undo", () => {
  let send!: (e: EngineEvent) => void;
  const fail = vi.fn();
  const open = async () => {
    vi.mocked(subscribe).mockImplementation((cb) => {
      send = cb;
      return () => {};
    });
    const { result } = renderHook(
      () => {
        const h = useSettingHistory("p1", fail);
        useAiSteps("p1", h.change);
        return h;
      },
      { wrapper: EngineProvider },
    );
    await act(async () => {});
    return result;
  };
  const step = (n: number, label: string, undone = false, project_id = "p1"): EngineEvent => ({ type: "ai_step", project_id, n, label, undone });

  it("lists what was changed before the Timeline opened, then what comes, each once", async () => {
    ai.steps.mockResolvedValue([{ n: 1, label: "AI: cuts", undone: false }, { n: 2, label: "AI: light", undone: true }]);
    ai.move.mockResolvedValue({ n: 1, label: "AI: cuts", undone: true });
    const h = await open();
    expect(h.current.undoLabel).toBe("AI: cuts");
    await act(async () => send(step(3, "AI: motion")));
    await act(async () => send(step(4, "AI: other project", false, "p2")));
    expect(h.current.undoLabel).toBe("AI: motion");
    await act(async () => void (await h.current.undo()));
    expect(ai.move).toHaveBeenLastCalledWith("p1", 3, true);
    await act(async () => send(step(3, "AI: motion", true)));
    await act(async () => void (await h.current.redo()));
    expect(ai.move).toHaveBeenLastCalledWith("p1", 3, false);
    await act(async () => send(step(3, "AI: motion"))); // the engine tells of the redo too
    await act(async () => void (await h.current.undo()));
    expect(h.current.undoLabel).toBe("AI: cuts");
  });

  it("drops one the engine can't take back any more", async () => {
    ai.steps.mockResolvedValue([{ n: 1, label: "AI: cuts", undone: false }]);
    ai.move.mockRejectedValue(new ApiError(404, "step_gone", ""));
    const h = await open();
    await act(async () => void (await h.current.undo()));
    expect(fail).toHaveBeenCalledWith("undo", "AI: cuts", true);
    expect(h.current.undoLabel).toBeNull();
  });
});
