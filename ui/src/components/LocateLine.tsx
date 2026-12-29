import type { LocateSaid } from "../lib/missing";

/** What the last look found out, under the line that says what is missing: news, or why a file isn't the one. */
export function LocateLine({ line, className }: { line: LocateSaid["line"]; className?: string }) {
  if (!line) return null;
  return (
    <p key={line.text} className={["t-label muted locate-line", className].filter(Boolean).join(" ")} role={line.refused ? "alert" : "status"}>
      {line.text}
    </p>
  );
}
