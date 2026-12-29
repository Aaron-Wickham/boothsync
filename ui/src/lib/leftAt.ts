import { createContext } from "react";

/** Where the playhead was as the Timeline was left (s), by project: kept by the project's shell, so Sync and back is the same moment. */
export const LeftAtContext = createContext<Map<string, number>>(new Map());
