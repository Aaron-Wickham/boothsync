// @vitest-environment node
import { expect, it } from "vitest";
import config from "../vite.config";

it("the dev server stays on 5173 or says the port is taken: the engine refuses any other", async () => {
  const { server } = await config({ mode: "test", command: "serve" });
  expect(server).toMatchObject({ port: 5173, strictPort: true });
});
