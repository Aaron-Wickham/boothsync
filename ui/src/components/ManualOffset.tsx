import { useEffect, useId, useState, type RefObject } from "react";
import type { Fps } from "../api/types";
import { describeError } from "../lib/errors";
import { frameS as frameOf, offsetFromMarks } from "../lib/syncReview";
import { formatOffset, formatTimecode, parseOffset } from "../lib/timecode";
import ConfirmDialog from "./ConfirmDialog";

const FORMAT_ERROR = "Use H:MM:SS.mmm, e.g. -0:00:07.250";
const REPLACE_COPY = "This replaces the engine's offset and drift. Re-run sync to restore it.";

/** "0:18:42.300 · 00:18:42;09": ms for the value, drop-frame timecode for the frame it lands on. */
export const timeAndTc = (t: number, fps: Fps) => `${formatOffset(t)} · ${formatTimecode(Math.max(0, t), fps)}`;

interface TimeFieldProps {
  label: string;
  /** "master" or "camera": names the Mark button. */
  what: string;
  value: number;
  fps: Fps;
  mark: number | null;
  disabled?: boolean;
  onChange: (t: number) => void;
  onMark: () => void;
}

/** A mono time you can type (coarse) and step one frame at a time (fine). Commits on Enter or blur. */
function TimeField({ label, what, value, fps, mark, disabled, onChange, onMark }: TimeFieldProps) {
  const id = useId();
  const errId = useId();
  const frame = frameOf(fps);
  const [text, setText] = useState(formatOffset(value));
  const [bad, setBad] = useState(false);
  useEffect(() => {
    setText(formatOffset(value));
    setBad(false);
  }, [value]);
  const commit = () => {
    const t = parseOffset(text);
    if (t === null || t < 0) setBad(true);
    else {
      setBad(false);
      onChange(t);
    }
  };
  return (
    <div className="time-field">
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <div className="row">
        <button type="button" className="btn ghost" data-space="audition" aria-label={`${label} back 1 frame`} disabled={disabled} onClick={() => onChange(Math.max(0, value - frame))}>
          ◀
        </button>
        <input
          id={id}
          className="input mono time-input"
          value={text}
          disabled={disabled}
          aria-invalid={bad || undefined}
          aria-describedby={bad ? errId : undefined}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
        />
        <button type="button" className="btn ghost" data-space="audition" aria-label={`${label} forward 1 frame`} disabled={disabled} onClick={() => onChange(value + frame)}>
          ▶
        </button>
        <button type="button" className="btn" data-space="audition" disabled={disabled} onClick={onMark}>
          {mark === null ? `Mark ${what}` : `Re-mark ${what}`}
        </button>
      </div>
      <span className="mono muted hint">{formatTimecode(Math.max(0, value), fps)}</span>
      {mark !== null && <span className="mono hint">{`Marked ${timeAndTc(mark, fps)}`}</span>}
      {bad && (
        <p id={errId} className="field-error">
          {FORMAT_ERROR}
        </p>
      )}
    </div>
  );
}

interface Props {
  /** Recording needs an offset (no audio): open, with the explanation, no disclosure. */
  needsOffset: boolean;
  /** The engine has a fit for this recording (ok / needs review): ask before replacing it. */
  replacesFit: boolean;
  open: boolean;
  onToggle: () => void;
  /** Prefill: the current effective offset when one was set by hand. */
  current: number | null;
  fps: Fps;
  masterT: number;
  camT: number;
  onMasterT: (t: number) => void;
  onCamT: (t: number) => void;
  disabled: boolean;
  onSave: (offsetS: number) => Promise<void>;
  inputRef: RefObject<HTMLInputElement | null>;
}

export default function ManualOffset(props: Props) {
  const { needsOffset, replacesFit, open, onToggle, current, fps, masterT, camT, onMasterT, onCamT, disabled, onSave, inputRef } = props;
  const inputId = useId();
  const helpId = useId();
  const errId = useId();
  const [text, setText] = useState(current === null ? "" : formatOffset(current));
  const [formatError, setFormatError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [masterMark, setMasterMark] = useState<number | null>(null);
  const [cameraMark, setCameraMark] = useState<number | null>(null);

  useEffect(() => {
    setText(current === null ? "" : formatOffset(current));
  }, [current]);

  const fromMarks = masterMark !== null && cameraMark !== null ? offsetFromMarks(masterMark, cameraMark) : null;

  async function save(offset: number) {
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      await onSave(offset);
      setText(formatOffset(offset));
      setSaved(true);
      setConfirming(null);
    } catch (e) {
      setSaveError(describeError(e, "Couldn't save the offset. Try again."));
    } finally {
      setSaving(false);
    }
  }

  const submit = () => {
    const t = parseOffset(text);
    if (t === null) {
      setFormatError(true);
      inputRef.current?.focus();
      return;
    }
    setFormatError(false);
    if (replacesFit) setConfirming(t);
    else void save(t);
  };

  const useMarks = () => {
    if (fromMarks === null) return;
    setText(formatOffset(fromMarks));
    setFormatError(false);
    setSaved(false);
    inputRef.current?.focus();
  };

  const describedBy = [helpId, formatError ? errId : null].filter(Boolean).join(" ");
  const body = (
    <div className="manual stack">
      {needsOffset && <p>No audio in this recording. Set where it starts on the master.</p>}
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="field">
          <label htmlFor={inputId}>Offset (master time at recording start)</label>
          {replacesFit && <p className="hint">{REPLACE_COPY}</p>}
          <div className="row">
            <input
              ref={inputRef}
              id={inputId}
              className="input mono offset-input"
              value={text}
              placeholder="-0:00:07.250"
              inputMode="decimal"
              autoComplete="off"
              disabled={disabled}
              aria-invalid={formatError || undefined}
              aria-describedby={describedBy}
              onChange={(e) => {
                setText(e.target.value);
                setSaved(false);
              }}
              onBlur={() => setFormatError(text.trim() !== "" && parseOffset(text) === null)}
            />
            <button type="submit" className="btn" disabled={disabled || saving}>
              {saving ? "Saving…" : "Set offset"}
            </button>
            {saved && (
              <span className="muted" role="status">
                Saved
              </span>
            )}
          </div>
          <p id={helpId} className="hint">
            Negative when the camera started before the master.
          </p>
          {formatError && (
            <p id={errId} className="field-error">
              {FORMAT_ERROR}
            </p>
          )}
          {saveError && confirming === null && (
            <p className="field-error" role="alert">
              {saveError}
            </p>
          )}
        </div>
      </form>
      <fieldset className="marks">
        <legend>Or line up a moment you can see and hear (a clap, a light hit):</legend>
        <div className="row marks-row">
          <TimeField label="Master time" what="master" value={masterT} fps={fps} mark={masterMark} disabled={disabled} onChange={onMasterT} onMark={() => setMasterMark(masterT)} />
          <TimeField label="Camera time" what="camera" value={camT} fps={fps} mark={cameraMark} disabled={disabled} onChange={onCamT} onMark={() => setCameraMark(camT)} />
        </div>
        <div className="row">
          <span className="muted">Offset from marks:</span>
          <span className="mono">{fromMarks === null ? "—" : formatOffset(fromMarks)}</span>
          <button type="button" className="btn" disabled={disabled || fromMarks === null} onClick={useMarks}>
            Use this offset
          </button>
          {(masterMark !== null || cameraMark !== null) && (
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                setMasterMark(null);
                setCameraMark(null);
              }}
            >
              Clear marks
            </button>
          )}
        </div>
        {fromMarks === null && <p className="hint">{masterMark === null ? "Mark the moment on the master" : "Mark the same moment on the camera"} to get an offset.</p>}
      </fieldset>
    </div>
  );

  const dialog = confirming !== null && (
    <ConfirmDialog
      title="Set this offset by hand?"
      confirmLabel="Set offset"
      busyLabel="Saving…"
      busy={saving}
      error={saveError}
      onConfirm={() => void save(confirming)}
      onCancel={() => {
        setConfirming(null);
        setSaveError(null);
      }}
    >
      {`${formatOffset(confirming)}. ${REPLACE_COPY}`}
    </ConfirmDialog>
  );

  if (needsOffset)
    return (
      <>
        {body}
        {dialog}
      </>
    );
  return (
    <div className="disclosure">
      <button type="button" className="btn ghost" aria-expanded={open} onClick={onToggle}>
        Set offset by hand {open ? "▾" : "▸"}
      </button>
      {open && body}
      {dialog}
    </div>
  );
}
