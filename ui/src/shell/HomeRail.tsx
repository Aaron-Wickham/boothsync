import type { Ref } from "react";
import type { Filmed } from "../components/FilmedTiles";
import { Link, useNavigate } from "react-router-dom";
import { desktop } from "../lib/desktop";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { StatusDot } from "../ui/StatusDot";

interface Props {
  current: "projects" | "settings";
  /** The engine can't be reached: the rail says so, and nothing new can start. */
  lost: boolean;
  lostId: string;
  /** Without it (Settings) New set and New event go to Projects, which opens the dialog. */
  onNew?: (kind: Filmed) => void;
  /** No project to go back to: New set is the way forward, so it is the white button. */
  newIsNext?: boolean;
  onOpen?: () => void;
  newRef?: Ref<HTMLButtonElement>;
  eventRef?: Ref<HTMLButtonElement>;
}

/** The home screens' left rail: New set and New event, then the places. Everything in it starts on one left edge. */
export default function HomeRail({ current, lost, lostId, onNew, newIsNext = false, onOpen, newRef, eventRef }: Props) {
  const navigate = useNavigate();
  const app = desktop();
  const place = (id: Props["current"], label: string, icon: "film" | "settings", to: string) =>
    id === current ? (
      <span className="rail-link current" aria-current="page">
        <Icon name={icon} />
        {label}
      </span>
    ) : id === "settings" && app?.openSettings ? (
      <button type="button" className="rail-link" onClick={() => void app.openSettings!()}>
        <Icon name={icon} />
        {label}
      </button>
    ) : (
      <Link className="rail-link" to={to}>
        <Icon name={icon} />
        {label}
      </Link>
    );
  const start = (kind: Filmed, label: string, key: string, ref?: Ref<HTMLButtonElement>) => (
    <Button
      ref={ref}
      variant={newIsNext && kind === "set" ? "primary" : "secondary"}
      className="rail-new"
      disabled={lost}
      title={kind === "set" ? "One DJ set, one project" : "Several sets in one long recording, a project for each"}
      aria-describedby={lost ? lostId : undefined}
      aria-keyshortcuts={onNew ? key : undefined}
      onClick={() => (onNew ? onNew(kind) : navigate(kind === "event" ? "/?new=event" : "/?new=1"))}
    >
      <Icon name="add" />
      {label}
      {onNew && <kbd aria-hidden="true">{key}</kbd>}
    </Button>
  );
  return (
    <nav className="home-rail" aria-label="Projects home">
      <div className="rail-news">
        {start("set", "New set", "N", newRef)}
        {start("event", "New event", "E", eventRef)}
      </div>
      <div className="rail-links">
        {place("projects", "Projects", "film", "/")}
        {place("settings", "Settings", "settings", "/settings")}
        {onOpen && (
          <button type="button" className="rail-link" disabled={lost} title="Open a project folder that's already on this Mac or a drive" onClick={onOpen}>
            <Icon name="folderOpen" />
            Open project…
          </button>
        )}
      </div>
      {lost && (
        <span className="rail-lost" id={lostId}>
          <StatusDot kind="review" />
          BoothSync isn't responding
        </span>
      )}
    </nav>
  );
}
