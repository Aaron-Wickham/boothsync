/**
 * Settings › Connect an AI: lets an AI app on this Mac work in BoothSync, off until it is turned on. Pick the app, copy
 * what to paste, and see when it has connected. The key is hidden on screen (people share screens); Copy has the real one.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { aiApi } from "../api/client";
import type { AiConnection } from "../api/types";
import { useEngineLost } from "../lib/engine";
import { describeError } from "../lib/errors";
import { Button } from "../ui/Button";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { Segmented } from "../ui/Segmented";
import { StatusDot } from "../ui/StatusDot";
import { Switch } from "../ui/Switch";
import ConfirmDialog from "./ConfirmDialog";

const LOOK_AGAIN_MS = 5000;
const COPIED_MS = 2000;

export function ConnectAi() {
  const lost = useEngineLost();
  const [v, setV] = useState<AiConnection | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [app, setApp] = useState("claude");
  const [copied, setCopied] = useState<string | null>(null);
  const [askKey, setAskKey] = useState(false);
  /** a look that began before a change must not put the old state back */
  const turn = useRef(0);

  const read = useCallback(() => {
    const mine = turn.current;
    setFailed(false);
    aiApi.get().then(
      (now) => mine === turn.current && setV(now),
      () => setFailed(true),
    );
  }, []);
  useEffect(() => {
    if (!lost) read();
  }, [lost, read]);
  // on, and nothing has connected yet: look again now and then, so the row says when it has
  const waiting = !!v?.on && v.used_at === null && !lost;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(read, LOOK_AGAIN_MS);
    return () => window.clearInterval(timer);
  }, [waiting, read]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function run(work: () => Promise<AiConnection>, fallback: string) {
    turn.current++;
    setBusy(true);
    setError(null);
    try {
      setV(await work());
    } catch (e) {
      setError(describeError(e, fallback));
    } finally {
      turn.current++;
      setBusy(false);
    }
  }

  const one = v?.apps.find((x) => x.id === app) ?? v?.apps[0];
  const copy = async () => {
    if (!one) return;
    setError(null);
    try {
      await navigator.clipboard.writeText(one.text);
      setCopied(one.id);
    } catch {
      setError("Couldn't copy. Try again.");
    }
  };

  return (
    <Section title="Connect an AI">
      <Row label="AI apps" aligned className="settings-row">
        {v ? (
          <>
            <span className="grow">
              <Switch
                label="Let an AI work in BoothSync"
                title="An AI app on this Mac can set up projects, cut, color and save videos. It can't delete a project or change a recording."
                checked={v.on}
                disabled={busy || lost}
                onChange={() => void run(() => aiApi.turn(!v.on), "Couldn't change that. Try again.")}
              />
            </span>
            {v.on && (
              <span className="settings-state" role="status">
                <StatusDot kind={v.used_at === null ? "idle" : "ok"} />
                {v.used_at === null ? "Not connected yet" : "Connected"}
              </span>
            )}
          </>
        ) : failed ? (
          <>
            <span className="grow settings-state" role="alert">
              <StatusDot kind="failed" />
              Couldn't reach BoothSync's engine
            </span>
            <Button onClick={read}>Try again</Button>
          </>
        ) : (
          <span className="grow muted">Checking…</span>
        )}
      </Row>
      {v?.on && one && (
        <>
          <Row label="Your AI" aligned className="settings-row">
            <Segmented label="Your AI" value={one.id} onChange={setApp} options={v.apps.map((x) => ({ value: x.id, label: x.name }))} />
          </Row>
          <Row label={one.how === "terminal" ? "Paste in" : "Paste into"} aligned className="settings-row">
            <span className="grow ai-where">{one.where}</span>
            <Button aria-label={`Copy what to paste for ${one.name}`} onClick={() => void copy()}>
              {copied === one.id ? "Copied" : "Copy"}
            </Button>
          </Row>
          <pre className="t-data setup-line ai-paste" aria-label={`What to paste for ${one.name}, with the key hidden`}>
            {v.key ? one.text.split(v.key).join("••••••••") : one.text}
          </pre>
          <Row label="Then" aligned className="settings-row">
            <span className="grow">{one.then}</span>
          </Row>
          <Row label="Key" aligned className="settings-row">
            <span className="grow muted">Works on this Mac only</span>
            <Button variant="ghost" disabled={busy || lost} onClick={() => setAskKey(true)}>
              New key…
            </Button>
          </Row>
          <p className="t-caption music-note">What the AI looks at, pictures from your set included, goes to the company that makes it.</p>
        </>
      )}
      {askKey && (
        <ConfirmDialog
          title="Make a new key?"
          confirmLabel="Make a new key"
          busyLabel="Making…"
          busy={busy}
          onConfirm={() => void run(aiApi.newKey, "Couldn't make a new key. Try again.").then(() => setAskKey(false))}
          onCancel={() => setAskKey(false)}
        >
          Every AI app you connected stops working until you paste the new text into it.
        </ConfirmDialog>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </Section>
  );
}
