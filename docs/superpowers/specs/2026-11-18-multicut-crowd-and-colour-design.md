# MultiCut: crowd sound under the music, and matched camera colour

Date: 2026-11-18. Status: approved by the user. Their answers: crowd sound is Off by default; one crowd setting covers every clip; colour is matched to a camera they pick; matching is Off by default.

Builds on these specs:
- `2026-11-18-boothsync-premiere-export-design.md`: the Export step, room sound on A3/A4, matched room loudness, fades as keys.
- `2026-11-18-boothsync-clips-design.md`: vertical clip sequences, the master's fade out.

The look follows the mockup row "Crowd sound and matched camera colour" on the Design canvas (P9Export, P9Colour, P9Clip).

## 1. Intent

- **Crowd sound.** A camera's room sound plays only before and after the music today. During the music you hear only the clean master. Two competitor apps mix a little crowd under the master, so the video feels live. The user wants this for the full set and for clips.
- **Camera colour.** Cameras disagree on white balance and brightness, so every cut jumps a little. The user does the real grading in Premiere. They want every camera to *arrive* there at the same starting point.

## 2. Crowd sound

### 2.1 Settings
- **Full set.** A new field `ExportSettings.crowd_level` takes `"off" | "low" | "medium" | "high"` and defaults to `"off"`. The crowd camera is the room-sound camera (`room_camera_for`), so there is only one camera choice on the panel.
- **Clips.** A new field `Project.clip_crowd: ClipCrowd(camera_id: str | None = None, level = "off")`. One setting covers every clip. With no `camera_id`, the clips use the full set's room camera.
- **Exact level** (added on the user's ask): a slider from −30 to 0 dB in 1 dB steps under the presets. Moving it sets `crowd_level` / `level` to `"custom"` with `crowd_custom_db` / `custom_db`; a preset moves the slider to its own value.
- **Levels**, relative to the master's loudness during the music:
  - Low: −18 dB;
  - Medium: −12 dB;
  - High: −6 dB.

### 2.2 Loudness
- The room camera hears the PA, so during the music it is much louder than before it.
- **Music match gain:** the gain (dB) that brings the camera to the master's loudness. It is measured with `room_gain_db` over 3 windows of `WINDOW_S` at 25 %, 50 % and 75 % of the music span. The median of the three is used, capped at Premiere's +12 dB.
- **Crowd gain** = music match gain + the level's offset.
- The measurement is cached like the intro and outro gains.

### 2.3 Full set (A3/A4)
- **Crowd Off:** nothing changes. There are still two room items, intro and outro.
- **Crowd On:** the room camera's pieces run from S to E, joined up. Their level is the larger of:
  - the room sound as today, at the intro's matched gain before M1 − x and at the outro's from then on;
  - the crowd: the crowd gain times a rise over [M0, M0+x] and a fall over [M1−x, M1], on the same curve.
  
  Taking the larger of the two keeps the level continuous: no dip or jump at the handovers. The sound's own edge ramps still apply where the camera's sound starts late or ends early. Keys are written only in the fade zones, as today.
- **Gaps:** where the camera has no sound in the middle of the set, nothing plays on A3/A4. The sound's own edges ramp over the room fade.

### 2.4 Clips (A3/A4)
- With a level set and a camera with sound over the clip, its pieces go on a second stereo track at the crowd gain.
- They take the clip's own fade out (the master's curve), so the crowd and the master end together.

### 2.5 Hearing it
- **Export panel:** "▶ Hear it at Drop N", or "▶ Hear it" with no drops. It plays 12 s centred on the first drop (else the middle of the set): master plus crowd, rendered by the engine.
- **Clip panel:** "▶ Hear it" renders the open clip's mix the same way. Clip playback itself stays master only. *Cost:* you press Hear it to hear the crowd in a clip. Mixing a second camera's audio into live playback in the browser was left out: it can drift against the picture.

## 3. Matched camera colour

### 3.1 What Premiere keeps (tested in Premiere Pro 2026, scratch project, then deleted)
Premiere's FCP7 XML import drops most colour effects:
- FCP's "Brightness and Contrast";
- Premiere matchnames ("AE.ADBE Brightness & Contrast 2");
- a plain-value Lumetri.

FCP's "Color Corrector 3-way" maps to Premiere's obsolete Three-Way Color Corrector and arrives offline.

**What works:** a Lumetri Color in Premiere's own XML form:
- `<effectid>Lumetri</effectid>`;
- `parameter authoringApp="PremierePro"`, with ids 7 Temperature, 8 Tint and 11 Exposure;
- values written as `-91445760000000000,25.,0,0,0,0,0,0`.

It arrives as Lumetri Color › Basic Correction with those values: adjustable, and switchable off with fx. The user's own grade goes on top.

### 3.2 Settings
- A new field `Project.colour_match: ColourMatch(on: bool = False, reference_id: str | None = None)`. The same correction goes into the full set and every clip.
- The default reference is the camera with the most picture time in the full set's edit.

### 3.3 Measuring
For each camera, 16 moments spread over the music:
- Take the proxy frame at that master time. Proxies are already normalised to Rec.709.
- Use only its near-neutral, mid-tone pixels: not dark, not clipped, low saturation.
- Measure their mean linear RGB and the frame's median luma.

For each camera against the reference, at the moments both have picture:
- the difference in log₂ chroma, with each channel's mean removed (white balance);
- the difference in log₂ luma (brightness).

The median over the moments is used. At least 3 shared moments are needed, else "not enough shared picture" and no correction.

### 3.4 From difference to Lumetri
- **Calibration** (measured in Premiere on #012), as linear-light log₂ gain per unit:
  - Temperature: R +0.0072, G −0.001, B −0.0096;
  - Tint: R +0.009, G −0.0037, B +0.009;
  - Exposure: 1 stop per unit.
- **Temperature and Tint** come from a least-squares fit to the chroma difference. **Exposure** is the luma difference.
- **Clamped** to Temperature ±60, Tint ±40 and Exposure ±1.5, so a strange measurement can't wreck a camera.
- The reference camera gets no Lumetri. A camera whose change is smaller than ±2 / ±2 / ±0.05 gets none either.
- **Log and HDR cameras** (any recording not `standard`) are left out, with "Not matched: set its LUT in Premiere first". Lumetri would act on the log picture before the user's LUT.

### 3.5 Panel and Compare
- **Export panel:** a "Match camera colour" switch. When it is on, the panel shows:
  - "Match to [camera ▾]";
  - one line per camera in words ("Cooler, a little brighter", "The reference: unchanged", "Not matched: …");
  - a "Compare cameras" button.
- **Compare cameras:** a dialog with each camera's proxy frame at the same moment, Before or Matched. The engine applies the same model to make the Matched picture. ‹ Earlier and Later › step through the measured moments.

## 4. Not in scope
- Mixing the crowd into live clip playback.
- Matching saturation or contrast.
- Matching log or HDR cameras.
- Per-clip crowd settings.
- Any change to the picture inside MultiCut's own preview.

## 5. Checks
- Unit tests for the level function (continuous, the larger of the two, Off unchanged), the XML Lumetri block, the solver on synthetic frames, and the settings.
- By eye on a scratch copy of #012.
- One Premiere import of a real export in a scratch project: crowd items on A3/A4 across the set, a Lumetri on GOPRO 1's cuts.
