import { screen } from "@testing-library/react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, expect, it, vi } from "vitest";
import { NameField } from "./NameField";

const place = document.createElement("div");
afterEach(() => place.remove());

it("keeps what is typed the moment it appears", async () => {
  document.body.append(place);
  const root = createRoot(place);
  const onSave = vi.fn();
  // drawn, with its effects still to come, as on a busy Mac
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  await new Promise<void>((typed) => {
    new MutationObserver((_, o) => {
      o.disconnect();
      const field = screen.getByRole("textbox", { name: "Name of it" });
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Closer");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      typed();
    }).observe(place, { childList: true, subtree: true });
    root.render(<NameField name={null} placeholder="Song 2" ariaLabel="Name of it" onSave={onSave} />);
  });
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.getByRole("textbox", { name: "Name of it" })).toHaveValue("Closer");
  vi.unstubAllGlobals();
  flushSync(() => root.unmount());
  expect(onSave).toHaveBeenCalledWith("Closer");
});
