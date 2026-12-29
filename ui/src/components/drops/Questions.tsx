import { Icon } from "../../ui/Icon";
import type { EffectiveDrop } from "../../api/types";
import { fmtShort } from "../../lib/songMap";
import type { Edit } from "../../lib/songMapEdit";
import { Button, IconButton } from "../../ui/Button";
import { Row } from "../../ui/Row";
import { KeyHint } from "../../ui/KeyHint";

/** A suggestion: a possible drop (a maybe, or one a track's file passed over), or a bass jump with no drop marked. */
export type Suggestion = { t: number; what: string; drop: EffectiveDrop | null };

interface DropProps {
  d: EffectiveDrop;
  /** the edit that puts it on the beat first, if one is needed */
  snap: Edit | null;
  /** off the beat, and nothing to snap to */
  cantKeep: boolean;
  /** the map can't be changed now */
  locked: boolean;
  yes: () => void;
  no: () => void;
  move: (dir: 1 | -1) => void;
}

/** The open drop's question: Yes, No, or a bar earlier or later. */
export function DropQuestion({ d, snap, cantKeep, locked, yes, no, move }: DropProps) {
  return (
    <div className="group drop-card-acts" role="group" aria-label={`Is the drop at ${fmtShort(d.t)} a drop?`}>
      <p>Is this a drop?</p>
      <div className="btn-row">
        {!cantKeep && (
          <Button variant={d.confirmed ? "secondary" : "primary"} disabled={locked || (d.confirmed && !snap)} onClick={yes}>
            {d.confirmed && <Icon name="check" />}
            Yes <KeyHint keys="Y" />
          </Button>
        )}
        <Button disabled={locked} onClick={no}>
          No <KeyHint keys="N" />
        </Button>
      </div>
      {cantKeep && <p className="t-caption">Off the beat: move it a bar first</p>}
      {/* two plain words, not a stepper; the drop's flag on the timeline drags too */}
      <div role="group" aria-label="Move a bar">
        <Row label="Move a bar" aligned>
          <span className="btn-row">
            <Button title="Move this drop one bar earlier (⌥←), or drag its flag on the timeline" disabled={locked} onClick={() => move(-1)}>
              Earlier
            </Button>
            <Button title="Move this drop one bar later (⌥→), or drag its flag on the timeline" disabled={locked} onClick={() => move(1)}>
              Later
            </Button>
          </span>
        </Row>
      </div>
    </div>
  );
}

interface SuggestionProps {
  sg: Suggestion;
  /** the map can't be changed now */
  locked: boolean;
  playFrom: (t: number) => void;
  add: (sg: Suggestion) => void;
  notOne: (sg: Suggestion) => void;
}

/** The open suggestion's question: hear it, then Add it or No. */
export function SuggestionQuestion({ sg, locked, playFrom, add, notOne }: SuggestionProps) {
  return (
    <div className="group drop-card-acts" role="group" aria-label={`Is ${fmtShort(sg.t)} a drop?`}>
      <div className="row">
        <p className="grow">Is this a drop?</p>
        <IconButton label={`Hear ${fmtShort(sg.t)}`} onClick={() => playFrom(sg.t)}>
          <Icon name="play" />
        </IconButton>
      </div>
      {/* plain: once every drop is checked, Next: Cuts is the one accent */}
      <div className="btn-row">
        <Button disabled={locked} onClick={() => add(sg)}>
          Add it <KeyHint keys="Y" />
        </Button>
        <Button disabled={locked} onClick={() => notOne(sg)}>
          No <KeyHint keys="N" />
        </Button>
      </div>
    </div>
  );
}
