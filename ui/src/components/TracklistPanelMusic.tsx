/**
 * The Tracklist card's music features (engine boothsync/api/music_features.py): how sure each track's place is
 * and where it is heard, and the card's three ways to fill the list in: Import DJ history…, Find in my music
 * folder, Look up online. Each is a job the card follows like Find tracks. A lookup's names are suggestions, one a
 * song, each with "Use this name" (the song's name on the song map, as a rename there).
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, api, music } from "../api/client";
import type { Job, MusicSettingsView, MusicTrack, Project } from "../api/types";
import { desktop } from "../lib/desktop";
import { describeError } from "../lib/errors";
import { normalizePath } from "../lib/path";
import { clock, heardText } from "../lib/musicWords";

const live = (j: Job | undefined): j is Job => !!j && (j.status === "queued" || j.status === "running");
/** The newest job of a kind (jobs come oldest first). */
export const latestOf = (jobs: Job[], kind: Job["kind"]): Job | undefined => jobs.filter((j) => j.kind === kind).at(-1);

/** The app-wide music settings (folder, lookup), read on mount and again when the window comes back (Settings is its own window). */
export function useMusicSettings(): MusicSettingsView | null {
  const [ms, setMs] = useState<MusicSettingsView | null>(null);
  useEffect(() => {
    let on = true;
    const read = async () => {
      try {
        const v = await music.settings();
        if (on && v) setMs(v);
      } catch {
        /* engine away: the card offers what needs no settings */
      }
    };
    void read();
    const onFocus = () => void read();
    window.addEventListener("focus", onFocus);
    return () => {
      on = false;
      window.removeEventListener("focus", onFocus);
    };
  }, []);
  return ms;
}

/** Each track's match (GET …/music/tracks), by its index in the list; asked again whenever `key` changes. */
export function useTrackMatches(projectId: string, key: string): Map<number, MusicTrack> {
  const [byIndex, setByIndex] = useState<Map<number, MusicTrack>>(new Map());
  useEffect(() => {
    if (!key) return setByIndex(new Map());
    let on = true;
    void (async () => {
      try {
        const r = await music.tracks(projectId);
        if (on && r) setByIndex(new Map(r.tracks.map((t) => [t.index, t])));
      } catch {
        /* no answer: rows show no marker */
      }
    })();
    return () => {
      on = false;
    };
  }, [projectId, key]);
  return byIndex;
}

/** A row's marker: a filled dot when BoothSync is sure where the track plays, a hollow one when not; the words are its name. */
export function SureMark({ match }: { match: MusicTrack | undefined }) {
  if (!match?.sure) return null;
  const sure = match.sure === "high";
  const words = sure ? "Sure where it plays" : "Not sure where it plays";
  return (
    <span className={`tl-sure${sure ? "" : " unsure"}`} title={words}>
      <span className="dot" aria-hidden="true" />
      <span className="sr-only">{sure ? "sure" : "unsure"}</span>
    </span>
  );
}

/** Where a track is heard, for its row's hover and focus (null: nowhere known). */
export const heardOf = (match: MusicTrack | undefined) => heardText(match?.heard_spans);

/** One song a lookup named (engine acoustid.identify_songs): where it was then, and the name found. */
export interface LookupSuggestion {
  song_id: string;
  start: number;
  end: number;
  name: string;
}

/** The lookup's results that found a name ("Artist – Title", or the title alone). */
export function suggestionsOf(results: unknown[] | null | undefined): LookupSuggestion[] {
  const out: LookupSuggestion[] = [];
  for (const r of (results ?? []) as { song_id?: string; start?: number; end?: number; found?: { artist?: string | null; title?: string } | null }[]) {
    const title = r.found?.title?.trim();
    if (!title || typeof r.start !== "number" || typeof r.end !== "number") continue;
    const artist = r.found?.artist?.trim();
    out.push({ song_id: String(r.song_id ?? ""), start: r.start, end: r.end, name: artist ? `${artist} – ${title}` : title });
  }
  return out;
}

interface SourcesProps {
  project: Project;
  readOnly: boolean;
  jobs: Job[];
  settings: MusicSettingsView | null;
  /** refetch the project (the list changed) */
  onChanged: () => Promise<unknown>;
}

/**
 * Import DJ history… (a path, or Choose… in the app), Find in my music folder (off, with the reason, until a
 * folder is set in Settings) and Look up online (only once a key is entered in Settings). One quiet row.
 */
export function MusicSources({ project, readOnly, jobs, settings, onChanged }: SourcesProps) {
  const reasonId = useId();
  const fieldId = useId();
  const errId = useId();
  const app = desktop();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState<null | "history" | "library" | "lookup">(null);
  const [error, setError] = useState<string | null>(null);
  const [lookupNote, setLookupNote] = useState<string | null>(null);
  const [suggested, setSuggested] = useState<LookupSuggestion[]>([]);
  const [named, setNamed] = useState<Set<string>>(new Set()); // suggestions used, by song id
  const [naming, setNaming] = useState<string | null>(null);
  const history = latestOf(jobs, "history");
  const library = latestOf(jobs, "library");
  const lookup = latestOf(jobs, "lookup");
  const running = [history, library, lookup].find(live);

  const projectId = project.id;
  const readLookup = useCallback(async () => {
    try {
      const r = await music.lookupState(projectId);
      const results = (r?.results ?? []) as { found?: unknown }[];
      const found = results.filter((x) => x.found).length;
      setLookupNote(results.length ? `Names found for ${found} of ${results.length} songs` : "No unnamed songs to look up");
      setSuggested(suggestionsOf(results));
      setNamed(new Set());
    } catch {
      /* the job's own line stands */
    }
  }, [projectId]);

  // a history or a folder find that just finished changed the list: read the project again
  const seen = useRef<Set<string>>(new Set(jobs.filter((j) => j.status === "done").map((j) => j.id)));
  useEffect(() => {
    for (const j of [history, library, lookup]) {
      if (j?.status === "done" && !seen.current.has(j.id)) {
        seen.current.add(j.id);
        if (j.kind === "lookup") void readLookup();
        else void onChanged();
      }
    }
  }, [history, library, lookup, onChanged, readLookup]);


  // the last lookup's names, there from before too (they are kept with the project until the next lookup)
  const lookupKey = !!settings?.lookup.key_set;
  const hasMaster = !!project.master_audio;
  useEffect(() => {
    if (lookupKey && hasMaster) void readLookup();
  }, [lookupKey, hasMaster, readLookup]);

  if (!project.master_audio) return null;
  const folder = settings?.library_folder ?? null;
  const lookupReady = !!settings?.lookup.ready;

  async function startHistory(p: string) {
    setBusy("history");
    setError(null);
    try {
      await music.importHistory(project.id, { path: p });
      setHistoryOpen(false);
      setPath("");
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === "not_found"
          ? `No file at ${p}. Check the drive is connected and the path has no quotes.`
          : describeError(e, "Couldn't read that history. Try again."),
      );
    } finally {
      setBusy(null);
    }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const p = normalizePath(path);
    if (p && !busy) void startHistory(p);
  };
  async function choose() {
    setError(null);
    try {
      const picked = await api.pick("history");
      if (picked.paths[0]) await startHistory(picked.paths[0]);
    } catch (e) {
      setError(describeError(e, "Couldn't open the picker. Type the path instead."));
    }
  }
  async function findInFolder() {
    setBusy("library");
    setError(null);
    try {
      await music.findInLibrary(project.id);
    } catch (e) {
      setError(describeError(e, "Couldn't start looking in your music folder. Try again."));
    } finally {
      setBusy(null);
    }
  }
  async function lookUp() {
    setBusy("lookup");
    setError(null);
    setLookupNote(null);
    try {
      await music.lookup(project.id);
    } catch (e) {
      // 409 lookup_unavailable: no key, or no fpcalc; the engine's words say which
      setError(e instanceof ApiError && e.code === "lookup_unavailable" && e.detail ? e.detail : describeError(e, "Couldn't start the lookup. Try again."));
    } finally {
      setBusy(null);
    }
  }
  async function applyName(sg: LookupSuggestion) {
    setNaming(sg.song_id);
    setError(null);
    try {
      // as the song map renames a song: by a time inside it (its middle)
      await api.patchOverrides(project.id, [{ op: "rename_song", t: Math.round(((sg.start + sg.end) / 2) * 1e4) / 1e4, name: sg.name }]);
      setNamed((n) => new Set(n).add(sg.song_id));
      await onChanged();
    } catch (e) {
      setError(describeError(e, "Couldn't name that song. Try again."));
    } finally {
      setNaming(null);
    }
  }
  const openSettings = (e: React.MouseEvent) => {
    if (app?.openSettings) {
      e.preventDefault();
      void app.openSettings();
    }
  };
  const off = readOnly || !!busy;
  // the last music job's outcome: a failure in a line, a folder find's count, a lookup's names
  const last = jobs.filter((j) => j.kind === "history" || j.kind === "library" || j.kind === "lookup").at(-1);
  const failed = !running && last?.status === "failed" ? last : null;
  const done = !running && last?.kind === "library" && last.status === "done" && last.message ? last.message : null;

  return (
    <div className="stack-tight tracklist-sources">
      {historyOpen ? (
        <form className="stack-tight tracklist-history" onSubmit={submit}>
          <label className="field-label" htmlFor={fieldId}>
            DJ history file
          </label>
          <div className="row wrap">
            <input
              id={fieldId}
              className="input mono grow"
              value={path}
              placeholder="~/Music/rekordbox/history.xml"
              title="rekordbox XML or text, Serato CSV, Traktor NML, or a CUE sheet"
              aria-describedby={error ? errId : undefined}
              aria-invalid={error ? true : undefined}
              disabled={off}
              autoFocus
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setHistoryOpen(false);
                  setError(null);
                }
              }}
            />
            <button type="submit" className="btn" disabled={off || !path.trim()}>
              {busy === "history" ? "Reading…" : "Import"}
            </button>
            {app && (
              <button type="button" className="btn" disabled={off} onClick={() => void choose()}>
                Choose…
              </button>
            )}
            <button type="button" className="btn ghost" disabled={!!busy} onClick={() => { setHistoryOpen(false); setError(null); }}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="row wrap">
          <button
            type="button"
            className="btn sm"
            disabled={off || live(history)}
            title="rekordbox, Serato, Traktor or a CUE sheet: the tracks you played, at their times"
            onClick={() => { setError(null); setHistoryOpen(true); }}
          >
            {live(history) ? "Importing…" : "Import DJ history…"}
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={off || !folder || live(library)}
            aria-describedby={!folder ? reasonId : undefined}
            title={folder ? `Finds which tracks in ${folder} play in this set` : undefined}
            onClick={() => void findInFolder()}
          >
            {live(library) ? "Finding…" : "Find in my music folder"}
          </button>
          {lookupKey && (
            <button
              type="button"
              className="btn sm"
              disabled={off || !lookupReady || live(lookup)}
              aria-describedby={!lookupReady ? reasonId : undefined}
              title="Names the unnamed songs from their sound: only fingerprints are sent, never audio"
              onClick={() => void lookUp()}
            >
              {live(lookup) ? "Looking up…" : "Look up online"}
            </button>
          )}
        </div>
      )}
      {(!folder || (lookupKey && !lookupReady)) && !historyOpen && settings && (
        <p id={reasonId} className="muted disabled-reason">
          {!folder ? (
            <>
              No music folder yet ·{" "}
              <a href="/settings" onClick={openSettings}>
                Set it in Settings
              </a>
            </>
          ) : (
            (settings.lookup.detail ?? "Online lookup isn't ready.")
          )}
        </p>
      )}
      {error && (
        <p id={errId} className="field-error" role="alert">
          {error}
        </p>
      )}
      {running && (
        <p className="muted" role="status" aria-live="polite">
          {`${running.message || "Working"} · ${Math.round(running.progress * 100)}%`}
        </p>
      )}
      {failed && (
        <p className="field-error" role="alert">
          {`${failed.kind === "history" ? "Couldn't import the history" : failed.kind === "library" ? "Couldn't search your music folder" : "Couldn't look the songs up"}: ${failed.error ?? "something went wrong"}. Try again.`}
        </p>
      )}
      {done && (
        <p className="muted" role="status">
          {done}
        </p>
      )}
      {!running && last?.kind === "lookup" && lookupNote && (
        <p className="muted" role="status">
          {lookupNote}
        </p>
      )}
      {!running && suggested.length > 0 && (
        <ul className="tl-lookup" aria-label="Names found online">
          {suggested.map((sg) => {
            const used = named.has(sg.song_id);
            return (
              <li key={`${sg.song_id}-${sg.start}`} className="row">
                <span className="mono muted tl-lookup-at">{clock(sg.start)}</span>
                <span className="tl-lookup-name grow">{sg.name}</span>
                <button
                  type="button"
                  className="btn sm"
                  disabled={readOnly || used || naming !== null}
                  aria-label={used ? `Named ${sg.name}` : `Use this name: ${sg.name}`}
                  onClick={() => void applyName(sg)}
                >
                  {used ? "Named" : naming === sg.song_id ? "Naming…" : "Use this name"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
