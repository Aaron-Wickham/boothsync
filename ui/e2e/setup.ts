/** Once before the browser tests: the UI is built and the made-up set is made, both in a scratch folder that goes afterward. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PYTHON, UI } from "./studio";

export default function setup() {
  for (const tool of ["ffmpeg", "ffprobe"])
    try {
      execFileSync(tool, ["-version"], { stdio: "ignore" });
    } catch {
      throw new Error(`The browser tests need ${tool} on the PATH.`);
    }
  if (!fs.existsSync(PYTHON)) throw new Error("The browser tests need the engine's Python: cd engine && uv sync");
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-e2e-")));
  const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: UI, stdio: ["ignore", "ignore", "inherit"] });
  try {
    // not ui/dist: an engine someone has open may be serving that
    run(process.execPath, ["node_modules/vite/bin/vite.js", "build", "--logLevel", "error", "--outDir", path.join(scratch, "dist"), "--emptyOutDir"]);
    run(PYTHON, ["e2e/make_set.py", path.join(scratch, "set")]);
  } catch (e) {
    fs.rmSync(scratch, { recursive: true, force: true });
    throw e;
  }
  process.env.E2E_SCRATCH = scratch;
  return () => fs.rmSync(scratch, { recursive: true, force: true });
}
