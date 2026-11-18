import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { Project, ProjectSummary } from "../api/types";
import { MenuButton, type MenuItem } from "../ui/Menu";

/** How many projects the switcher lists besides the open one. */
const RECENT = 5;

type List = { state: "idle" | "loading" | "error" } | { state: "ready"; projects: ProjectSummary[] };

/**
 * The open project's name in the app bar, as a menu: All projects, the open project and the newest
 * others (one click to switch), New project. The list loads each time the menu opens.
 */
export default function ProjectMenu({ project }: { project: Project }) {
  const navigate = useNavigate();
  const [list, setList] = useState<List>({ state: "idle" });

  const load = () => {
    setList((cur) => (cur.state === "ready" ? cur : { state: "loading" }));
    api.listProjects().then(
      (projects) => setList({ state: "ready", projects }),
      () => setList((cur) => (cur.state === "ready" ? cur : { state: "error" })),
    );
  };

  const items: MenuItem[] = [{ label: "All projects", onSelect: () => navigate("/") }];
  if (list.state === "ready") {
    const others = list.projects
      .filter((p) => p.id !== project.id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, RECENT);
    items.push({ label: project.name, checked: true, divider: true, onSelect: () => {} });
    for (const p of others)
      items.push({
        label: p.name,
        disabled: p.offline,
        detail: p.offline ? "· drive not connected" : undefined,
        onSelect: () => navigate(`/p/${p.id}/import`),
      });
  } else {
    items.push({
      label: list.state === "error" ? "Couldn't load your projects." : "Loading projects…",
      disabled: true,
      divider: true,
    });
  }
  items.push({ label: "New project…", divider: true, onSelect: () => navigate("/?new=1") });

  return (
    <MenuButton
      label="Projects"
      className="project-menu"
      triggerClass="btn ghost project-switch"
      triggerLabel={`${project.name}, switch project`}
      align="start"
      items={items}
      onOpen={load}
      trigger={
        <>
          <span className="project-name">{project.name}</span>
          <span className="caret" aria-hidden="true">
            ▾
          </span>
        </>
      }
    />
  );
}
