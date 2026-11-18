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

/** Beats at every span: the kick-drum bumps read at a glance (a waveform of loud audio is noise). */
export const defaultWaveMode = (_zoom: number): WaveMode => "beats";
