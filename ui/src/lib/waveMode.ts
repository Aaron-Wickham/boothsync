export type WaveMode = "beats" | "waveform";

let chosen: WaveMode | null = null;

/** The view the user picked this session, or null while the zoom decides. */
export const chosenWaveMode = () => chosen;
export const chooseWaveMode = (m: WaveMode) => {
  chosen = m;
};
/** Test hook: forget the session choice. */
export const resetWaveMode = () => {
  chosen = null;
};

/** Beats at 1 s and 250 ms (a waveform of loud audio is noise there), the waveform at 4 s. */
export const defaultWaveMode = (zoom: number): WaveMode => (zoom >= 4 ? "waveform" : "beats");
