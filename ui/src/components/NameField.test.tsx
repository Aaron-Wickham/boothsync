import { screen } from "@testing-library/react";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, expect, it, vi } from "vitest";
import { NameField } from "./NameField";

const place = document.createElement("div");
afterEach(() => {
  place.remove();
  vi.unstubAllGlobals();
});

it("keeps what is typed the moment it appears", async () => {
  document.body.append(place);
  const root = createRoot(place);
  const onSave = vi.fn();
  const effects = vi.fn();
  const After = ({ n }: { n: number }) => {
    useEffect(() => effects(n), [n]);
    return null;
  };
  const drawn = (n: number) => (
    <>
      <NameField name={null} placeholder="Song 2" ariaLabel="Name of it" onSave={onSave} />
      <After n={n} />
    </>
  );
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
    root.render(drawn(1));
  });
  // once the effects of a second drawing have run, whatever the first one's changed is on screen
  await vi.waitFor(() => expect(effects).toHaveBeenCalledWith(1));
  root.render(drawn(2));
  await vi.waitFor(() => expect(effects).toHaveBeenCalledWith(2));
  expect(screen.getByRole("textbox", { name: "Name of it" })).toHaveValue("Closer");
  flushSync(() => root.unmount());
  expect(onSave).toHaveBeenCalledWith("Closer");
});
