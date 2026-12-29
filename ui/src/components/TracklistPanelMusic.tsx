/**
 * The Tracklist card's music features (engine boothsync/api/music_features.py): how sure each track's place is
 * and where it is heard, and the card's three ways to fill the list in: Import DJ history…, Find in my music
 * folder, Look up online. Each is a job the card follows like Find tracks. A lookup's names are suggestions, one a
 * song, each with "Use this name" (the song's name on the song map, as a rename there).
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, api, music } from "../api/client";
import type { Job, LookupResult, MusicSettingsView, MusicTrack, Project } from "../api/types";
import { runningPct } from "../lib/jobs";
import { desktop } from "../lib/desktop";
import { describeError, jobErrorReason } from "../lib/errors";
import { normalizePath } from "../lib/path";
import { clock, heardText } from "../lib/musicWords";
import { useSettingSteps } from "../lib/settingSteps";
import type { MenuItem } from "../ui/Menu";
import { StatusDot } from "../ui/StatusDot";

const live = (j: Job | undefined): j is Job => !!j && (j.status === "queued" || j.status === "running");
/** The newest job of a kind (jobs come oldest first). */
export const latestOf = (jobs: Job[], kind: Job["kind"]): Job | undefined => jobs.filter((j) => j.kind === kind).at(-1);

/** The app-wide music settings (folder, lookup), read on mount and again when the window comes back (Settings is its own window). */
export function useMusicSettings(): { settings: MusicSettingsView | null; failed: boolean; retry: () => void } {
  const [ms, setMs] = useState<MusicSettingsView | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let on = true;
    const read = async () => {
      try {
        const v = await music.settings();
        if (on && v) setMs(v);
        if (on) setFailed(false);
      } catch {
        if (on) setFailed(true);
      }
    };
    void read();
    const onFocus = () => void read();
    window.addEventListener("focus", onFocus);
    return () => {
      on = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [tries]);
  // what was read before still stands: only a card with nothing to go by says so
  return { settings: ms, failed: failed && !ms, retry: useCallback(() => setTries((n) => n + 1), []) };
}

/** Each track's match (GET …/music/tracks), by its index in the list; asked again whenever `key` changes. */
export function useTrackMatches(projectId: string, key: string): { matches: Map<number, MusicTrack>; failed: boolean; retry: () => void } {
  const [byIndex, setByIndex] = useState<Map<number, MusicTrack>>(new Map());
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    setFailed(false);
    if (!key) return setByIndex(new Map());
    let on = true;
    void (async () => {
      try {
        const r = await music.tracks(projectId);
        if (on && r) setByIndex(new Map(r.tracks.map((t) => [t.index, t])));
      } catch {
        if (on) setFailed(true);
      }
    })();
    return () => {
      on = false;
    };
  }, [projectId, key, tries]);
  return { matches: byIndex, failed, retry: useCallback(() => setTries((n) => n + 1), []) };
}

/** A row's marker: a green dot when BoothSync is sure where the track plays, an amber one when not; the words are its name. */
export function SureMark({ match }: { match: MusicTrack | undefined }) {
  if (!match?.sure) return null;
  const sure = match.sure === "high";
  const words = sure ? "Sure where it plays" : "Not sure where it plays";
  return (
    <span className="tl-sure" title={words}>
      <StatusDot kind={sure ? "ok" : "review"} />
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

/** The songs that couldn't be looked up, and why the first of them couldn't. */
export function lookupFailed(results: Pick<LookupResult, "error">[]): string | null {
  const why = results.flatMap((r) => (r.error ? [r.error] : []));
  return why.length ? `${why.length} ${why.length === 1 ? "song" : "songs"} couldn't be looked up. ${why[0]}` : null;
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
 * The card's other ways in, as menu items, and what they show under the list while they work: Import DJ history…
 * (a path, or Choose… in the app), Find in my music folder (off, with the reason, until a folder is set in
 * Settings) and Look up online (only once a key is entered in Settings).
 */
export function useMusicSources({ project, readOnly, jobs, settings, onChanged }: SourcesProps): { items: MenuItem[]; panel: ReactNode } {
  const fieldId = useId();
  const errId = useId();
  const app = desktop();
  const steps = useSettingSteps();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState<null | "history" | "library" | "lookup">(null);
  const [error, setError] = useState<string | null>(null);
  const [lookupNote, setLookupNote] = useState<string | null>(null);
  const [lookupWhy, setLookupWhy] = useState<string | null>(null);
  const [lookupLost, setLookupLost] = useState(false);
  const [suggested, setSuggested] = useState<LookupSuggestion[]>([]);
  const [named, setNamed] = useState<Set<string>>(new Set()); // suggestions used, by song id
  const [naming, setNaming] = useState<string | null>(null);
  const history = latestOf(jobs, "history");
  const library = latestOf(jobs, "library");
  const lookup = latestOf(jobs, "lookup");
  const running = [history, library, lookup].find(live);

  const projectId = project.id;
  const readLookup = useCallback(async () => {
    setLookupLost(false);
    try {
      const r = await music.lookupState(projectId);
      const results = r?.results ?? [];
      const found = results.filter((x) => x.found).length;
      setLookupNote(results.length ? `Names found for ${found} of ${results.length} songs` : "No unnamed songs to look up");
      setLookupWhy(lookupFailed(results));
      setSuggested(suggestionsOf(results));
      setNamed(new Set());
    } catch {
      setLookupLost(true);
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

  if (!project.master_audio) return { items: [], panel: null };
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
      setError(describeError(e, "Couldn't start the lookup. Try again."));
    } finally {
      setBusy(null);
    }
  }
  async function applyName(sg: LookupSuggestion) {
    setNaming(sg.song_id);
    setError(null);
    try {
      // the name the user had given it, for the undo; none: it goes back to the one it had by itself
      const own = (await api.getAnalysis(project.id)).overrides?.names?.findLast((n) => !n.orphaned && n.target === "song" && Number(n.t) >= sg.start && Number(n.t) < sg.end);
      const t = Math.round(((sg.start + sg.end) / 2) * 1e4) / 1e4; // as the song map renames a song: by a time inside it (its middle)
      const rename = (name: string | null, used: boolean) => async () => {
        await api.patchOverrides(project.id, [{ op: "rename_song", t, name }]);
        setNamed((n) => (used ? new Set(n).add(sg.song_id) : new Set([...n].filter((id) => id !== sg.song_id))));
        await onChanged();
        return true;
      };
      await steps.save(`Name the song ${sg.name}`, rename(sg.name, true), rename(own ? String(own.name) : null, false));
    } catch (e) {
      setError(describeError(e, "Couldn't name that song. Try again."));
    } finally {
      setNaming(null);
    }
  }
  const off = readOnly || !!busy;
  // the last music job's outcome: a failure in a line, a folder find's count, a lookup's names
  const last = jobs.filter((j) => j.kind === "history" || j.kind === "library" || j.kind === "lookup").at(-1);
  const failed = !running && last?.status === "failed" ? last : null;
  const done = !running && last?.kind === "library" && last.status === "done" && last.message ? last.message : null;

  const items: MenuItem[] = [
    { label: live(history) ? "Importing DJ history…" : "Import DJ history…", disabled: off || live(history), onSelect: () => { setError(null); setHistoryOpen(true); } },
    { label: live(library) ? "Finding in my music folder…" : "Find in my music folder", disabled: off || !folder || live(library), hint: folder ? undefined : "Set the folder in Settings first", onSelect: () => void findInFolder() },
    ...(lookupKey
      ? [{ label: live(lookup) ? "Looking up online…" : "Look up online", disabled: off || !lookupReady || live(lookup), hint: lookupReady ? undefined : (settings?.lookup.detail ?? "Online lookup isn't ready."), onSelect: () => void lookUp() }]
      : []),
  ];
  const lookedUp = !running && last?.kind === "lookup" && lookupNote;
  if (!historyOpen && !error && !running && !failed && !done && !lookedUp && !lookupLost && suggested.length === 0) return { items, panel: null };
  const panel = (
    <div className="stack-tight tracklist-sources">
      {historyOpen && (
        <form className="stack-tight tracklist-history" onSubmit={submit}>
          <label className="field-label" htmlFor={fieldId}>
            DJ history file
          </label>
          <div className="row wrap">
            <input
              id={fieldId}
              className="input grow"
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
      )}
      {error && (
        <p id={errId} className="field-error" role="alert">
          {error}
        </p>
      )}
      {running && (
        <p className="muted" role="status" aria-live="polite">
          {`${running.message || "Working"} · ${runningPct(running.progress)}%`}
        </p>
      )}
      {failed && (
        <p className="field-error" role="alert">
          {`${failed.kind === "history" ? "Couldn't import the history" : failed.kind === "library" ? "Couldn't search your music folder" : "Couldn't look the songs up"}. ${jobErrorReason(failed)}`}
        </p>
      )}
      {done && (
        <p className="muted" role="status">
          {done}
        </p>
      )}
      {lookupLost && !running && (
        <p className="field-error" role="alert">
          Couldn't load the names found online.{" "}
          <button type="button" className="btn ghost inline-btn" onClick={() => void readLookup()}>
            Try again
          </button>
        </p>
      )}
      {lookedUp && (
        <p className="muted" role="status">
          {lookupNote}
        </p>
      )}
      {lookedUp && lookupWhy && <p className="muted">{lookupWhy}</p>}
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
  return { items, panel };
}
