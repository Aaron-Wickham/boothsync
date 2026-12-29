import { act } from "@testing-library/react";

/**
 * For "nothing was sent": lets everything a key or a press sets off without a timer happen (its handler, the queue of
 * promises behind it, the render after), so a request it makes has been made. Not a wait: it takes no time.
 */
export const quiet = () =>
  act(async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve();
  });
