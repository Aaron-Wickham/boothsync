import fs from "node:fs";
import { expect, startEngine, test } from "./studio";

/** A folder laid out as BoothSync's own `models`: torch/hub/checkpoints/beat_this-final0.ckpt with .beat_this.ready, and htdemucs/. */
const MODELS = process.env.BOOTHSYNC_E2E_MODELS;

test("the real models hear the beat and the choruses", async () => {
  test.skip(!MODELS, "needs the analysis models (170 MB, never downloaded here): set BOOTHSYNC_E2E_MODELS to a copy of BoothSync's models folder");
  expect(fs.existsSync(`${MODELS}/torch/hub/checkpoints/beat_this-final0.ckpt`), `${MODELS} is a models folder`).toBe(true);
  const { studio, stop } = await startEngine("home-models", MODELS);
  try {
    const { grid, drops } = await studio.analysis(await studio.make("Real models"));
    const beat = 60 / studio.set.bpm;
    const tempo = grid.tempo.map(([, bpm]) => bpm).sort((a, b) => a - b);
    expect(Math.abs(tempo[tempo.length >> 1] - studio.set.bpm), "the tempo").toBeLessThan(0.5);
    // within the bar: every bar of the made-up music has four alike kicks, so which one is the first can't be heard for sure
    const heard = drops.filter((d) => d.visible).map((d) => d.t);
    for (const t of studio.set.choruses) expect(Math.min(...heard.map((d) => Math.abs(d - t))), `a drop at ${t} s`).toBeLessThan(4 * beat);
  } finally {
    await stop();
  }
});
