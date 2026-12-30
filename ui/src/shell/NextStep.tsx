import { createContext, useContext, useId } from "react";
import { createPortal } from "react-dom";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";

/** Where the app bar keeps the way forward. `undefined`: there is no app bar here (a screen on its own in a test), so the button shows in place. */
export const NextStepSlot = createContext<HTMLElement | null | undefined>(undefined);

interface Props {
  /** The next step's name: "Cuts". */
  name: string;
  onClick: () => void;
  /** Nothing else on the screen is more pressing: the button is the screen's white one. An off button is never white. */
  primary?: boolean;
  /** Why it is off, in a few words: the pill says it in place of its name, and it is its description. */
  reason?: string | null;
  disabled?: boolean;
}

/** The way forward: one pill at the app bar's right, in the same place on every step. The screen owns what it does. */
export function NextStepButton({ name, onClick, primary = false, reason, disabled = false }: Props) {
  const slot = useContext(NextStepSlot);
  const whyId = useId();
  if (slot === null) return null;
  const why = disabled ? reason : null;
  // off: the pill itself says why, in the bar's one line; its name stays "Next: Cuts" and the reason is its description
  const el = (
    <span className="next-pill">
      <Button variant={primary && !disabled ? "primary" : "secondary"} disabled={disabled} aria-label={why ? `Next: ${name}` : undefined} aria-describedby={why ? whyId : undefined} onClick={onClick}>
        {why ? (
          <span id={whyId} className="next-why">
            {why}
          </span>
        ) : (
          <>
            {`Next: ${name}`}
            <Icon name="chevronRight" />
          </>
        )}
      </Button>
    </span>
  );
  return slot ? createPortal(el, slot) : el;
}
