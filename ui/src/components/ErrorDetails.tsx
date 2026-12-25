import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/Button";

const COPIED_MS = 2000;

interface Props {
  raw: string | null;
  /** Why it failed, in plain words, where the line above only says what did. */
  why?: string;
}

/** The engine's raw words about a failure, closed until asked for, with Copy: for a bug report, never the message itself. */
export default function ErrorDetails({ raw, why }: Props) {
  const [said, setSaid] = useState<"" | "Copied" | "Couldn't copy">("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const say = (s: "Copied" | "Couldn't copy") => {
    setSaid(s);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setSaid(""), COPIED_MS);
  };
  return (
    <details className="reason-why warn-more error-details">
      <summary>Details</summary>
      {why && <p>{why}</p>}
      {raw && (
        <>
          <pre className="mono">{raw}</pre>
          <Button
            size="sm"
            aria-label="Copy the details"
            onClick={() => void (navigator.clipboard?.writeText(raw) ?? Promise.reject(new Error("no clipboard"))).then(() => say("Copied"), () => say("Couldn't copy"))}
          >
            {said || "Copy"}
          </Button>
        </>
      )}
      <span className="sr-only" role="status">
        {said}
      </span>
    </details>
  );
}
