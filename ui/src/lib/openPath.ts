import type { ProjectSummary } from "../api/types";

/** Where a project opens, from Home and from the project menu alike: at its one next move. */
export const openPath = (p: Pick<ProjectSummary, "id" | "home">) => `/p/${p.id}/${p.home?.stage.step ?? "import"}`;
