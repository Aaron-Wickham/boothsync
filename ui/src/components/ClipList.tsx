/**
 * The clip bank (Phase 2c UX spec, Clips spec §5.1): the Clips step's list beside the video, one row per vertical
 * clip with its length, a thumbnail, its state and Open. The panel around it is `clips/ClipsListPanel`.
 */
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { api } from "../api/client";
import type { AnalysisData, Clip } from "../api/types";
import { clipLabel, hms, NAME_TOO_LONG, renameFailure } from "../lib/clipBank";
import { cleanClipName, CLIP_NAME_MAX } from "../lib/clips";
import { clipLengthLine, clipRowState } from "../lib/clipsStep";
import type { ClipUi } from "../lib/useClipBank";
import type { ClipsHook } from "../lib/useClips";
import { Icon } from "../ui/Icon";
import { useToast } from "../ui/Toast";
import { PanelMenu, type MenuItem } from "./SongMapActions";

// ---- the Clips list ---------------------------------------------------------------------------------------

interface ListProps {
  projectId: string;
  hook: ClipsHook;
  ui: ClipUi;
  data: AnalysisData | null;
  isCurrent: (c: Clip) => boolean;
  onJump: (c: Clip) => void;
  onPlay: (c: Clip) => void;
  /** open the clip (/p/:id/clips/:clipId) */
  onOpen: (c: Clip) => void;
  /** the thumbnail's stand-in colour (no picture yet, or it would not load): the camera on screen at the clip's start */
  thumbColor: (c: Clip) => string;
  say: (text: string) => void;
  /** the row to focus when `token` changes (Show in clips, ⇧C) */
  focusReq: { id: string | null; token: number };
}

/** Best first (the engine's rank: how big the drop lands, the build into it), then the clips without a rank in set order. */
export const bestFirst = (a: Clip, b: Clip) => (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER) || a.start - b.start || a.end - b.end;
/** The clip to post first: rank 1, once there is another to be better than. */
export const bestClip = (clips: Clip[]): string | null => (clips.some((c) => c.rank === 2) ? (clips.find((c) => c.rank === 1)?.id ?? null) : null);

/** A tile's name in two parts: the song, and what follows its last " · " ("Drop 2", "0:12–1:36"), which a long song must never hide. */
export function tileName(name: string): { song: string; part: string } {
  const at = name.lastIndexOf(" · ");
  return at > 0 ? { song: name.slice(0, at), part: name.slice(at + 3) } : { song: name, part: "" };
}

/** The automatic name a blank field returns to: a drop clip's "{song} · Drop n", a range clip's time range. */
const blankHelp = (c: Clip, autoName: string) => (c.source === "drop" ? `${autoName} if left empty.` : `${hms(c.start)}–${hms(c.end)} if left empty.`);

/** The automatic name a clip left empty goes back to: "{Song} · Drop {n}", or "Drop at m:ss" once its drop is gone. */
export function clipAutoName(c: Clip): string {
  if (c.auto_name) return c.name;
  if (c.source === "drop" && c.song_label && c.drop_n !== null) return `${c.song_label} · Drop ${c.drop_n}`;
  if (c.source === "drop" && c.drop_t !== null) return `Drop at ${Math.floor(c.drop_t / 60)}:${String(Math.floor(c.drop_t % 60)).padStart(2, "0")}`;
  return c.name;
}

/** A clip's name, being typed: ↵ or leaving the field saves, Esc gives up. It grows to a second line, so a long name shows whole. */
export function RenameField({ clip, autoName, hook, say = () => {}, onDone }: { clip: Clip; autoName: string; hook: ClipsHook; say?: (t: string) => void; onDone: (saved: boolean) => void }) {
  const [value, setValue] = useState(clip.name);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const skip = useRef(false);
  const id = useId();
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const commit = async () => {
    const clean = cleanClipName(value);
    if (!clean) return setErr(NAME_TOO_LONG);
    if (clean.name === null ? clip.auto_name : clean.name === clip.name) return onDone(false);
    const ok = await hook.rename(clip.id, clean.name);
    const out = hook.lastOutcome();
    if (!ok) return setErr(renameFailure(out.error) === NAME_TOO_LONG ? NAME_TOO_LONG : "Not saved. Press ↵ to try again.");
    say(`Renamed clip to ${out.clips.find((c) => c.id === clip.id)?.name ?? value.trim()}.`);
    onDone(true);
  };
  return (
    <div className="stack-tight clip-rename">
      <textarea
        ref={input}
        className="input name-input"
        rows={1}
        aria-label="Clip name"
        aria-describedby={err ? `${id}-e` : `${id}-h`}
        aria-invalid={err ? true : undefined}
        value={value}
        maxLength={CLIP_NAME_MAX}
        placeholder={clip.source === "drop" ? autoName : `${hms(clip.start)}–${hms(clip.end)}`}
        onChange={(e) => {
          setValue(e.target.value.replace(/\n/g, " "));
          setErr(null);
        }}
        onBlur={() => {
          if (skip.current) skip.current = false;
          else void commit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            skip.current = true;
            void commit().then(() => (skip.current = false));
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            skip.current = true;
            onDone(false);
          }
        }}
      />
      {err ? (
        <p id={`${id}-e`} className="save-state danger-text" role="alert">
          {err}
        </p>
      ) : (
        <p id={`${id}-h`} className="muted hint">
          {blankHelp(clip, autoName)}
        </p>
      )}
    </div>
  );
}

/** The rows, best first (`bestFirst`). Keys on the list: ↑ ↓ move, ↵ jumps (the button), R renames, ⌫ deletes. */
/** A 9:16 picture of the clip's first cut; the camera's colour while there is none or it fails to load. */
function ClipThumb({ projectId, clip, color }: { projectId: string; clip: Clip; color: string }) {
  const key = clip.thumb_key ?? null;
  const [failed, setFailed] = useState<string | null>(null); // the key that failed: a new key tries again
  const show = key !== null && failed !== key;
  return (
    <span className="clip-thumb" data-testid="clip-thumb" aria-hidden="true" style={{ "--thumb-cam": color } as CSSProperties}>
      {show && <img src={api.clipThumbUrl(projectId, clip.id, key)} alt="" decoding="async" onError={() => setFailed(key)} />}
    </span>
  );
}

/** The tile grid is two across (styles: .clip-list). */
const GRID_COLS = 2;

export function ClipList({ projectId, hook, ui, data, isCurrent, onJump, onPlay, onOpen, thumbColor, say, focusReq }: ListProps) {
  const rows = [...hook.clips].sort(bestFirst);
  const best = bestClip(hook.clips);
  const root = useRef<HTMLDivElement>(null);
  const empty = useRef<HTMLParagraphElement>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [delFail, setDelFail] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<{ id: string | null; n: number }>({ id: null, n: 0 });
  const blocked = ui.blocked;

  const focusRow = (id: string) => root.current?.querySelector<HTMLElement>(`[data-clip-id="${id}"] .clip-main`)?.focus();
  useEffect(() => {
    if (focusReq.token === 0) return;
    const id = focusReq.id ?? rows[0]?.id;
    if (id) focusRow(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusReq.token]);
  useEffect(() => {
    if (focusId.n === 0) return;
    if (focusId.id) focusRow(focusId.id);
    else empty.current?.focus();
  }, [focusId]);

  const autoName = clipAutoName;
  // "Clip deleted · Undo": the toast belongs to that one delete. It goes as soon as the clips change again, so its
  // Undo (the clip bank's own undo, whatever was edited elsewhere since) can only bring that clip back.
  const toast = useToast();
  const deleted = useRef<{ dismiss: () => void; at: number | null | undefined } | null>(null);
  const bank = useRef(hook);
  bank.current = hook;
  useEffect(() => {
    const d = deleted.current;
    if (!d) return;
    if (d.at === undefined) d.at = hook.undoAt; // the delete's own step has landed
    else if (hook.undoAt !== d.at) {
      d.dismiss?.();
      deleted.current = null;
    }
  }, [hook.undoAt]);
  useEffect(
    () => () => {
      deleted.current?.dismiss?.();
    },
    [],
  );

  const del = async (c: Clip) => {
    if (blocked) return say(blocked);
    const i = rows.findIndex((r) => r.id === c.id);
    const next = rows[i + 1] ?? rows[i - 1] ?? null;
    setDelFail(null);
    const ok = await hook.remove(c.id);
    if (!ok) return setDelFail(c.id);
    say(`Deleted clip ${c.name}. ⌘Z brings it back.`);
    deleted.current?.dismiss?.();
    const dismiss = toast(`Clip “${c.name}” deleted`, {
      action: {
        label: "Undo",
        onClick: () => {
          const d = deleted.current;
          deleted.current = null;
          if (d && (d.at === undefined || bank.current.undoAt === d.at)) void bank.current.undo();
        },
      },
    });
    deleted.current = { dismiss, at: undefined };
    setFocusId((f) => ({ id: next?.id ?? null, n: f.n + 1 }));
  };
  const startRename = (c: Clip) => {
    if (blocked) return say(blocked);
    setRenaming(c.id);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (!(e.target as HTMLElement).classList.contains("clip-main") || e.metaKey || e.ctrlKey || e.altKey) return;
    const row = (e.target as HTMLElement).closest<HTMLElement>("[data-clip-id]");
    const id = row?.dataset.clipId;
    const c = rows.find((r) => r.id === id);
    if (!c) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      // a grid of tiles, two across: ← → move one, ↑ ↓ a row
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : e.key === "ArrowDown" ? GRID_COLS : -GRID_COLS;
      const n = rows[rows.indexOf(c) + step];
      if (n) focusRow(n.id);
    } else if (e.key === "Enter") {
      e.stopPropagation(); // the button's own click jumps
    } else if (e.code === "KeyR" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      startRename(c);
    } else if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) void del(c);
    }
  };

  if (hook.status === "loading")
    return (
      <div className="stack-tight" aria-busy="true" data-testid="clips-loading">
        <span className="skeleton clip-skeleton" />
        <span className="skeleton clip-skeleton" />
      </div>
    );
  if (hook.status === "failed")
    return (
      <div className="notice error">
        <p className="grow">Couldn't load clips.</p>
        <button type="button" className="btn" onClick={() => void hook.refetch()}>
          Try again
        </button>
      </div>
    );
  if (!rows.length)
    return (
      <p ref={empty} tabIndex={-1} className="muted clip-empty">
        No clips yet
      </p>
    );
  return (
    <div ref={root} role="list" className="clip-list" aria-label="Clips" onKeyDown={onKeyDown}>
      {rows.map((c) => {
        const cur = isCurrent(c);
        const state = clipRowState(c);
        const menu: MenuItem[] = [
          { label: "Open", run: () => onOpen(c) },
          { label: "Jump to", run: () => onJump(c) },
          { label: "Play from start", run: () => onPlay(c) },
          { label: "Rename", edit: true, run: () => startRename(c) },
          { label: "Delete", edit: true, danger: true, run: () => void del(c) },
        ];
        return (
          <div key={c.id} role="listitem" aria-label={c.name} className={`clip-row clip-tile${cur ? " current" : ""}`} data-clip-id={c.id} aria-current={cur ? "true" : undefined}>
            <div className="clip-line">
              <ClipThumb projectId={projectId} clip={c} color={thumbColor(c)} />
              {renaming === c.id ? (
                <RenameField
                  clip={c}
                  autoName={autoName(c)}
                  hook={hook}
                  say={say}
                  onDone={() => {
                    setRenaming(null);
                    setTimeout(() => focusRow(c.id));
                  }}
                />
              ) : (
                // the whole tile opens the clip (↵ too); its name is renamed with the pencil beside it (or R), never by a
                // double-click the first click of which already opened the clip
                <button type="button" className="clip-main" aria-label={`Open ${clipLabel(c, data)}${c.id === best ? ", best clip" : ""}, ${state.text}`} onClick={() => onOpen(c)}>
                  <span className="clip-cap">
                    {c.id === best && <span className="clip-best" title="The biggest drop and build in this set">Best</span>}
                    <span className="clip-name clamp" title={c.name}>{tileName(c.name).song}</span>
                    {tileName(c.name).part && <span className="clip-part">{tileName(c.name).part}</span>}
                    <span className="clip-facts muted mono-times">
                      {clipLengthLine(c)}
                      <span className={`clip-dot ${state.tone}`} title={state.text} />
                    </span>
                  </span>
                </button>
              )}
              {renaming !== c.id && (
                <button type="button" className="btn ghost icon-btn clip-rename-btn" aria-label={`Rename ${c.name}`} title="Rename (R)" disabled={!!blocked} onClick={() => startRename(c)}>
                  <Icon name="rename" size={14} />
                </button>
              )}
              <PanelMenu items={menu} readOnly={!!blocked} reason={blocked ?? ""} label={`Actions for ${c.name}`} />
            </div>
            {c.drop_missing && (
              <p className="reason info">
                <span className="wi info" aria-hidden="true">
                  ⓘ
                </span>
                <span className="sr-only">Note: </span>
                <span>Its drop is gone from the song map.</span>
              </p>
            )}
            {delFail === c.id && (
              <p className="save-state danger-text" role="alert">
                Not deleted.{" "}
                <button type="button" className="btn ghost inline-btn danger-text" onClick={() => void del(c)}>
                  Try again
                </button>
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
