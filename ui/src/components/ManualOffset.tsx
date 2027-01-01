import { useEffect, useId, useState, type ReactNode, type RefObject } from "react";
import type { Fps } from "../api/types";
import { describeError } from "../lib/errors";
import { shown, typed } from "../lib/setClock";
import { frameS as frameOf, offsetFromMarks, startsText } from "../lib/syncReview";
import { formatOffset, formatStart, parseOffset } from "../lib/timecode";
import { signedTimecode } from "../lib/timeline";
import { Disclosure } from "../ui/Panel";
import { TimeBar } from "./CheckPointStrip";
import { Icon } from "../ui/Icon";
import ConfirmDialog from "./ConfirmDialog";

const FORMAT_ERROR = "Use minutes and seconds, like -0:07.3";
const REPLACE_COPY = "This replaces BoothSync's sync for this recording. Sync it again to get that back.";
const SAVE_ERROR = "Couldn't save the start time. Try again.";
/** PageUp/PageDown on the two scrubs: one second, to get close before stepping frames. */
const BIG_STEP_S = 1;

/** "1:05 before the music" / "2.0 s after the music" / "with the music". */
const starts = (offsetS: number) => startsText(offsetS).replace(/^With/, "with");

/** "18:42.300", or "1:02:42.300" past an hour: to the millisecond, so a one-frame step shows. */
export const plainTime = (t: number) => formatOffset(t).replace(/^0:0?(?=\d)/, "");

/** What is typed, in seconds of the music; null when it isn't a time. */
const onMusic = (text: string): number | null => {
  const t = parseOffset(text);
  return t === null ? null : typed(t);
};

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
  const [text, setText] = useState(current === null ? "" : formatStart(shown(current)));
  const [formatError, setFormatError] = useState(false);
  useEffect(() => {
    setText(current === null ? "" : formatStart(shown(current)));
  }, [current]);

  const submit = () => {
    // the field shows tenths: left as it was, it means the start time already saved, to the millisecond
    const t = current !== null && text.trim() === formatStart(shown(current)) ? current : onMusic(text);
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
        <label htmlFor={inputId} title="Start time: where the recording starts in the music">
          Start time<span className="sr-only"> (where the recording starts in the music)</span>
        </label>
        {replacesFit && <p className="hint">{REPLACE_COPY}</p>}
        <div className="row">
          <input
            ref={inputRef}
            id={inputId}
            className="input offset-input"
            value={text}
            placeholder="-0:07.3"
            inputMode="decimal"
            autoComplete="off"
            title="Negative if it started before the music."
            disabled={disabled}
            aria-invalid={formatError || undefined}
            aria-describedby={describedBy}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => setFormatError(text.trim() !== "" && parseOffset(text) === null)}
          />
          <button type="submit" className="btn" disabled={disabled || saving}>
            {saving ? "Saving…" : "Set start time"}
          </button>
        </div>
        <p id={helpId} className="sr-only">
          Negative if it started before the music.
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
  /** A room sound, not a camera: `frame` is its waveform, and it can be heard on its own. */
  room?: { playing: boolean; canPlay: boolean; onPlay: () => void };
}

/**
 * Line up by hand: step the camera to one moment you can see, move the master to where you hear it,
 * and the offset is master − camera. The typed number is folded underneath.
 */
export default function LineUpByHand(props: Props) {
  const { replacesFit, fps, camT, masterT, disabled, onSave, room } = props;
  const thing = room ? "room sound" : "camera";
  const frame = frameOf(fps);
  // "moved at least once" in this flow: against where each started when it opened. One is enough: the other
  // may be on the moment already
  const [start] = useState({ camT, masterT });
  const [ready, setReady] = useState(false);
  if (!ready && (camT !== start.camT || masterT !== start.masterT)) setReady(true);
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
      {room ? (
        <p className="line-up-ask" title="Find one thing you can hear in both: the first beat after a break, a drop.">
          Find one moment you can hear in <b>both</b>: a drop, a first beat.
        </p>
      ) : (
        <p className="line-up-ask" title="Find one thing you can see happen on this camera and hear in the music: a clap, a hand hitting the deck, the drop landing on the lights.">
          Find one moment you can <b>see</b> and <b>hear</b>: a clap, a drop.
        </p>
      )}
      <div className="line-up-steps">
        <div className="line-up-step stack">
          <h3 className="step-head">
            <span className="step-num" aria-hidden="true">
              1
            </span>
            {room ? "Room" : "Camera"}
            <span className="sr-only">{`: step this ${thing} to the moment`}</span>
          </h3>
          {props.frame}
          <div className="scrub" title="Click to get close, then step frame by frame (← →).">
            <TimeBar value={camT} durationS={props.camDurationS} label={room ? "Room time" : "Camera time"} step={frame} bigStep={BIG_STEP_S} valueText={plainTime(camT)} disabled={disabled} onPick={props.onCamT} />
          </div>
          {room && (
            <div className="row wrap">
              <button type="button" className="btn" aria-pressed={room.playing} disabled={!room.canPlay} aria-label={room.playing ? "Stop the room sound" : "Play the room sound from here"} onClick={room.onPlay}>
                <Icon name={room.playing ? "stop" : "play"} /> {room.playing ? "Stop" : "Play from here"}
              </button>
              <span className="t-caption nowrap">{`Room ${plainTime(camT)}`}</span>
            </div>
          )}
        </div>
        <div className="line-up-step stack">
          <h3 className="step-head">
            <span className="step-num" aria-hidden="true">
              2
            </span>
            Music<span className="sr-only">: move the music to where you hear it</span>
          </h3>
          {props.masterView}
          <TimeBar value={masterT} durationS={props.masterDurationS} label="Music time" from={shown(0)} step={frame} bigStep={BIG_STEP_S} valueText={plainTime(shown(masterT))} disabled={disabled} onPick={props.onMasterT} />
          {/* the timecode never breaks in two: when the half is narrow it drops whole under the button */}
          <div className="row wrap">
            <button type="button" className="btn" aria-pressed={props.playing} title="Space" disabled={!props.canPlay} onClick={props.onPlay}>
              <Icon name={props.playing ? "stop" : "play"} /> {props.playing ? "Stop" : "Play from here"}
            </button>
            <span className="t-caption nowrap" title={`Timecode ${signedTimecode(shown(masterT), fps)}`}>{`Music ${plainTime(shown(masterT))}`}</span>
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
          <span className="muted" title={`The ${thing} will start ${starts(offset)}.`}>
            <span aria-hidden="true">{`Starts ${starts(offset)}`}</span>
            <span className="sr-only">{`The ${thing} will start ${starts(offset)}.`}</span>
          </span>
        ) : (
          <span className="muted">Find the same moment in both first.</span>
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
      <Disclosure title="Type the start time instead" summary="if you already know the number" open={props.typedOpen} onOpenChange={props.onTypedOpen}>
        <TypedOffset replacesFit={replacesFit} current={props.current} disabled={disabled} inputRef={props.inputRef} onSubmit={submitWith(true)} saving={saving} />
      </Disclosure>

      {confirming !== null && (
        <ConfirmDialog
          title={confirming.typed ? "Set this start time by hand?" : `Line up ${props.cameraLabel} by hand?`}
          confirmLabel={confirming.typed ? "Set start time" : "Line up by hand"}
          busyLabel="Saving…"
          busy={saving}
          error={saveError}
          onConfirm={() => void save(confirming.t)}
          onCancel={() => {
            setConfirming(null);
            setSaveError(null);
          }}
        >
          {confirming.typed ? `${formatStart(shown(confirming.t), true)}. ${REPLACE_COPY}` : `The ${thing} will start ${starts(confirming.t)}. ${REPLACE_COPY}`}
        </ConfirmDialog>
      )}
    </div>
  );
}
