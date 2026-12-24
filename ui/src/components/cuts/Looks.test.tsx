import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EditSettings } from "../../api/types";
import type { EditActions } from "../../lib/useEditActions";
import { LOOKS, Looks, lookOf, lookPatch } from "./Looks";

const base: EditSettings = { energy: 1, plan: "club", ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
const actions = () => ({ setCutFeature: vi.fn() }) as unknown as EditActions & { setCutFeature: ReturnType<typeof vi.fn> };

describe("Looks", () => {
  it("every look is told apart by what it sets, and a look's own patch reads back as that look", () => {
    for (const l of LOOKS) expect(lookOf({ ...base, ...lookPatch(l) })?.id).toBe(l.id);
    expect(new Set(LOOKS.map((l) => JSON.stringify(lookPatch(l)))).size).toBe(LOOKS.length);
  });

  it("the defaults are Club; a hand change is nobody's look", () => {
    expect(lookOf(base)?.id).toBe("club");
    expect(lookOf({ ...base, plan: "even" })).toBeNull();
    expect(lookOf({ ...base, role_rules: false })).toBeNull();
  });

  it("the lit tile is the current look; picking another sets it in one step with its name for undo", () => {
    const a = actions();
    render(<Looks settings={base} actions={a} disabled={false} />);
    expect(screen.getByRole("radio", { name: /^Club/ })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: /^Hype/ }));
    expect(a.setCutFeature).toHaveBeenCalledWith({ energy: 2, plan: "crowd", strobe: true, hero_drops: true, pace_from_energy: true, role_rules: true }, "Look: Hype.", "Change look to Hype");
    fireEvent.click(screen.getByRole("radio", { name: /^Club/ })); // already on: nothing to do
    expect(a.setCutFeature).toHaveBeenCalledTimes(1);
  });

  it("settings changed by hand light no tile and say so; arrow keys still pick", () => {
    const a = actions();
    render(<Looks settings={{ ...base, plan: "even" }} actions={a} disabled={false} />);
    expect(screen.getByText("Your own")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowRight" });
    expect(a.setCutFeature).toHaveBeenCalledWith(expect.objectContaining({ energy: 0.5 }), "Look: Smooth.", "Change look to Smooth");
  });

  it("disabled: nothing is sent", () => {
    const a = actions();
    render(<Looks settings={base} actions={a} disabled />);
    fireEvent.click(screen.getByRole("radio", { name: /^Hype/ }));
    expect(a.setCutFeature).not.toHaveBeenCalled();
  });
});
