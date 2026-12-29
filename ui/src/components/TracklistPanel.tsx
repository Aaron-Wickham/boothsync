import { useEffect, useId, useRef, useState } from "react";
import { api, removeTracklist, restoreTracklist } from "../api/client";
import type { Job, Project, SoundCloudStatus, Tracklist } from "../api/types";
import { runningPct } from "../lib/jobs";
import { desktop } from "../lib/desktop";
import { useEngineLost } from "../lib/engine";
import { describeError, jobErrorReason } from "../lib/errors";
import { SCREEN_ACTIONS, useMenuHandler } from "../lib/appMenu";
import { MenuButton, type MenuItem } from "../ui/Menu";
import { Notice } from "../ui/Notice";
import { StatusDot } from "../ui/StatusDot";
import { useToast } from "../ui/Toast";
import ConfirmDialog from "./ConfirmDialog";
import { heardOf, SureMark, useMusicSettings, useMusicSources, useTrackMatches } from "./TracklistPanelMusic";
import { alignmentDetail, alignmentLine } from "../lib/musicWords";

/** The tracks shown before "+{n} more". */
const SHOWN = 12;

/** "Artist – Title", the artist once when the title already starts with it (as the engine's Tracklist.name). */
export function trackName(t: Tracklist["tracks"][number]): string {
  if (!t.artist) return t.title;
  let title = t.title;
  for (const sep of [" - ", " – ", " — "]) {
    if (title.toLowerCase().startsWith((t.artist + sep).toLowerCase())) {
      title = title.slice(t.artist.length + sep.length).trim() || title;
      break;
    }
  }
  return `${t.artist} – ${title}`;
}
/** "12:34", or "1:02:03" past an hour: the way tracklists write times. */
const fmt = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};
/** The list as editable text: one track per line, with its time when it has one. */
const asText = (tl: Tracklist) => tl.tracks.map((t) => `${t.t != null ? `${fmt(t.t)} ` : ""}${trackName(t)}`).join("\n");

/**
 * Import's optional Tracklist card: paste what was played (or a SoundCloud playlist link) and the
 * song map gets exactly that many songs, each named from the list, so the chapters are ready.
 */
export default function TracklistPanel({ project, readOnly, onChanged, jobs = [] }: { project: Project; readOnly: boolean; onChanged: () => Promise<unknown>; jobs?: Job[] }) {
  const titleId = useId();
  const fieldId = useId();
  const helpId = useId();
  const lostId = useId();
  const tl = project.tracklist ?? null;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  // Connect SoundCloud… (Add from…, or a short playlist's line) opens the key form in the card
  const [scOpen, setScOpen] = useState(false);
  // Remove tracklist asks first: the list, its found places and the song names from it go
  const [removing, setRemoving] = useState(false);
  const toast = useToast();
  const open = !tl || editing;
  const [sc, setSc] = useState<SoundCloudStatus | null>(null);
  const [scFailed, setScFailed] = useState(false);
  const [scTries, setScTries] = useState(0);
  useEffect(() => {
    let live = true;
    setScFailed(false);
    void (async () => {
      try {
        const s = await api.soundcloudStatus();
        if (live && s) setSc(s);
      } catch {
        if (live) setScFailed(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [scTries]);
  // where the song map starts each song it named from this list: a track with no time of its own shows that
  const [songStarts, setSongStarts] = useState<Map<string, number>>(new Map());
  const analysed = jobs.filter((j) => j.kind === "analyze" && j.status === "done").length;
  const tlKey = tl ? tl.tracks.map(trackName).join("\n") : "";
  useEffect(() => {
    if (!tlKey || !project.master_audio) return;
    let live = true;
    void (async () => {
      try {
        const v = await api.getAnalysis(project.id);
        if (!live || !v) return;
        const m = new Map<string, number>();
        for (const s of v.songs ?? []) if (s.name && !m.has(s.name)) m.set(s.name, s.start);
        setSongStarts(m);
      } catch {
        /* no analysis yet: the tracks keep their own times */
      }
    })();
    return () => {
      live = false;
    };
  }, [project.id, tlKey, analysed, project.master_audio]);
  const scLink = tl?.source && tl.source !== "paste" && tl.source !== "links" ? tl.source : null;
  async function reread() {
    if (!scLink || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.setTracklist(project.id, { url: scLink });
      await onChanged();
    } catch (e) {
      setError(describeError(e, "Couldn't read the playlist again. Try again."));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.setTracklist(project.id, { text });
      await onChanged();
      setEditing(false);
    } catch (e) {
      setError(describeError(e, "Couldn't save the tracklist. Try again."));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    setError(null);
    try {
      // the engine hands the list back as it was: the toast's Undo puts exactly that back
      const { removed } = await removeTracklist(project.id);
      await onChanged();
      setRemoving(false);
      toast(
        "Tracklist removed",
        removed
          ? {
              action: {
                label: "Undo",
                onClick: () =>
                  void restoreTracklist(project.id, removed)
                    .then(() => onChanged())
                    .catch((e) => setError(describeError(e, "Couldn't put the tracklist back. Try again."))),
              },
            }
          : undefined,
      );
    } catch (e) {
      setError(describeError(e, "Couldn't remove the tracklist. Try again."));
    } finally {
      setBusy(false);
    }
  }

  // every track found: listed in the order they play (a playlist isn't always), with their number in it
  const allFound = !!tl && tl.tracks.length > 0 && tl.tracks.every((t) => t.found_t != null);
  const ordered = tl ? (allFound ? [...tl.tracks].sort((x, y) => (x.found_t ?? 0) - (y.found_t ?? 0)) : tl.tracks) : [];
  const shown = more ? ordered : ordered.slice(0, SHOWN);
  const listened = !!tl && tl.tracks.some((t) => t.waveform?.length || t.file);
  // files given that play nowhere in the set: named under the list, never folded away
  const lost = tl?.not_found ?? [];
  const total = tl ? tl.tracks.length + lost.length : 0;
  const foundN = tl ? tl.tracks.filter((t) => t.found_t != null).length : 0;
  const byFile = tl ? tl.tracks.filter((t) => t.found_by === "file").length : 0;
  const finding = jobs.find((j) => j.kind === "tracks" && (j.status === "queued" || j.status === "running")) ?? null;
  const failed = jobs.filter((j) => j.kind === "tracks").at(-1);
  // drag and drop: files or a folder dropped on the card are copied into the project, then found
  const [over, setOver] = useState(false);
  const [copying, setCopying] = useState<string | null>(null);
  async function dropped(e: React.DragEvent) {
    e.preventDefault();
    setOver(false);
    if (readOnly || finding || copying) return;
    setError(null);
    const app = desktop();
    if (app) {
      // the app knows where dropped files are: the engine reads them in place (a folder too), nothing copied
      const paths = [...e.dataTransfer.files].map((f) => app.pathForFile(f)).filter(Boolean);
      if (!paths.length) return;
      try {
        await api.addTrackFiles(project.id, paths);
      } catch (err) {
        setError(describeError(err, "Couldn't start finding the tracks. Try again."));
      }
      return;
    }
    const files = await droppedFiles(e.dataTransfer);
    const audio = files.filter((f) => AUDIO.test(f.name));
    if (!audio.length) {
      setError("No audio files there. Drop the tracks you played (MP3, WAV, AIFF, FLAC or M4A), or their folder.");
      return;
    }
    try {
      const paths: string[] = [];
      for (const [i, f] of audio.entries()) {
        setCopying(`Copying ${i + 1} of ${audio.length}: ${f.name}`);
        paths.push((await api.uploadTrackFile(project.id, f)).path);
      }
      setCopying(null);
      await api.addTrackFiles(project.id, paths);
    } catch (err) {
      setCopying(null);
      setError(describeError(err, "Couldn't copy the track files. Try again."));
    }
  }
  async function addFiles() {
    setError(null);
    try {
      const picked = await api.pick("tracks");
      if (!picked.paths.length) return;
      await api.addTrackFiles(project.id, picked.paths);
    } catch (e) {
      setError(describeError(e, "Couldn't start finding the tracks. Try again."));
    }
  }
  const dragProps = project.master_audio
    ? {
        onDragOver: (e: React.DragEvent) => {
          if (readOnly || finding || copying) return;
          e.preventDefault();
          setOver(true);
        },
        onDragLeave: () => setOver(false),
        onDrop: (e: React.DragEvent) => void dropped(e),
      }
    : {};
  // while the files are being found, the list stays as it is (the finding is saved onto it)
  const locked = busy || !!finding;
  const musicSettings = useMusicSettings();
  const sources = useMusicSources({ project, readOnly, jobs, settings: musicSettings.settings, onChanged });
  const connect: MenuItem[] = sc && !sc.connected ? [{ label: "Connect SoundCloud…", divider: true, onSelect: () => setScOpen(true) }] : [];
  const engineLost = useEngineLost();
  /** An empty card's other ways in, behind the one "Add from…" button. */
  const addFrom: MenuItem[] = project.master_audio
    ? [{ label: finding ? "Finding track files…" : "Add track files…", disabled: !!finding || !!copying, onSelect: () => void addFiles() }, ...sources.items, ...connect]
    : connect;
  const menu: MenuItem[] = tl
    ? [
        { label: "Edit…", disabled: locked, onSelect: () => { setText(asText(tl)); setEditing(true); } },
        ...(project.master_audio ? [{ label: byFile ? "Add more track files…" : "Add the track files…", disabled: !!finding || !!copying, onSelect: () => void addFiles() }] : []),
        ...sources.items,
        ...(!tl.complete && sc?.connected && scLink ? [{ label: "Read the playlist again", disabled: busy, onSelect: () => void reread() }] : []),
        { label: "Remove tracklist…", danger: true, divider: true, disabled: locked, onSelect: () => { setError(null); setRemoving(true); } },
      ]
    : [];
  // the app menu's Edit Tracklist: the list opens as text (an empty card already is the text box)
  // how sure each track's place is and where it is heard (the engine's music/tracks), read again as places change
  const placesKey = tl ? tl.tracks.map((t) => `${t.found_t ?? ""}:${t.found_by ?? ""}`).join(",") : "";
  const { matches, ...places } = useTrackMatches(project.id, listened ? `${placesKey}#${jobs.filter((j) => j.status === "done").length}` : "");
  const rowId = useId();
  // what the card couldn't read, as one line: how sure each place is, or the ways to add tracks
  const unread = engineLost // the app says so in one place
    ? null
    : listened && places.failed
      ? { text: "Couldn't load where each track plays.", retry: places.retry }
      : musicSettings.failed || scFailed
        ? {
            text: "Couldn't load your music settings.",
            retry: () => {
              if (musicSettings.failed) musicSettings.retry();
              if (scFailed) setScTries((n) => n + 1);
            },
          }
        : null;
  useMenuHandler(SCREEN_ACTIONS.editTracklist, tl && !editing && !locked && !readOnly ? () => { setText(asText(tl)); setEditing(true); } : null);
  const count = tl ? (listened ? `${foundN}/${total}` : String(tl.tracks.length)) : null;

  return (
    <section className={`panel panel-body stack import-tracklist${over ? " drop-over" : ""}`} aria-labelledby={titleId} {...dragProps}>
      <div className="row tracklist-head">
        <h2 id={titleId} className="grow">
          Tracklist {count ? <span className="muted tracklist-count" title={listened ? `${foundN} of ${total} found in the set` : undefined}>{count}</span> : <span className="muted tracklist-optional">Optional</span>}
        </h2>
        {tl && !editing && <MenuButton label="Tracklist actions" trigger="more" triggerClass="btn ghost" disabled={readOnly} items={menu} />}
      </div>
      {unread && (
        <Notice tone="error" role="alert" action={{ label: "Try again", onClick: unread.retry }}>
          {unread.text}
        </Notice>
      )}
      {tl && !editing ? (
        <>
          {tl.alignment && (
            <p className="muted tracklist-align" title={alignmentDetail(tl.alignment)}>
              {alignmentLine(tl.alignment)}
              <span className="sr-only">. {alignmentDetail(tl.alignment)}</span>
            </p>
          )}
          {!tl.complete && (
            <p className="row tracklist-short" title="SoundCloud shares only the first few tracks without your own key.">
              <StatusDot kind="review" />
              <span className="grow">{`Only the first ${tl.tracks.length} came`}</span>
              {sc?.connected && scLink ? (
                <button type="button" className="btn ghost inline-btn" disabled={readOnly || busy} onClick={() => void reread()}>
                  {busy ? "Reading…" : "Read again"}
                </button>
              ) : (
                sc &&
                !sc.connected &&
                !scOpen && (
                  <button type="button" className="btn ghost inline-btn" disabled={readOnly} onClick={() => setScOpen(true)}>
                    Connect SoundCloud…
                  </button>
                )
              )}
            </p>
          )}
          <ol className="tracklist-rows calm">
            {shown.map((t, i) => {
              const mapped = t.found_t == null && t.t == null ? songStarts.get(trackName(t)) : undefined;
              const at = t.found_t ?? t.t ?? mapped;
              const missing = listened && t.found_t == null;
              const match = matches.get(tl.tracks.indexOf(t));
              // where it is heard: shown on hover and focus (one line a row), read as the row's description
              const heard = !missing ? heardOf(match) : null;
              const heardId = `${rowId}-${i}`;
              return (
                <li
                  key={i}
                  className={missing ? "missing" : undefined}
                  // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- where a song is heard shows on focus as on hover
                  tabIndex={heard ? 0 : undefined}
                  aria-describedby={heard ? heardId : undefined}
                  title={heard ? undefined : missing ? "Not found in the set" : t.found_by === "file" ? "Placed by its file" : mapped != null ? "Where the song map starts this song" : undefined}
                >
                  <span className="t-data muted tl-time">{at != null ? fmt(at) : "–"}</span>
                  <span className="tl-name" title={heard ? undefined : trackName(t)}>{trackName(t)}</span>
                  {!missing && <SureMark match={match} />}
                  {heard && (
                    <span id={heardId} className="tl-heard mono">
                      {heard}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
          {tl.tracks.length > SHOWN && (
            <button type="button" className="btn ghost" onClick={() => setMore(!more)}>
              {more ? "Show fewer" : `+${tl.tracks.length - SHOWN} more`}
            </button>
          )}
          {lost.length > 0 && (
            <section className="stack-tight" aria-labelledby={lostId}>
              <h3 id={lostId} className="row tracklist-lost">
                <StatusDot kind="review" />
                Not found in the set
              </h3>
              <ul className="tracklist-rows calm">
                {lost.map((t) => (
                  <li key={t.file ?? trackName(t)} className="missing">
                    <span className="t-data muted tl-time" aria-hidden="true">–</span>
                    <span className="tl-name">{trackName(t)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      ) : (
        <p className="sr-only" id={helpId}>
          Paste the tracks you played, or a SoundCloud link. The set splits into that many songs, each named.
        </p>
      )}
      {open && (
        <div className="stack-tight">
          <label htmlFor={fieldId} className="sr-only">
            Tracks or link
          </label>
          <textarea
            id={fieldId}
            className="tracklist-field"
            rows={6}
            value={text}
            placeholder={"Fred again.. – Delilah\nDisclosure – Latch\n…or a SoundCloud link"}
            aria-describedby={helpId}
            disabled={readOnly || busy}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="row wrap">
            <button type="button" className="btn" disabled={readOnly || busy || !text.trim()} title={text.trim() ? undefined : "Paste a tracklist first"} onClick={() => void save()}>
              {busy ? "Reading…" : "Use this tracklist"}
            </button>
            {editing && (
              <button type="button" className="btn ghost" disabled={busy} onClick={() => { setEditing(false); setError(null); }}>
                Cancel
              </button>
            )}
            {!tl && addFrom.length > 0 && <MenuButton label="Add from…" align="start" disabled={readOnly} items={addFrom} />}
          </div>
        </div>
      )}
      {error && !removing && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {removing && tl && (
        <ConfirmDialog
          title="Remove the tracklist?"
          confirmLabel="Remove tracklist"
          busyLabel="Removing…"
          busy={busy}
          error={error}
          onConfirm={() => void remove()}
          onCancel={() => { setRemoving(false); setError(null); }}
        >
          {`The ${tl.tracks.length === 1 ? "track" : `${tl.tracks.length} tracks`} and where they play go. Songs go back to how they sound.`}
        </ConfirmDialog>
      )}
      {over && <p className="muted help">Drop the track files to place them in the set.</p>}
      {copying && (
        <p className="muted" role="status" aria-live="polite">
          {copying}
        </p>
      )}
      {finding && (
        <p className="muted" role="status" aria-live="polite">
          {`${finding.message || "Finding the tracks"} · ${runningPct(finding.progress)}%`}
        </p>
      )}
      {!finding && failed?.status === "failed" && (
        <p className="field-error" role="alert">
          {`Couldn't find the tracks. ${jobErrorReason(failed)}`}
        </p>
      )}
      {!editing && sources.panel}
      {scOpen && sc && !sc.connected && <SoundCloudKey status={sc} readOnly={readOnly} onStatus={setSc} compact startOpen onClose={() => setScOpen(false)} />}
    </section>
  );
}

/** Connect SoundCloud with the user's own API key, so whole playlists come through (Go+ tracks too). */
/** `compact` (Settings): one row, a dot and "Connected" / "Not connected", no helper sentence. */
export function SoundCloudKey({ status, readOnly, onStatus, compact = false, startOpen = false, onClose }: { status: SoundCloudStatus; readOnly: boolean; onStatus: (s: SoundCloudStatus) => void; compact?: boolean; startOpen?: boolean; onClose?: () => void }) {
  const idField = useId();
  const secretField = useId();
  const [open, setOpen] = useState(startOpen);
  const [cid, setCid] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // low on the page (Settings), the fields would open under the window's edge: come into view, ready to type
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    form.current?.scrollIntoView?.({ block: "nearest" });
    form.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [open]);
  async function connect() {
    setBusy(true);
    setError(null);
    try {
      onStatus(await api.connectSoundcloud(cid, secret));
      setCid("");
      setSecret("");
      setOpen(false);
    } catch (e) {
      setError(describeError(e, "Couldn't connect SoundCloud. Try again."));
    } finally {
      setBusy(false);
    }
  }
  async function disconnect() {
    setBusy(true);
    try {
      onStatus(await api.disconnectSoundcloud());
    } catch (e) {
      setError(describeError(e, "Couldn't disconnect SoundCloud. Try again."));
    } finally {
      setBusy(false);
    }
  }
  if (status.connected)
    return (
      <div className="row wrap soundcloud-key">
        {compact ? (
          <span className="grow settings-state">
            <StatusDot kind="ok" />
            Connected
          </span>
        ) : (
          <span className="grow">
            <span className="ok-text">SoundCloud connected</span>
            <span className="muted"> · whole playlists, Go+ tracks too</span>
          </span>
        )}
        <button type="button" className="btn ghost" disabled={readOnly || busy} onClick={() => void disconnect()}>
          Disconnect
        </button>
        {error && <p className="field-error" role="alert">{error}</p>}
      </div>
    );
  return (
    <div ref={form} className="stack-tight soundcloud-key">
      {!open ? (
        <div className="row wrap">
          {compact ? (
            <span className="grow settings-state" title="Your own API key reads whole playlists, Go+ tracks too.">
              <StatusDot kind="offline" />
              Not connected
            </span>
          ) : (
            <span className="muted grow">Read whole SoundCloud playlists, Go+ tracks too, with your own API key.</span>
          )}
          <button type="button" className="btn" disabled={readOnly} onClick={() => setOpen(true)}>
            Connect SoundCloud…
          </button>
        </div>
      ) : (
        <>
          <p className="muted help" title="Create a key on SoundCloud (needs Artist Pro), then paste its Client ID and Client Secret here. They stay on this Mac.">
            <a href={status.key_help} target="_blank" rel="noreferrer">
              Get an API key
            </a>{" "}
            (needs Artist Pro)
            <span className="sr-only">. Then paste its Client ID and Client Secret here. They stay on this Mac.</span>
          </p>
          <div className="soundcloud-fields">
            <label htmlFor={idField} className="term">
              Client ID
            </label>
            <input id={idField} className="input" value={cid} autoComplete="off" spellCheck={false} disabled={busy} onChange={(e) => setCid(e.target.value)} />
            <label htmlFor={secretField} className="term">
              Client Secret
            </label>
            <input id={secretField} className="input" type="password" value={secret} autoComplete="off" disabled={busy} onChange={(e) => setSecret(e.target.value)} />
          </div>
          <div className="row">
            <button type="button" className="btn" disabled={readOnly || busy || !cid.trim() || !secret.trim()} onClick={() => void connect()}>
              {busy ? "Checking…" : "Connect"}
            </button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => { setOpen(false); setError(null); onClose?.(); }}>
              Cancel
            </button>
          </div>
          {error && <p className="field-error" role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}

const AUDIO = /\.(mp3|wav|aif|aiff|flac|m4a|aac|ogg|alac|mp4)$/i;
const VIDEO = /\.mp4$/i; // in a folder an .mp4 is a camera's video, not a track (as the engine reads a folder)

/** The files of a drop, a dropped folder's own files included (one level, as the picker's folder
 * pick; not its videos). */
async function droppedFiles(dt: DataTransfer): Promise<File[]> {
  const entries = [...dt.items].map((it) => it.webkitGetAsEntry?.()).filter((x): x is FileSystemEntry => !!x);
  if (!entries.length) return [...dt.files];
  const out: File[] = [];
  const file = (e: FileSystemFileEntry) => new Promise<File>((ok, no) => e.file(ok, no));
  for (const e of entries) {
    if (e.isFile) out.push(await file(e as FileSystemFileEntry));
    else if (e.isDirectory) {
      const reader = (e as FileSystemDirectoryEntry).createReader();
      const kids: FileSystemEntry[] = [];
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
        if (!batch.length) break;
        kids.push(...batch);
      }
      for (const k of kids) if (k.isFile && !k.name.startsWith(".") && !VIDEO.test(k.name)) out.push(await file(k as FileSystemFileEntry));
    }
  }
  return out;
}
