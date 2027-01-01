import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { EVENT_STEP_PATHS, STEP_PATHS } from "../lib/steps";
import { Icon, type IconName } from "./Icon";

it("every step, a set's and an event's, has its icon: the Projects home draws them by the step's name", () => {
  for (const step of new Set([...STEP_PATHS, ...EVENT_STEP_PATHS])) {
    const { container, unmount } = render(<Icon name={step as IconName} />);
    expect(container.querySelector("svg"), step).not.toBeNull();
    unmount();
  }
});
