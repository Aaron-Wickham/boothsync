import { useEffect, useId, useState, type ReactNode, type RefObject } from "react";
import type { Fps } from "../api/types";
import { describeError } from "../lib/errors";
import { frameS as frameOf, offsetFromMarks, startsText } from "../lib/syncReview";
import { formatOffset, formatTimecode, parseOffset } from "../lib/timecode";
import { Disclosure } from "../ui/Panel";
import { TimeBar } from "./CheckPointStrip";
import ConfirmDialog from "./ConfirmDialog";

const FORMAT_ERROR = "Use H:MM:SS.mmm, e.g. -0:00:07.250";
const REPLACE_COPY = "This replaces BoothSync's sync for this recording. Sync it again to get that back.";
const SAVE_ERROR = "Couldn't save the offset. Try again.";
/** PageUp/PageDown on the two scrubs: one second, to get close before stepping frames. */
const BIG_STEP_S = 1;

/** "1:04.7 early" / "0:02.0 late" / "with the master". */
const earlyLate = (offsetS: number) =>
  startsText(offsetS).replace(/ before the master$/, " early").replace(/ after the master$/, " late").replace(/^With/, "with");

/** "0:18:42.300 · 00:18:42;09": ms for the value, drop-frame timecode for the frame it lands on. */
export const timeAndTc = (t: number, fps: Fps) => `${formatOffset(t)} · ${formatTimecode(Math.max(0, t), fps)}`;

interface TypedProps {
  replacesFit: boolean;
  current: number | null;
  disabled: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onSubmit: (offset: number) => void;
  saving: boolean;
}

/** The number, for someone who already knows it. Submits through the flow's save (and its confirm). */
function TypedOffset({ replacesFit, current, disabled, inputRef, onSubmit, saving }: TypedProps) {
  const inputId = useId();
  const helpId = useId();
  const errId = useId();
  const [text, setText] = useState(current === null ? "" : formatOffset(current));
  const [formatError, setFormatError] = useState(false);
  useEffect(() => {
    setText(current === null ? "" : formatOffset(current));
  }, [current]);

  const submit = () => {
    const t = parseOffset(text);
    if (t === null) {
      setFormatError(true);
      inputRef.current?.focus();
      return;
    }
    setFormatError(false);
    onSubmit(t);
  };
  const describedBy = [helpId, formatError ? errId : null].filter(Boolean).join(" ");
  return (
    <form
      className="stack typed-offset"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="field">
        <label htmlFor={inputId} title="Offset: the master time at the recording's start">
          Offset<span className="sr-only"> (master time at recording start)</span>
        </label>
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
            title="Negative if the camera started before the master."
            disabled={disabled}
            aria-invalid={formatError || undefined}
            aria-describedby={describedBy}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => setFormatError(text.trim() !== "" && parseOffset(text) === null)}
          />
          <button type="submit" className="btn" disabled={disabled || saving}>
            {saving ? "Saving…" : "Set offset"}
          </button>
        </div>
        <p id={helpId} className="sr-only">
          Negative if the camera started before the master.
        </p>
        {formatError && (
          <p id={errId} className="field-error">
            {FORMAT_ERROR}
          </p>
        )}
      </div>
    </form>
  );
}

interface Props {
  /** The camera's name, for the confirm before replacing a fit. */
  cameraLabel: string;
  /** The engine has a fit for this recording (ok / needs review): ask before replacing it. */
  replacesFit: boolean;
  /** Prefill for the typed field: the current offset when one was set by hand. */
  current: number | null;
  fps: Fps;
  /** The camera picture at `camT` (the inspector's ProxyFrame). */
  frame: ReactNode;
  /** The master trace around `masterT` (the inspector's waveform). */
  masterView: ReactNode;
  camT: number;
  camDurationS: number;
  onCamT: (t: number) => void;
  masterT: number;
  masterDurationS: number;
  onMasterT: (t: number) => void;
  playing: boolean;
  canPlay: boolean;
  onPlay: () => void;
  /** Why Play is off (no master, master offline), shown beside it. */
  playReason: string | null;
  playError: string | null;
  disabled: boolean;
  onSave: (offsetS: number) => Promise<void>;
  inputRef: RefObject<HTMLInputElement | null>;
  typedOpen: boolean;
  onTypedOpen: (open: boolean) => void;
  /** Leave the flow: "Back to listening" on a camera with audio, "Close" on a silent one; null when it must be lined up. */
  onBack: { label: string; onClick: () => void } | null;
}

/**
 * Line up by hand: step the camera to one moment you can see, move the master to where you hear it,
 * and the offset is master − camera. The typed number is folded underneath.
 */
export default function LineUpByHand(props: Props) {
  const { replacesFit, fps, camT, masterT, disabled, onSave } = props;
  const frame = frameOf(fps);
  // "moved at least once" in this flow: against where each started when it opened
  const [start] = useState({ camT, masterT });
  const [camMoved, setCamMoved] = useState(false);
  const [masterMoved, setMasterMoved] = useState(false);
  if (!camMoved && camT !== start.camT) setCamMoved(true);
  if (!masterMoved && masterT !== start.masterT) setMasterMoved(true);
  const ready = camMoved && masterMoved;
  const offset = offsetFromMarks(masterT, camT);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** The offset waiting on the replace-fit confirm, and whether it was typed (numbers) or marked (plain words). */
  const [confirming, setConfirming] = useState<{ t: number; typed: boolean } | null>(null);

  async function save(t: number) {
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(t);
      setConfirming(null);
    } catch (e) {
      setSaveError(describeError(e, SAVE_ERROR, { plainOnly: true }));
    } finally {
      setSaving(false);
    }
  }
  const submitWith = (typed: boolean) => (t: number) => (replacesFit ? setConfirming({ t, typed }) : void save(t));
  const submit = submitWith(false);

  return (
    <div className="line-up stack">
      <p className="line-up-ask" title="Find one thing you can see happen on this camera and hear on the master: a clap, a hand hitting the deck, the drop landing on the lights.">
        Find one moment you can <b>see</b> and <b>hear</b>: a clap, a drop.
      </p>
      <div className="line-up-steps">
        <div className="line-up-step stack">
          <h3 className="step-head">
            <span className="step-num" aria-hidden="true">
              1
            </span>
            Camera<span className="sr-only">: step this camera to the moment</span>
          </h3>
          {props.frame}
          <div className="scrub" title="Click to get close, then step frame by frame (← →).">
            <TimeBar value={camT} durationS={props.camDurationS} label="Camera time" step={frame} bigStep={BIG_STEP_S} valueText={formatOffset(camT)} disabled={disabled} onPick={props.onCamT} />
          </div>
        </div>
        <div className="line-up-step stack">
          <h3 className="step-head">
            <span className="step-num" aria-hidden="true">
              2
            </span>
            Master<span className="sr-only">: move the master to where you hear it</span>
          </h3>
          {props.masterView}
          <TimeBar value={masterT} durationS={props.masterDurationS} label="Master time" step={frame} bigStep={BIG_STEP_S} valueText={formatOffset(masterT)} disabled={disabled} onPick={props.onMasterT} />
          {/* the timecode never breaks in two: when the half is narrow it drops whole under the button */}
          <div className="row wrap">
            <button type="button" className="btn" data-space="audition" aria-pressed={props.playing} title="Space" disabled={!props.canPlay} onClick={props.onPlay}>
              <span aria-hidden="true">{props.playing ? "■" : "▶"}</span> {props.playing ? "Stop" : "Play from here"}
            </button>
            <span className="mono muted nowrap">{`master ${timeAndTc(masterT, fps)}`}</span>
            {props.playReason && <span className="muted">{props.playReason}</span>}
          </div>
          {props.playError && (
            <p className="field-error" role="alert">
              {props.playError}
            </p>
          )}
        </div>
      </div>
      <div className="row line-up-go">
        <button type="button" className="btn primary" disabled={!ready || disabled || saving} onClick={() => submit(offset)}>
          {saving && confirming === null ? "Saving…" : "These line up"}
        </button>
        {ready ? (
          <span className="muted" title={`The camera will start ${startsText(offset).replace(/^With/, "with")}.`}>
            <span aria-hidden="true">{`Starts ${earlyLate(offset)}`}</span>
            <span className="sr-only">{`The camera will start ${startsText(offset).replace(/^With/, "with")}.`}</span>
          </span>
        ) : (
          <span className="muted">Move both to the same moment first.</span>
        )}
        {props.onBack && (
          <button type="button" className="btn ghost" onClick={props.onBack.onClick}>
            {props.onBack.label}
          </button>
        )}
      </div>
      {saveError && confirming === null && (
        <p className="field-error" role="alert">
          {saveError}
        </p>
      )}
      <Disclosure title="Type an offset instead" summary="if you already know the number" open={props.typedOpen} onOpenChange={props.onTypedOpen}>
        <TypedOffset replacesFit={replacesFit} current={props.current} disabled={disabled} inputRef={props.inputRef} onSubmit={submitWith(true)} saving={saving} />
      </Disclosure>

      {confirming !== null && (
        <ConfirmDialog
          title={confirming.typed ? "Set this offset by hand?" : `Line up ${props.cameraLabel} by hand?`}
          confirmLabel={confirming.typed ? "Set offset" : "Line up by hand"}
          busyLabel="Saving…"
          busy={saving}
          error={saveError}
          onConfirm={() => void save(confirming.t)}
          onCancel={() => {
            setConfirming(null);
            setSaveError(null);
          }}
        >
          {confirming.typed ? `${formatOffset(confirming.t)}. ${REPLACE_COPY}` : `The camera will start ${startsText(confirming.t).replace(/^With/, "with")}. ${REPLACE_COPY}`}
        </ConfirmDialog>
      )}
    </div>
  );
}
