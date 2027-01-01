import { useState } from "react";
import { api } from "../api/client";
import type { Project } from "../api/types";
import { describeError } from "../lib/errors";
import { formatDuration } from "../lib/timecode";
import { useSplit } from "../lib/useSplit";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";

/** Music longer than this is more likely a whole night than one set, s. */
export const LONG_MUSIC_S = 9000;

/** A one-set project whose music runs so long that it may hold several, and nobody has said it doesn't. */
export const mayHoldSets = (p: Project) => !p.event && !p.from_event && !p.one_set && (p.master_audio?.duration_s ?? 0) > LONG_MUSIC_S;

/** Import's question for a long recording started as one set. Answered either way, it isn't asked again. */
export default function MoreThanOneSet({ project, primary, disabled, onChanged }: { project: Project; /** its Split is the page's one white button */ primary: boolean; disabled: boolean; onChanged: () => Promise<unknown> | void }) {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const { split, busy, error, dialog } = useSplit(project.id, onChanged);
  async function oneSet() {
    setSaving(true);
    setFailed(null);
    try {
      await api.itIsOneSet(project.id);
      await onChanged();
    } catch (e) {
      setFailed(describeError(e, "Couldn't save that. Try again."));
    }
    setSaving(false);
  }
  const off = disabled || saving || busy;
  const wrong = error ?? failed;
  return (
    <div className="import-sets">
      <Notice
        tone="info"
        action={
          <span className="row">
            <Button variant="ghost" disabled={off} onClick={() => void oneSet()}>
              It's one set
            </Button>
            <Button variant={primary ? "primary" : "secondary"} disabled={off} onClick={split}>
              {busy ? "Splitting…" : "Split into sets"}
            </Button>
          </span>
        }
      >
        <strong>Is there more than one set in here?</strong>
        <div className="muted">The music is {formatDuration(project.master_audio?.duration_s ?? 0)} long</div>
        {wrong && (
          <p className="field-error" role="alert">
            {wrong}
          </p>
        )}
      </Notice>
      {dialog}
    </div>
  );
}
