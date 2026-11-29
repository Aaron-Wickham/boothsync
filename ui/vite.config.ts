/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// SETCUT_ENGINE points the dev server at another engine (a copy of a project on its own port).
export default defineConfig(({ mode }) => {
  const ENGINE = loadEnv(mode, ".", "SETCUT_").SETCUT_ENGINE ?? "127.0.0.1:8765";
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
      // `?raw` CSS imports (the /_design token table) must keep their text under test.
      css: { include: [/tokens\.css/] },
    },
  };
});
