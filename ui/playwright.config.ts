import { defineConfig } from "@playwright/test";

// The real UI in a real browser against the real engine: `npm run e2e` (ui/e2e). Unit tests are vitest's (`npm test`),
// which looks for *.test.ts, so these are *.e2e.ts.
export default defineConfig({
  testDir: "./e2e",
  testMatch: "*.e2e.ts",
  outputDir: "./node_modules/.cache/e2e-results",
  globalSetup: "./e2e/setup.ts",
  // one engine and one graphics chip: one after another
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 360_000, // how long they take goes by what else the Mac is doing
  expect: { timeout: 30_000 },
  reporter: [["list"]],
  use: {
    // the Google Chrome on this Mac: the Chromium built without licensed codecs can't play the H.264 previews
    channel: "chrome",
    // a machine without a graphics chip (CI) draws WebGL in software
    launchOptions: { args: process.platform === "darwin" ? [] : ["--enable-unsafe-swiftshader"] },
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    colorScheme: "dark",
    actionTimeout: 30_000,
    trace: "retain-on-failure",
  },
});
