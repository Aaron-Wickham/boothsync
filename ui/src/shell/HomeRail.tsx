import type { Ref } from "react";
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
  /** Without it (Settings) New project goes to Projects, which opens the dialog. */
  onNew?: () => void;
  /** No project to go back to: New project is the way forward, so it is the white button. */
  newIsNext?: boolean;
  onOpen?: () => void;
  newRef?: Ref<HTMLButtonElement>;
}

/** The home screens' left rail: New project, then the places. Everything in it starts on one left edge. */
export default function HomeRail({ current, lost, lostId, onNew, newIsNext = false, onOpen, newRef }: Props) {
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
  return (
    <nav className="home-rail" aria-label="Projects home">
      <Button
        ref={newRef}
        variant={newIsNext ? "primary" : "secondary"}
        className="rail-new"
        disabled={lost}
        aria-describedby={lost ? lostId : undefined}
        aria-keyshortcuts={onNew ? "N" : undefined}
        onClick={onNew ?? (() => navigate("/?new=1"))}
      >
        <Icon name="add" />
        New project
        {onNew && <kbd aria-hidden="true">N</kbd>}
      </Button>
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
