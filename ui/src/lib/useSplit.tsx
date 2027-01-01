import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, ApiError } from "../api/client";
import ConfirmDialog from "../components/ConfirmDialog";
import { describeError } from "./errors";

/**
 * Split into sets: one project becomes a whole event, and its Sets step opens. A project with cuts or clips is asked
 * about first (`onAsk`, then `dialog`). `onChanged` reads the project again: its new kind brings its steps (ProjectShell).
 */
export function useSplit(projectId: string, onChanged: () => Promise<unknown> | void, onAsk?: () => void) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function split(sure = false) {
    setBusy(true);
    setError(null);
    try {
      await api.makeEvent(projectId, sure);
      setAsking(false);
      await onChanged();
      navigate(`/p/${projectId}/sets`);
    } catch (e) {
      if (e instanceof ApiError && e.code === "has_edits") {
        onAsk?.();
        setAsking(true);
      } else setError(describeError(e, "Couldn't split it. Try again."));
    } finally {
      setBusy(false);
    }
  }
  const dialog = asking && (
    <ConfirmDialog title="Split this into sets?" confirmLabel="Split into sets" tone="default" busy={busy} busyLabel="Splitting…" error={error} onConfirm={() => void split(true)} onCancel={() => setAsking(false)}>
      Its cuts and clips are kept, but can't be opened while it's an event. The new sets start without them.
    </ConfirmDialog>
  );
  return { split: () => void split(), busy, error: asking ? null : error, dialog };
}
