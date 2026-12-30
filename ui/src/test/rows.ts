/**
 * `within` for a panel of summary rows (ui/Rows): a control in a closed row is reached as a person reaches it, by
 * pressing the row, and then asked for again. A row that can't be opened leaves the control unfound, so the test fails.
 */
import { fireEvent, waitFor, within as plainWithin, type BoundFunctions, type queries } from "@testing-library/react";

const closedRow = (el: Element, root: HTMLElement): HTMLElement | null => {
  let row: HTMLElement | null = null;
  // the outermost closed row first: a clip's Cuts, then a row in it
  for (let s = el.closest<HTMLElement>(".ui-sum"); s && root.ownerDocument.contains(s); s = s.parentElement?.closest<HTMLElement>(".ui-sum") ?? null)
    if (!s.hasAttribute("data-open")) row = s;
  return row;
};

export function within(root: HTMLElement): BoundFunctions<typeof queries> {
  const q = plainWithin(root);
  const open = (role: string, options: object = {}) => {
    for (let i = 0; i < 3 && !q.queryAllByRole(role, options).length; i++) {
      const el = q.queryAllByRole(role, { ...options, hidden: true }).find((x) => closedRow(x, root));
      const hit = el && closedRow(el, root)!.querySelector<HTMLElement>(".ui-sum-hit");
      if (!hit) return;
      fireEvent.click(hit);
    }
  };
  const byRole = (name: "getByRole" | "getAllByRole" | "queryByRole" | "queryAllByRole") => (role: string, options?: object) => {
    open(role, options);
    return (q[name] as (r: string, o?: object) => unknown)(role, options);
  };
  const findByRole = (role: string, options?: object) => waitFor(() => byRole("getByRole")(role, options));
  return { ...q, findByRole, getByRole: byRole("getByRole"), getAllByRole: byRole("getAllByRole"), queryByRole: byRole("queryByRole"), queryAllByRole: byRole("queryAllByRole") } as BoundFunctions<typeof queries>;
}
