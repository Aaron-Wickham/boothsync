import { useId, type MouseEvent as ReactMouseEvent } from "react";
import { Link } from "react-router-dom";
import type { ProjectSummary } from "../../api/types";
import { exportedCount, nextSet, type NightSet } from "../../lib/homeList";
import { lengthWords } from "../../lib/lengthWords";
import { openPath } from "../../lib/openPath";
import { connectText, folderMissing, plural, TONE_DOT } from "../../lib/projectFacts";
import { STEP_LABEL } from "../../lib/steps";
import { Badge } from "../../ui/Badge";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { MenuButton, type MenuItem } from "../../ui/Menu";
import { StatusDot } from "../../ui/StatusDot";
import Thumb from "./Thumb";

/** A name longer than this leaves the button: it says the step instead, and the name is on the set's own tile. */
const NAME_FITS = 24;

interface Props {
  event: ProjectSummary;
  sets: NightSet[];
  /** the first card on the page: its Continue is the one white button */
  first: boolean;
  lost: boolean;
  menuItems: (p: ProjectSummary) => MenuItem[];
  onContext: (p: ProjectSummary) => (e: ReactMouseEvent) => void;
  onLocate: (p: ProjectSummary) => void;
}

/** An event on the Projects home: its name and how many sets are done, then a tile for each set with how far it has got. */
export default function EventCard({ event, sets, first, lost, menuItems, onContext, onLocate }: Props) {
  const id = useId();
  const next = nextSet(event.id, sets);
  const done = exportedCount(sets);
  const step = next ? (STEP_LABEL[next.home?.stage.step ?? ""] ?? "the project") : "Sets";
  const go = next && next.name.length <= NAME_FITS ? next.name : `to ${step}`;
  return (
    <section className="event-card" aria-labelledby={id} onContextMenu={onContext(event)}>
      <div className="event-card-head">
        <div className="event-card-name">
          <h2 id={id}>{event.name}</h2>
          <p className="t-label">{[plural(sets.length, "set"), done > 0 && `${done} exported`].filter(Boolean).join(" · ")}</p>
          {event.offline && (
            <span className="t-caption card-path" title={event.offline_folder ?? undefined}>
              {connectText(event)}
            </span>
          )}
        </div>
        <div className="event-card-go">
          <MenuButton label={`Actions for ${event.name}`} trigger="more" items={menuItems(event)} />
          {next && (
            <Link className="btn ghost project-link" to={openPath(event)}>
              Open event
            </Link>
          )}
          <Link className={`btn project-link${first ? " primary" : ""}`} to={openPath(next ?? event)} aria-label={next ? `Continue ${next.name}, ${step}` : undefined}>
            Continue {go}
          </Link>
        </div>
      </div>
      <div className="card-grid">
        {sets.map(({ mark, p }) => (p ? <SetTile key={mark.id} p={p} length={p.home?.duration_s ?? mark.end - mark.start} {...{ lost, onContext, onLocate }} /> : <Unmade key={mark.id} event={event} mark={mark} />))}
      </div>
    </section>
  );
}

function SetTile({ p, length, lost, onContext, onLocate }: { p: ProjectSummary; length: number } & Pick<Props, "lost" | "onContext" | "onLocate">) {
  const id = useId();
  const stage = p.home?.stage;
  const text = (
    <span className="ui-tile-text">
      <span className="ui-tile-name card-name">{p.name}</span>
      <span className="ui-tile-caption t-caption">{lengthWords(length)}</span>
    </span>
  );
  const context = (e: ReactMouseEvent) => {
    e.stopPropagation(); // its own menu, not the event's
    onContext(p)(e);
  };
  if (folderMissing(p))
    return (
      <div className="ui-tile card offline" onContextMenu={context}>
        <Thumb p={p}>
          <span className="ui-tile-badge">
            <Badge tone="offline">Drive offline</Badge>
          </span>
        </Thumb>
        {text}
        <span className="t-caption card-path" title={p.folder}>
          {connectText(p)}
        </span>
        <Button size="sm" className="card-locate" disabled={lost} title="Moved or renamed the folder? Point BoothSync at it." onClick={() => onLocate(p)}>
          Locate…
        </Button>
      </div>
    );
  return (
    <Link className="ui-tile card project-link" to={openPath(p)} title={p.folder} aria-label={p.name} aria-describedby={id} onContextMenu={context}>
      <Thumb p={p}>
        {p.offline && (
          <span className="ui-tile-badge">
            <Badge tone="offline">Drive offline</Badge>
          </span>
        )}
      </Thumb>
      {text}
      <span id={id} className="home-status set-stage">
        {stage && TONE_DOT[stage.tone] && <StatusDot kind={TONE_DOT[stage.tone]} />}
        {stage?.label}
      </span>
    </Link>
  );
}

/** A marked set without a project on the list: the Sets step makes it, or puts it back. */
function Unmade({ event, mark }: { event: ProjectSummary; mark: NightSet["mark"] }) {
  const id = useId();
  return (
    <Link className="ui-tile card project-link" to={openPath(event)} aria-label={mark.name} aria-describedby={id}>
      <span className="ui-tile-picture none">
        <Icon name="film" size={20} />
      </span>
      <span className="ui-tile-text">
        <span className="ui-tile-name card-name">{mark.name}</span>
        <span className="ui-tile-caption t-caption">{lengthWords(mark.end - mark.start)}</span>
      </span>
      <span id={id} className="home-status set-stage">
        {mark.project_id ? "Off the list" : "No project yet"}
      </span>
    </Link>
  );
}
