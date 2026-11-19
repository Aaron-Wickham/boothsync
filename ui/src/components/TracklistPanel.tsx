import { useEffect, useId, useState } from "react";
import { api } from "../api/client";
import type { Job, Project, SoundCloudStatus, Tracklist } from "../api/types";
import { desktop } from "../lib/desktop";
import { describeError } from "../lib/errors";

/** The tracks shown before "+{n} more". */
const SHOWN = 12;

const trackName = (t: Tracklist["tracks"][number]) => (t.artist ? `${t.artist} – ${t.title}` : t.title);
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
  const tl = project.tracklist ?? null;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const open = !tl || editing;
  const [sc, setSc] = useState<SoundCloudStatus | null>(null);
  useEffect(() => {
    let live = true;
    // unknown stays unknown: without an answer the card just doesn't offer to connect
    void (async () => {
      try {
        const s = await api.soundcloudStatus();
        if (live && s) setSc(s);
      } catch {
        /* engine away */
      }
    })();
    return () => {
      live = false;
    };
  }, []);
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
      await api.clearTracklist(project.id);
      await onChanged();
    } catch (e) {
      setError(describeError(e, "Couldn't remove the tracklist. Try again."));
    } finally {
      setBusy(false);
    }
  }

  const fromSc = !!scLink;
  const timed = !!tl && tl.tracks.length > 1 && tl.tracks.every((t) => t.t != null);
  // every track found: listed in the order they play (a playlist isn't always), with their number in it
  const allFound = !!tl && tl.tracks.length > 0 && tl.tracks.every((t) => t.found_t != null);
  const ordered = tl ? (allFound ? [...tl.tracks].sort((x, y) => (x.found_t ?? 0) - (y.found_t ?? 0)) : tl.tracks) : [];
  const shown = more ? ordered : ordered.slice(0, SHOWN);
  const listened = !!tl && tl.tracks.some((t) => t.waveform?.length || t.file);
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
  return (
    <section className="panel panel-body stack import-tracklist" aria-labelledby={titleId}>
      <div className="row">
        <h2 id={titleId} className="grow">
          Tracklist <span className="muted tracklist-optional">Optional</span>
        </h2>
        {tl && !editing && (
          <>
            <button type="button" className="btn" disabled={readOnly || busy} onClick={() => { setText(asText(tl)); setEditing(true); }}>
              Edit
            </button>
            <button type="button" className="btn ghost danger-text" disabled={readOnly || busy} onClick={() => void remove()}>
              Remove
            </button>
          </>
        )}
      </div>
      {tl && !editing ? (
        <>
          <p>
            {`${tl.tracks.length} ${tl.tracks.length === 1 ? "track" : "tracks"}`}
            <span className="muted">{` · ${fromSc ? "from SoundCloud" : tl.source === "links" ? "from SoundCloud links" : "pasted"}${timed ? " · with start times" : ""}`}</span>
          </p>
          {!allFound && (
            <p className="muted help">
              {timed
                ? "Each song starts at its track's time, and takes its name. The chapters are ready."
                : "The set is split into exactly this many songs by how they sound, each named from the list. Check the splits on Drops."}
            </p>
          )}
          {listened && (
            <p className="muted help">
              {byFile === tl.tracks.length
                ? `All ${tl.tracks.length} found in the set by their own files, listed in the order they play: each song starts where its track takes over, and takes its name.`
                : `Found ${foundN} of ${tl.tracks.length} in the set by their sound; those name the song where they play, whatever the playlist order.`}
            </p>
          )}
          {!tl.complete && (
            <div className="stack-tight">
              <p className="drops-chip">
                {sc?.connected
                  ? "Read before SoundCloud was connected: only the first few names came. Read it again for every track."
                  : "SoundCloud's public page shares only the first few tracks; the rest read “Track n”. Connect SoundCloud below to read them all, Go+ tracks too."}
              </p>
              {sc?.connected && scLink && (
                <button type="button" className="btn" disabled={readOnly || busy} onClick={() => void reread()}>
                  {busy ? "Reading…" : "Read the playlist again"}
                </button>
              )}
            </div>
          )}
          <ol className="tracklist-rows">
            {shown.map((t, i) => (
              <li key={i}>
                {t.t != null && <span className="mono muted">{`${fmt(t.t)} `}</span>}
                {trackName(t)}
                {listened && (
                  <span className="muted">
                    {t.found_t != null
                      ? ` · plays at ${fmt(t.found_t)}${t.found_by === "file" ? " (its file)" : ""}`
                      : t.file
                        ? " · its file wasn't found in the set"
                        : t.waveform?.length
                          ? " · not found by sound"
                          : ""}
                  </span>
                )}
              </li>
            ))}
          </ol>
          {tl.tracks.length > SHOWN && (
            <button type="button" className="btn ghost" onClick={() => setMore(!more)}>
              {more ? "Show fewer" : `+${tl.tracks.length - SHOWN} more`}
            </button>
          )}
        </>
      ) : (
        <p className="muted help" id={helpId}>
          Paste what you played, one track per line (“Artist – Title”; add start times like 12:34 if you have them), a SoundCloud playlist link, or SoundCloud track links, one per line.
          MultiCut then splits the set into exactly that many songs and names every chapter.
        </p>
      )}
      {open && (
        <div className="stack-tight">
          <label htmlFor={fieldId} className="term">
            Tracks or link
          </label>
          <textarea
            id={fieldId}
            className="tracklist-field"
            rows={6}
            value={text}
            placeholder={"Fred again.. – Delilah\nDisclosure – Latch\n…or https://soundcloud.com/you/sets/your-set"}
            aria-describedby={helpId}
            disabled={readOnly || busy}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="row">
            <button type="button" className="btn" disabled={readOnly || busy || !text.trim()} onClick={() => void save()}>
              {busy ? "Reading…" : "Use this tracklist"}
            </button>
            {editing && (
              <button type="button" className="btn ghost" disabled={busy} onClick={() => { setEditing(false); setError(null); }}>
                Cancel
              </button>
            )}
          </div>
        </div>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {project.master_audio && (
        <div
          className={`stack-tight tracklist-files${over ? " drop-over" : ""}`}
          onDragOver={(e) => {
            if (readOnly || finding || copying) return;
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => void dropped(e)}
        >
          <div className="row">
            <span className="muted grow">
              {byFile && tl
                ? `${byFile} of ${tl.tracks.length} tracks placed from their files.`
                : "Have the tracks you played? MultiCut finds each one in the set by its sound: every song placed and named, surer than SoundCloud's waveforms."}
            </span>
            <button type="button" className="btn" disabled={readOnly || !!finding || !!copying} onClick={() => void addFiles()}>
              {finding ? "Finding…" : byFile ? "Add more track files…" : "Add the track files…"}
            </button>
          </div>
          {copying && (
            <p className="muted" role="status" aria-live="polite">
              {copying}
            </p>
          )}
          {finding && (
            <p className="muted" role="status" aria-live="polite">
              {`${finding.message || "Finding the tracks"} · ${Math.round(finding.progress * 100)}%`}
            </p>
          )}
          {!finding && failed?.status === "failed" && (
            <p className="field-error" role="alert">
              {`Couldn't find the tracks: ${failed.error ?? "something went wrong"}. Try again.`}
            </p>
          )}
          <p className="muted help">
            {desktop()
              ? "Or drop the files, or their folder, here. Only read, on this Mac."
              : "Or drop the files, or their folder, here. Only read, on this Mac (dropped files are copied into the project)."}
          </p>
        </div>
      )}
      {sc && <SoundCloudKey status={sc} readOnly={readOnly} onStatus={setSc} />}
    </section>
  );
}

/** Connect SoundCloud with the user's own API key, so whole playlists come through (Go+ tracks too). */
export function SoundCloudKey({ status, readOnly, onStatus }: { status: SoundCloudStatus; readOnly: boolean; onStatus: (s: SoundCloudStatus) => void }) {
  const idField = useId();
  const secretField = useId();
  const [open, setOpen] = useState(false);
  const [cid, setCid] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
      <div className="row soundcloud-key">
        <span className="grow">
          <span className="ok-text">SoundCloud connected</span>
          <span className="muted"> · whole playlists, Go+ tracks too</span>
        </span>
        <button type="button" className="btn ghost" disabled={readOnly || busy} onClick={() => void disconnect()}>
          Disconnect
        </button>
        {error && <p className="field-error" role="alert">{error}</p>}
      </div>
    );
  return (
    <div className="stack-tight soundcloud-key">
      {!open ? (
        <div className="row">
          <span className="muted grow">Read whole SoundCloud playlists, Go+ tracks too, with your own API key.</span>
          <button type="button" className="btn" disabled={readOnly} onClick={() => setOpen(true)}>
            Connect SoundCloud…
          </button>
        </div>
      ) : (
        <>
          <p className="muted help">
            Create a key on SoundCloud (needs Artist Pro):{" "}
            <a href={status.key_help} target="_blank" rel="noreferrer">
              Get an API key ›
            </a>{" "}
            Then paste its Client ID and Client Secret here. They stay on this Mac.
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
            <button type="button" className="btn ghost" disabled={busy} onClick={() => { setOpen(false); setError(null); }}>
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

/** The files of a drop, a dropped folder's own files included (one level, as the picker's folder pick). */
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
      for (const k of kids) if (k.isFile && !k.name.startsWith(".")) out.push(await file(k as FileSystemFileEntry));
    }
  }
  return out;
}
