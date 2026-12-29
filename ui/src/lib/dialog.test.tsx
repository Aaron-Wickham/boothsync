import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { Section } from "../ui/Section";
import { Segmented } from "../ui/Segmented";
import { useDialogFocus } from "./dialog";

function Trap({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref);
  return <div ref={ref}>{children}</div>;
}
const page = (inside: ReactNode) =>
  render(
    <>
      <Trap>{inside}</Trap>
      <button>Behind</button>
    </>,
  );
const button = (name: string) => screen.getByRole("button", { name });

describe("useDialogFocus", () => {
  it("what a closed section holds is not a stop: Tab goes round from its title", async () => {
    page(
      <>
        <button>Done</button>
        <Section title="Advanced" collapsible defaultOpen={false}>
          <button>Inside</button>
        </Section>
      </>,
    );
    expect(button("Done")).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(button("Advanced")).toHaveFocus();
    await userEvent.tab();
    expect(button("Done")).toHaveFocus();
  });

  it("nor is what a closed <details> holds, but its title is", async () => {
    page(
      <>
        <button>Done</button>
        <details>
          <summary>Details</summary>
          <button>Copy</button>
        </details>
      </>,
    );
    await userEvent.tab({ shift: true });
    expect(screen.getByText("Details")).toHaveFocus();
    await userEvent.tab();
    expect(button("Done")).toHaveFocus();
  });

  it("a segment that isn't chosen is not a stop", async () => {
    page(
      <>
        <button>Done</button>
        <Segmented label="Pick" value="a" onChange={() => {}} options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} />
      </>,
    );
    await userEvent.tab({ shift: true });
    expect(screen.getByRole("radio", { name: "A" })).toHaveFocus();
    await userEvent.tab();
    expect(button("Done")).toHaveFocus();
  });
});
