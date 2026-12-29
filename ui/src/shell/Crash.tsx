import { Component, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { desktop } from "../lib/desktop";
import { Button } from "../ui/Button";

const COPIED_MS = 2000;

interface ScreenProps {
  /** what broke, for Details: "Drops: Cannot read …" */
  why: string;
  /** the whole window, app bar and all, not one screen under it */
  whole?: boolean;
  /** where Reload goes; without it, this same address */
  from?: string;
  /** the app's Settings window has no projects to go back to */
  home?: boolean;
}

/** Shown in place of a screen (or the whole window) that broke. It reads nothing from the app: that may be what broke. */
export function CrashScreen({ why, whole, from, home = true }: ScreenProps) {
  const [version, setVersion] = useState<string | null>(null);
  const [said, setSaid] = useState<"" | "Copied" | "Couldn't copy">("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    void desktop()?.version().then(setVersion, () => {});
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
  const details = version ? `${why}\nBoothSync ${version}` : why;
  const say = (s: "Copied" | "Couldn't copy") => {
    setSaid(s);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setSaid(""), COPIED_MS);
  };
  const copy = () => void (navigator.clipboard?.writeText(details) ?? Promise.reject(new Error("no clipboard"))).then(() => say("Copied"), () => say("Couldn't copy"));
  return (
    <div className="crash">
      <div role="alert" className="crash-said">
        <h1 className="t-display">{whole ? "BoothSync stopped working" : "This screen stopped working"}</h1>
        <p className="muted">Your project and recordings are safe.</p>
      </div>
      <div className="crash-buttons">
        <Button variant="primary" onClick={() => (from ? window.location.assign(from) : window.location.reload())}>
          Reload
        </Button>
        {/* a full load, not a link: whatever broke starts afresh */}
        {home && <Button onClick={() => window.location.assign("/")}>Back to projects</Button>}
      </div>
      <details className="reason-why crash-details">
        <summary>Details</summary>
        <pre className="mono">{details}</pre>
        <Button onClick={copy}>{said || "Copy details"}</Button>
        <span className="sr-only" role="status">
          {said}
        </span>
      </details>
    </div>
  );
}

interface BoundaryProps {
  /** the screen's name, first in Details */
  where?: string;
  whole?: boolean;
  home?: boolean;
  /** going somewhere else (a step in the app bar) tries again */
  resetKey?: string;
  children: ReactNode;
}

/** Catches a screen that throws while it draws and shows CrashScreen in its place. */
export class CrashBoundary extends Component<BoundaryProps, { why: string | null; at?: string }> {
  state: { why: string | null; at?: string } = { why: null, at: this.props.resetKey };

  static getDerivedStateFromError(e: unknown) {
    return { why: e instanceof Error && e.message ? e.message : String(e) };
  }

  static getDerivedStateFromProps(props: BoundaryProps, state: { at?: string }) {
    return props.resetKey === state.at ? null : { why: null, at: props.resetKey };
  }

  componentDidCatch(e: unknown, info: ErrorInfo) {
    console.error(`BoothSync: ${this.props.where ?? "the window"} broke`, e, info.componentStack ?? "");
  }

  render() {
    const { where, whole, home, children } = this.props;
    const { why } = this.state;
    if (why === null) return children;
    return <CrashScreen why={where ? `${where}: ${why}` : why} whole={whole} home={home} />;
  }
}

/** An address inside BoothSync, or its projects: the query is anyone's to write. */
export function ownPath(raw: string | null): string {
  if (!raw?.startsWith("/")) return "/";
  const url = new URL(raw, window.location.origin);
  return url.origin === window.location.origin && url.pathname !== "/stopped" ? url.pathname + url.search : "/";
}

/** /stopped: where the desktop app puts a window whose page died (desktop/src/crash.js), with where it was and why. */
export function StoppedPage() {
  const q = new URLSearchParams(useLocation().search);
  const from = ownPath(q.get("from"));
  return (
    <main>
      <CrashScreen whole why={q.get("why") || "The window closed by itself"} from={from} home={!(desktop() && from === "/settings")} />
    </main>
  );
}
