/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// BOOTHSYNC_ENGINE points the dev server at another engine (a copy of a project on its own port).
export default defineConfig(({ mode }) => {
  // SETCUT_ENGINE, its name before the rename, still works: a scratch engine is never swapped for the real one
  const env = loadEnv(mode, ".", ["BOOTHSYNC_", "SETCUT_"]);
  const ENGINE = env.BOOTHSYNC_ENGINE ?? env.SETCUT_ENGINE ?? "127.0.0.1:8765";
  return {
    plugins: [react()],
    server: {
      host: "127.0.0.1",
      port: 5173,
      proxy: {
        "/api": `http://${ENGINE}`,
        "/ws": { target: `ws://${ENGINE}`, ws: true },
      },
    },
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: ["./src/test/setup.ts"],
      // longer than findBy / waitFor's own 5 s (setup.ts), so one that gives up says what it waited for
      testTimeout: 15_000,
      // `?raw` CSS imports (the /_design token table) must keep their text under test.
      css: { include: [/tokens\.css/] },
    },
  };
});
