# BoothSync design system ("Booth")

This file is the rulebook for how BoothSync looks, moves and talks. When the code and this file disagree, fix one of them in the same change.

| What | Where |
|---|---|
| Tokens (every color, size, radius, layer, timing) | `ui/src/styles/tokens.css` |
| Contrast and token checks | `ui/src/styles/tokens.test.ts` |
| Language checks (no typed icon glyphs, no raw font sizes, one shape per control) | `ui/src/styles/language.test.ts` |
| Font files (Geist, Geist Mono) | `ui/src/styles/fonts.css`, `ui/src/assets/fonts/` (with `LICENSE-Geist.txt`) |
| Primitive styles | `ui/src/styles/ui.css` (loaded after `app.css`) |
| Screen styles | `ui/src/styles/app.css` |
| Primitives (React) | `ui/src/ui/`, imported from the barrel `ui/src/ui/index.ts` |
| Live showcase of every primitive and state | `/_design` (`ui/src/screens/DesignShowcase.tsx`; dev builds only) |
| Logo kit | `docs/brand/` (masters, `USAGE.md`), `ui/public/brand/` (favicons, manifest) |

House rules:
- Components take every color, size, spacing, radius, layer and timing from a token. A new value is added to `tokens.css` and here, with its reason.
- No hex, `rgb()` or named color outside `tokens.css`.
- Nothing is loaded from the network: no `http(s)://` in shipped CSS or HTML, so every screen works offline. What the engine and the app go online for is listed in the [user guide](docs/USER-GUIDE.md#what-goes-online).
- Every screen follows the calm rules (§9, Calm screens): no drop-downs or steppers for a choice, one fact per line, labels that fit.

## 1. Character
- **Booth**: a DJ booth at night. True black and white, rounded corners, calm: Synced Up's black-and-white brand.
- The footage and the waveform are the color. The chrome stays quiet.
- One accent, white (the text color). Everything else is grays, status colors, camera colors and one REC red, each with one job, so color on screen always means something.
- Built for one DJ editing a recorded set on a big desktop screen. No phone layout.
- Calm and scannable: a screen reads as a tool, not a form. Visible choices over hidden ones, a few words over sentences.

## 2. Brand
- **Mark**: "lanes in sync": three camera lanes, offset before the slash and lined up after it.
- **Wordmark**: booth/sync in Geist Medium, outlined to paths (no font needed to show it).
- **In the app**: on Projects home the app bar shows the horizontal lockup (mark and wordmark in `--text`) at 22px tall, about 146px wide; inside a project it shows the mark alone (20px, `variant="mark"`), a link home named "BoothSync, all projects". Component: `Logo` (`ui/src/ui/Logo.tsx`), accessible name "BoothSync", colored `--text`.
- **Files and rules**: `docs/brand/USAGE.md` (which file for which use, clear space, minimum sizes, don'ts). Browser icons and the manifest are in `ui/public/brand/`, linked from `ui/index.html`.

## 3. Color
Ratios are WCAG contrast, measured with the formula in `tokens.test.ts`. AA needs 4.5:1 for text (14px and under) and 3:1 for marks and UI shapes. The test fails the build if a checked pair drops below.

### Surfaces and text
| Token | Value | Role | Measured |
|---|---|---|---|
| `--bg` | #070708 | Page, video wells, timeline lanes | `--text` 17.96:1 |
| `--surface` | #111113 | Panels, app bar | `--text` 16.83:1, `--text-muted` 7.35:1 |
| `--surface-2` | #18181B | Tiles, inputs, a segmented row's track, a row or ghost button under the pointer, slates; menus, popovers, toasts (`--float-1`) | `--text` 15.81:1, `--text-muted` 6.90:1 |
| `--surface-3` | #232327 | Secondary buttons, badges, a tile under the pointer, and **selected** (segment, chip, crumb, row) | `--text` 13.97:1, `--text-muted` 6.10:1 |
| `--surface-4` | #2E2E34 | A secondary button under the pointer | `--text` 12.04:1, `--text-muted` 5.25:1 |
| `--border` | #26262B | Rules: under a panel's header, above its foot, between timeline rows | (decorative) |
| `--border-strong` | #3A3A41 | Small ticks, dashed drop targets | (decorative) |
| `--control-edge` | #6E6E77 | The edge of a field under the pointer, of a switch's track, and a slider's empty track; nothing else | 3.99:1 on `--bg`, 3.74:1 on `--surface`, 3.51:1 on `--surface-2`, 3.10:1 on `--surface-3` (3:1 needed; the test checks all four) |
| `--text` | #F2F2F0 | Body text, drop lines, "on" switch | see above |
| `--text-muted` | #A1A1A8 | Labels, meta, hints | 7.84:1 on `--bg` |

Surfaces step up, they are not outlined: page, panel, tile or control, hover or selected. What floats sits one step up again: inside `.menu`, `.popover`, `.tour-card` and `.toast` the surface tokens point one step higher (`--float-1` to `-4`), so hovers and tracks still read there.

**Outlines are for three things**: a switch (`--control-edge`), the selected tile (2px `--accent`), and a field being pointed at (`--control-edge`), typed in (`--accent`) or wrong (`--danger`). Everything else is a quiet fill at rest, fields included: the words in it or beside it say what it is. A switch is known by its shape, so WCAG 1.4.11's 3:1 applies to its edge. `tokens.test.ts` checks both.

 True black is chosen so the footage, not the chrome, is the brightest thing.

### Accent (white)
| Token | Value | Measured |
|---|---|---|
| `--accent` | #F2F2F0 (= `--text`) | 17.96:1 on `--bg`, 16.83:1 on `--surface` |
| `--accent-ink` | #070708 (= `--bg`) | 17.96:1 on `--accent` |

A primary button is filled white with black text, so it still stands out against the gray secondary buttons. **A white fill means the way forward**: one per screen, and nothing else is a white button.

**The accent is used only for:**
1. the primary action (`.btn.primary`, one per screen);
2. the focus ring;
3. the playhead (and what marks its position: the check-point ring, `.timebar-mark`). The drop lines are white too, so the playhead is `--playhead-w` (2px) wide with a `--playhead-ring` (1px) ring of `--bg` round it and a `--playhead-head` (13px) head: it reads on top of a drop line;
4. the selected tile's 2px ring, drawn over its picture, and the timeline's selection (`--selected-bg` and its bar);
5. the current step (app bar step underline, current trail step);
6. the custom-setting dot;
7. the logo mark.

Not for: status, hover, decoration, "on" states, program-mode tiles. The program monitor keeps a neutral tile border; `.tile.on-air` is a state class only, with no style.

### Danger
| Token | Value | Role | Measured |
|---|---|---|---|
| `--danger` | #FF6B6B | Destructive actions, errors, failures | 6.80:1 on `--surface`, 7.26:1 on `--bg`; `--accent-ink` on it 6.77:1 |

Semantic only, never decoration.

### REC red
| Token | Value | Role | Measured |
|---|---|---|---|
| `--rec` | #FF3B30 | Drops (the flag and the section on the timeline, the drop count) and a live recording or rendering dot. Nothing else | 5.32:1 on `--surface`, 5.68:1 on `--bg` |

### Status
Only ever a 6px dot beside words (`StatusDot`) or the words of a badge on `--surface-3`. Never a control's fill, never color alone.

| Token | Value | On `--surface-3` | Told apart by |
|---|---|---|---|
| `--st-ok` | #5FD38D | 8.34:1 | green |
| `--st-review` | #E9E46A | 11.76:1 | yellow; see note |
| `--st-manual` | #FFA595 | 8.25:1 | light coral; see note |
| `--st-offline` | #A1A1A8 (= `--text-muted`) | 6.10:1 | gray |
| `--st-running` | `var(--text)` | 13.97:1 | white text, never the accent fill |
| `--st-failed` | #FF6B6B (= `--danger`) | 5.64:1 | red |

- **Status vs accent**: the accent has no hue, so no status color can be taken for it. The test keeps the accent equal to `--text` and every status color apart from it.
- **Manual vs failed**: `--st-manual` is told apart from failed (`--st-failed`) by lightness: 1.46:1 between them (the test requires 1.4:1, or 25° of hue).

**Status labels** (one source: `ui/src/lib/status.ts`; keep them exactly):

| Status | Label | Badge class |
|---|---|---|
| ok | "In time" | `.badge.ok` |
| needs_review | "Needs a look" | `.badge.review` |
| manual_required | "Line up by hand" | `.badge.manual` |
| manual | "Set by hand" | `.badge.ok` (a decided start time reads as done) |
| pending | "Not synced" | `.badge.offline` |
| offline | "Offline" | `.badge.offline` |
| running | "Running" | `.badge.running` |
| failed | "Failed" | `.badge.failed` |

On the Sync screen a camera reads "In time", "Not sure about this one", "Needs lining up", "Couldn't sync", "Syncing 40%" (`cameraCheck`); Import says "Needs a look".

### Camera palette
Camera identity only, never status. Color comes from camera order, never from the label, and every colored element also shows the camera number or label.

| Token | Value | On `--surface` | Chip text (`--bg`) on it |
|---|---|---|---|
| `--cam-1` | #7AA2FF | 7.58:1 | 8.09:1 |
| `--cam-2` | #F08BD6 | 8.41:1 | 8.98:1 |
| `--cam-3` | #BFD95E | 11.95:1 | 12.75:1 |
| `--cam-4` | #4CC4AE | 8.81:1 | 9.41:1 |
| `--cam-5` | #B8A2FF | 8.67:1 | 9.25:1 |
| `--cam-6` | #6FD3E8 | 10.92:1 | 11.66:1 |

- Camera 7 and up reuse `--cam-((n−1) mod 6 + 1)` plus `--cam-pattern` (horizontal lines, so it never reads as a diagonal hatch).
- Cuts use the camera color at `--shot-tint` 22% (`--shot-tint-hover` 30%) over `--surface-2`, so drop lines stay the loudest mark.

### Waveforms
| Token | Value | Role | Measured on `--bg` |
|---|---|---|---|
| `--wave-master` | `var(--text-muted)` | The music's trace in one color (Sync, and the fallback on the timeline) | 7.84:1 |
| `--wave-cam` | #B79CFF | Camera trace on Sync | 8.27:1 on `--surface` |
| `--wave-low` | #2F6BFF | Bass band of the Music row | 4.48:1 |
| `--wave-mid` | #FF9A3C | Mids band | 9.53:1 |
| `--wave-high` | #F2F2F0 | Highs band | 17.96:1 |

The Sync legend names both traces, so color is never the only cue. Canvases read these tokens at draw time. The Music row draws the three bands stacked (the engine's `waveform` with `bands`, `useMasterPeaks`); if the engine can't send bands, or the request fails, it falls back to the one-color `--wave-master` trace and asks for plain peaks for the rest of the session. The bass band has its DC offset removed, so silence draws flat.

### Sections row
| Token | Value | Role | On `--bg` | `--text` on it |
|---|---|---|---|---|
| `--sec-breakdown` | #26262B | Breakdown, mix, the quiet end of an intro or outro | 1.34:1 | 13.43:1 |
| `--sec-ends` | #35353C | Intro, outro | 1.65:1 | 10.86:1 |
| `--sec-body` | #47474F | Groove, verse, hook | 2.19:1 | 8.21:1 |
| `--sec-build` | #62626C | What a build rises to | 3.34:1 | 5.38:1 |
| `--sec-drop` | `--rec` at 48% over `--bg` | Drop | 2.02:1 | 8.88:1 |

Each gray is at least 1.2:1 from the one before it (`tokens.test.ts`).

### Color step
Only here, and only for the color being changed. They never mark a status.

| Token | Value | Role |
|---|---|---|
| `--ch-red`, `--ch-green`, `--ch-blue` | #E0483E, #3DBE5B, #4C7DFF | The red, green and blue curves |
| `--pick-red`, `--pick-skin`, `--pick-yellow`, `--pick-green`, `--pick-blue`, `--pick-purple` | #D8342E, #E08A4E, #D9C945, #37B765, #2B46E0, #A53FD0 | The swatches in Colors |
| `--hues` | A ring through every hue | Round the color wheels |

### Marks, patterns and veils
| Token | What it is | Role |
|---|---|---|
| `--selected-bg` | `--accent` at 14% over `--surface` (#303032; `--text` 11.75:1, `--text-muted` 5.13:1) | Selected row or item |
| `--hatch-offline` | 45° stripes, 6px pitch, `--st-offline` at 25% over `--surface-2` | Offline media; no footage in a cut |
| `--hatch-unsure` | −45° stripes, 6px pitch, `--st-review` at 16% | "Beat unsure" stretch; a cut held through an unclear beat. Runs the other way from `--hatch-offline` so they never read alike |
| `--outside-master` | `--bg` at 55% | Camera pre-roll before master 0 and the tail after its end |
| `--outside-export` | `--bg` at 88% | Outside the Start and End handles on Export: not in the video |
| `--fx-mark` | `--text-muted` at 55% (3.01:1 on `--bg`) | Motion wedges in the Motion row (the words are in each cut's name, hover and focus tip) |
| `--float-2`, `--float-3`, `--float-4` | `--surface-3`, `--surface-4`, `--border-strong` | What `--surface-2` to `--surface-4` become inside menus, popovers, tour cards and toasts, one step lighter than the page |
| `--scrim` | `--bg` at 70% | The veil behind dialogs |
| `--shadow-pop` | 0 8px 24px, `--bg` at 50% | What floats, and only that: menus, popovers, dialogs, toasts, tour cards, a panel being dragged |

## 4. Type
Geist (`--font-ui`) for words, Geist Mono (`--font-mono`) for numbers; three weights, 400 / 500 / 600. Both are bundled as woff2 under the SIL Open Font License 1.1: no font downloads. Four sizes: 12, 13, 16, 22. **Seven roles, and nothing else sets a size:**

| Role | Class (token) | Spec | For |
|---|---|---|---|
| display | `h1`, `.t-display` (`--type-display`) | 22 / 600 / 1.2 | Page titles |
| title | `h2`, `.t-title` (`--type-title`) | 16 / 600 / 1.25 | Panel and dialog titles |
| heading | `h3`, `.t-heading` (`--type-heading`) | 13 / 600 / 1.3, `--text` | Section titles inside a panel |
| body | the default (`--type-body`) | 13 / 400 / 1.4 | Sentences, names |
| label | `.t-label` (`--type-label`) | 13 / 400 / 1.3, muted | A row's label, secondary text |
| caption | `.t-caption` (`--type-caption`) | 12 / 400 / 1.35, muted | Help lines, counts under a name. The floor: no text smaller |
| data | `.t-data` (`--type-data`) | Geist Mono 12 / 500, tabular | Timecode, bars, beats, percentages, camera numbers, keys |

- Words on a button, segment, chip or tile: 13 / 500 (`--type-control`).
- A number that changes or lines up with others is always data; words never are. `.mono` is the same face where the size comes from its line.
- No all caps, letter-spacing, italics or 700. No font-size literal: a role, or a `--fs-*` token (`--fs-xs` 12, `--fs-sm` 13, `--fs-lg` 16, `--fs-xl` 22).
- Sentence case everywhere. Prose stays under 70ch.

## 5. Space, size, shape
**Spacing** (base 4px): `--sp-1` 4, `--sp-2` 8, `--sp-3` 12, `--sp-4` 16, `--sp-5` 24, `--sp-6` 40.
- A panel's padding 16. Between sections 24, a section's title to its content 8, between rows 8.
- Controls in one group 8 apart, groups 24 apart.
- No literal px for padding, gap or margin.

**Control and row sizes**
| Token | Size | Use |
|---|---|---|
| `--ctl-h` | 32px | Every control: buttons, fields, segmented rows, menu items |
| `--ctl-h-sm` | 28px | The same in a tight bar (the top bar, the transport, a panel's header, a tile) and beside a slider; chips, crumbs, folded-panel rails |
| `--btn-h-lg` | 40px | Large buttons (`.btn.lg`): a panel foot's primary, nowhere else |
| `--head-h` | 48px | A panel's header, the page header |
| `--label-w` | 88px | The label column of a panel's rows (`Row aligned`), so controls start on one line |
| `--dot` | 6px | A status dot |
| `--row-h` | 32px | List and table rows |
| `--sum-h` | 36px | A panel's summary row (`Rows`) |
| `--hit-min` | 24px | Smallest click target (disclosures, timeline marks) |
| `--icon-hit` | 28px | Icon buttons (`.icon-btn`): above the 24px floor |
| `--appbar-h` | 48px | App bar |
| `--notice-h` | 0, or the bar's height | The full-width notice under the app bar while one shows (`Notice bar` sets it). A screen as tall as the window takes both off its height |
| `--lane-h` | 28px | One camera on the timeline |
| `--row-folded-h` | 20px | A folded timeline row; the line that heads the cameras |
| `--motion-lane-h`, `--light-lane-h` | 24px | The Motion row; the Light row on Color |
| `--check-lane-h` | 26px | The To check row: its flags are 20px and take a press over 24 |
| `--grab-h` | 6px | The strip on a row's bottom edge that sizes it. It can be hit in a `--hit-min` square over the row's icon |
| `--seg-inset` | 2px | Between a segmented row's track and the lit segment |
| `--cam-status-w` | 144px | Import: every row's status starts on one line |
| `--sync-row-pic-w` | 96px | A camera's picture in Sync's list |
| `--scope-w`, `--stage-cam-w` | 232px, 196px | Color's side columns: the scopes, the cameras |
| `--wheel-w` | 116px | A color wheel |
| `--ws-min-h` | 520px | The Timeline never gets shorter than this; the page scrolls instead |

**Layout**: `.screen` (880px max) is for Projects home only. Project screens use `.workspace`: full width, `--sp-4` vertical and `--sp-5` horizontal padding.

**Side padding inside a control**: 12 on a button and a field, 16 on the 40px button, 8 on a segment, a chip, a menu item and a quiet button in a panel. Slider rows stand 36 apart everywhere (28 and an 8 gap).

**Corners**: one for everything you click or type in, one for what sits inside it. The app is the exception to the brand kit's pill-shaped buttons (a pill beside a field and a menu made three shapes on one line); the website keeps its pills.
| Token | Size | Use |
|---|---|---|
| `--r-sm` | 6px | What sits inside a control, a tile or a picture: the lit segment, thumbnails, badges, tags, keys; timeline blocks and cuts |
| `--r-ctl` | 8px | Everything you click or type in: buttons, fields, number boxes, segmented rows, chips, menu items, crumbs, rows that light up; names on the picture |
| `--r-md` | 11px | Tiles, notices, menus, popovers, toasts |
| `--r-lg` | 16px | Panels, dialogs, the picture |
| `--r-pill` | 999px | Only what is round by nature: switches, slider thumbs and tracks, dots, grips, the count on a step |

A screen places a control; it never reshapes it. `language.test.ts` fails when a style gives a button, field, segment, chip or menu item a corner, height, side padding or text size that isn't one of these, or a pill to something that isn't round.

**Rules** (1px `--border`): one under a panel's header, one above its foot, one between timeline rows, one between a panel's summary rows (§8 Rows). Never between plain sections in a panel (space does that), never round a page header.

**Elevation**: flat, no gradients. Only overlays lift, all with one `--shadow-pop`.

**Layers** (z-index; never a literal number)
| Token | Value | What |
|---|---|---|
| `--z-1`, `--z-2`, `--z-3`, `--z-4`, `--z-5` | 1–5 | Stacking inside one component (lane marks, hit targets) |
| `--z-transport` | 5 | Sticky transport |
| `--z-readiness` | 10 | Import's sticky page header (`.import-header`) and the notice bar |
| `--z-appbar` | 15 | Sticky app bar |
| `--z-menu` | 30 | Menus |
| `--z-popover` | 40 | Popovers, tour cards |
| `--z-dialog` | 50 | Dialog and scrim |
| `--z-toast` | 60 | Toasts, above everything |

## 6. States
| State | Look |
|---|---|
| Hover | One surface step up (`--surface` → `--surface-2`); secondary buttons go to `--surface-3`; primary mixes 12% `--text` into `--accent`. Timeline marks (sections, songs) brighten one step; a drop flag gets a faint `--text` wash; disclosures underline their title. Never accent. |
| Corners | A hover or selected fill always has rounded corners, `--r-sm` at least, and a list row's highlight reaches 8px past its words. Only full-bleed timeline rows (songs, sections, lane heads, Motion marks) are square. `language.test.ts` checks it |
| Focus | 2px `--accent` outline, 2px offset, on every focusable element (`:focus-visible`), while the focus is moved with the keys: it comes with Tab, or arrow keys that move the focus, and goes with the next click (`data-keys` on the page, `lib/focusRing.ts`). A click never leaves one, also not after a shortcut. Never removed for Tab, and never square: an element with no radius of its own gets `--r-sm` while focused. Inputs also turn their edge `--accent`. Inside a clipping row or box (cuts, blocks, Motion cuts, segmented buttons, row-head buttons, the ruler, the clip editor's vertical window) the outline sits inset (−2px) so it is never cut off. Tiles and chips use the same accent ring at 2px offset; the layout dividers get the ring and an accent hairline; the camera mix bar rings as a whole while a divider in it has focus (the bar clips a thumb ring). The first Tab stop is a "Skip to content" link (visible only on focus) to the screen's `<main>`; while a side panel is up, a "Skip to the panel" link after it goes to the panel's title, past the timeline's rows. |
| Tab order | Each timeline row is one Tab stop (Songs, Sections, Cuts, Motion): `,` and `.` go to the mark before or after (`lib/useRowStop.ts`; on Cuts and Motion they step the selection). Without it the step's panel came after more than 160 stops. |
| Active (pressed) | `translateY(1px)`; primary also darkens. |
| Disabled | `--disabled-opacity` (60%: muted words still read at 3:1 on every surface), `cursor: not-allowed`, no hover change. The reason is shown as visible text nearby, never only in a tooltip. |
| Busy | A button shows its busy label ("Replacing…"), is disabled and has `aria-busy`. |
| Error | `--danger` text under the field, linked with `aria-describedby`. |
| Selected | `--selected-bg` plus a `--selected-bar` (2px) `--accent` bar at the left edge. Where a bar doesn't fit, an `--accent` edge instead: the selected tile's 2px ring, the drop flag outline, the cut range (`.shot-range`). |
| Pressed toggle | A ghost button with `aria-pressed="true"` sits on `--surface-3` in `--text`, with no edge (Loop). |
| Stale or loading | `--disabled-opacity` too: a frame still seeking, an old trace while new peaks load, a visited check point. Never blanked. A whole panel that is out of date but still read (the song map's, the Cuts controls) uses `--stale-opacity` (85%: muted words keep 4.5:1). |
| Not loaded yet | The panel keeps its title over `Skeleton` rows and a screen-reader "Loading…"; a list or project shows its own shape in skeletons. Never an empty panel, and never another panel in its place. |
| Load failed | A `Notice` in the place of what is missing, with Try again. A row whose cuts failed to load never says "No cuts yet". Something whose drive or folder is away keeps its menu, so it can be found again or removed. Say which it is: a drive that is away ("Offline. Connect the drive with {folder}.") or a file that is gone from a drive that is there ("{file} was moved or deleted."). Both offer **Locate…**. |
| Loading for long | After 6 s the gray rows say "Still loading. Your Mac is busy." (`ui/SlowNote.tsx`), on every screen that waits. A preview picture says "Loading the preview…" and, after 20 s, "The preview is taking long to load." with Try again (`lib/useSlowLoad.ts`). |
| Something small didn't load | Said once, near what is missing, with Try again: never a part that quietly isn't there. While the engine is lost only the app's own notice shows. |
| Words of an error | Never raw text: the engine's own sentence when it wrote one for people (`plainDetail` in `lib/errors.ts`), else what failed and Try again. The raw text only under Details. A failure is shown by the control that was used. |
| Turned off while it works | A `Button` that had the keyboard's focus gets it back when it is on again. A menu opens with its first item focused. |
| Narrow window, jobs running | At 1240px and under the Jobs button drops its bar (the percent says it); beside a failure it shows only the counts ("5 jobs", "2 failed"). The rest is in its list. The top bar never runs past the window. |
| In the Mac app | The window's own buttons sit in the top bar: it starts 92px in, 16px in full screen. About's button is the same shape as the app's. |
| Links | `--text` with an underline, never accent. Link-styled controls (`.btn`, steps, the brand) have no underline. |

## 7. Motion
- `--t-fast` 120ms ease-out: hover, focus, color changes, the switch knob.
- `--t-med` 200ms: progress bar width (linear).
- `--t-slow` 240ms: a project picture's zoom on hover.
- Loops: `--pulse` (1.4s) for a running status dot and the soft shimmer on a picture that is still loading (`.pic-loading`); `--sweep` (1.2s) for the indeterminate progress bar. No entrance animations.
- `prefers-reduced-motion` turns off every transition and animation; the indeterminate bar becomes a still, dim full bar.
- Effects in the program monitor are content, not UI motion. They follow the "Effects in preview" switch, which starts off under `prefers-reduced-motion`.

## 8. Components
All live in `ui/src/ui/` and are imported from `ui/src/ui/index.ts`. Each keeps the ARIA roles the screens' tests look for. See them all at `/_design`.

### Button and IconButton
- **Purpose**: every clickable action. A fill with no edge, `--r-ctl` corners, 12px either side of the words.
- **Variants**: secondary (default, `--surface-3` fill, `--surface-4` on hover); `primary` (white fill, `--accent-ink` text, one per screen); `ghost` (no fill, muted text, `--surface-2` on hover); `danger` (a ghost in `--danger` text, in a dialog too).
- **Sizes**: `sm` 28px, md 32px, `lg` 40px with 16px sides (a panel foot's primary only).
- **States**: hover, focus, pressed, disabled, busy (`busyLabel`, `aria-busy`), pressed toggle (`aria-pressed`).
- **IconButton**: a 28px square with the same corners (`--icon-hit`), ghost by default; `label` is required and becomes its `aria-label` and tooltip.
- **Icon and label**: the icon is left of the words, 8px away (the button's `gap`).
- **Labels fit**: a `.btn` is one line (`white-space: nowrap`) and never shrinks under its words (`flex-shrink: 0`); the row around it wraps (`.row.wrap`). `/_design` has a 240 px "Labels fit" sample with the longest labels, and `tokens.test.ts` guards the rules.
- **vs a link**: a button does something; a link (`a.btn` when it must look like one) goes somewhere.

### Icon
- Every symbol is `<Icon name>`: 16px (20px in the app bar), 1.5px stroke, `currentColor`. Never a typed character, in JSX or in CSS `content`.
- A fold's chevron sits at the right, points right when closed and turns down when open (`.disclosure-glyph`).

### NumberBox
- **Purpose**: every number to type: beside a slider (`AmountRow`) and on a row of its own (`NumberInput`: All settings, Watermark). Nothing else draws one (`ui/src/ui/NumberBox.tsx`).
- **Look**: 28px high, `--r-ctl`. The number (`--type-data`) and its unit (muted caption) stand together in the middle of the box, so the space around them is even; the unit is never outside it. `--number-w` 56px, or `--number-wide-w` 96px for a unit that is a word and for long numbers. Its right edge is the panel's.
- **Edge**: like every field: a `--surface-3` fill, `--control-edge` on hover, `--accent` while typed in, `--danger` when the number can't be used.
- **Color's rows** stand without a unit, so their sliders are one length.
- A press anywhere in the box is a press on the number, which is picked whole.

### Field (with Input)
- **Purpose**: a label above its control, a hint and an error below.
- **Look**: label `--fs-sm` muted; `.input` 32px, 12px sides, `--surface-3` fill, `--r-ctl`, no edge at rest; `--control-edge` on hover, `--accent` while typed in; `.field-hint` muted; `.field-error` in `--danger`.
- **ARIA**: the label's `for` matches the control; hint and error ids go in `aria-describedby`; the error has `role="alert"`.
- **States**: focus, disabled, error, placeholder (muted).

### Segmented
- **Purpose**: pick one of a few short options that apply at once (Energy and Shot plan on Cuts, waveform zoom, view mode), and the app's presets in place of a stepper or slider: 0 / 5 / 10 / 15 / 30 s (Export's Before and After), Off / Low / Medium / High (crowd sound), 1 / 2 / 4 / 8 / 16 beats (a cut), 8 / 12 / 16 / 24 / 32 bars (a clip: those that fit 15 to 60 s at its tempo), Off / 1–4 s (a clip's fade out).
- **A saved value that isn't a preset** shows as its own extra option, checked, in its place in the order ("Custom" for a Motion strength saved by an older version, or a crowd level that is no preset; a clip's current length), so nothing jumps and nothing is hidden.
- **Labels stay short** (a word or a number): a label that needs a name or a picture is a tile instead (see Tiles).
- **Look**: `.segmented`, a `--surface-2` track with no edge (`--r-ctl`); the checked option is a `--surface-3` fill (`--r-sm`, 2px in, so the corners run side by side) in `--text`, the others muted. 8px either side of a label.
- **One highlighted state per row**: the fill is for a value chosen here. A value the row only follows (`inherited`: a section following the whole set's Motion, a camera's zoom following its mount) is marked quietly, a 2px `--text-muted` underline in the same weight, never a second fill or bold; it is still the checked option for screen readers. `.segmented.sm` is 28px. One look everywhere. Option labels never wrap or truncate (`white-space: nowrap`); an option may carry a `title` with the longer words.
- **Something changed there** (`dot`: Color's levels): a 5px dot at the label's top right corner, outside the label's box, with "Changed" in the tooltip. It never moves a label, so the four levels share the width with even room.
- **Keyboard**: arrows move and choose (wrapping); one tab stop (roving tabindex).
- **ARIA**: `role="radiogroup"` with a label; each option `role="radio"` and `aria-checked`.

### Switch
- **Purpose**: one on/off setting with a visible label (e.g. Effects in preview).
- **Look**: `.switch`, a 28 × 16 track: off `--surface-3` with a muted knob at the left; on a `--text` track with a `--bg` knob at the right. Position carries the state, not accent.
- **ARIA**: a `button` with `role="switch"` and `aria-checked`; the label is inside it, so the whole row is the hit area.
- **vs Segmented**: a Switch is on/off; Segmented picks between named options.

### ChoiceTiles (`ui/ChoiceTiles.tsx`)
- **Purpose**: a pick-one choice as tiles in a grid, always on screen, never behind a menu or popover: a camera's role on Import (icon tiles), a section's type in the song map's panel.
- **Look**: `.choice-tiles`, `.choice-tile`: an icon or picture over a name that wraps and is never cut; no edge at rest; the chosen one has the tile ring. `value` null lights none (nothing chosen yet).
- **Keyboard / ARIA**: a `radiogroup`; ← → move and choose one tile, ↑ ↓ a row; one tab stop.

### Slider (`ui/Slider.tsx`)
- **Purpose**: a continuous amount, in five places only: the timeline's zoom (Transport), Motion's amounts (zoom, punch, shake and the rest, each inside its row), how strong the camera match and the look are, the Color step's controls, and the moment shown in All settings. Never a choice of a few (Segmented), and never the only way in: Motion's presets come first.
- **Look**: a 4px track in `--control-edge` (3:1 on the panel) and a 12px `--text` thumb. `fill` lights the track up to the thumb in `--text`: an amount, where 0 is none. In a panel it always has its number beside it in a field (`AmountRow` in `components/motion/Numbers.tsx`): label column, slider, `NumberBox`; the label and number go above the slider when the panel is narrow.
- **When it saves**: `onChange` is every step of a drag (the timeline's zoom). `onCommit` is once, when it is let go, or 0.4s after the last arrow key: one save and one undo step.
- **Keyboard / ARIA**: a native range input. It keeps ← → ↑ ↓, Home and End while focused; a drag gives the focus back. `aria-valuetext` has the unit. ⌘Z and Space keep working after a drag.

### Tile and TileGrid (`ui/Tile.tsx`)
- **Purpose**: a thing with a picture and a name: Looks, camera pickers, clips, roles, recordings.
- **Look**: `--surface-2`, `--r-md`, no edge; `--surface-3` under the pointer; selected is a 2px `--accent` ring drawn over the picture. Picture 16:9 (`--r-sm`, inset) or 9:16 (`shape="tall"`, edge to edge); name 13 / 500, wraps; one caption line; a `badge`; `tools` (its own icon buttons) on the top right corner. The Look being tried on the picture wears a 2px `--text-muted` ring (`.trying`), so it is never taken for the chosen one.
- **`TileGrid`** fits as many equal columns as `min` allows. With `options` it is a pick-one radiogroup (one tab stop, arrows move and choose); with children it is a named group of `Tile`s, each a plain button.

### Row (`ui/Row.tsx`)
- **Purpose**: one line of a panel: settings, section types, camera zooms, drops. Label left, value or control right, 32px at least.
- `aligned` puts the label in the `--label-w` column. `onClick` makes the whole row one button with a chevron at the far right and `--surface-2` under the pointer; `action` is a control of its own on it (Reset). `dot` marks a changed setting and says "Changed" to a screen reader.

### Section (`ui/Section.tsx`)
- A `.t-heading` title, 8px, its content; 24px to the next section, no rule. `action` sits at the title's right. `collapsible` folds it, remembered under `storageKey`. Inside `Rows` it is a summary row.

### Rows (`ui/Rows.tsx`)
- **Purpose**: how every side panel shows its settings. One line per setting: its name at the left, what it is set to at the right in `--text-muted` ("Loudness  YouTube", "Watermark  Off"), a chevron. The closed panel is a summary of itself, and fits a 1440 × 900 window without scrolling.
- Its children are `Section`s, each with a `value`. A press anywhere on the line opens its controls in place; **one row is open at a time**. The panel's main decision comes first and starts open (`first`). `storageKey` remembers the open row where the rows come and go with what is selected (Cuts, Motion, Color).
- `--sum-h` (36px) at least, a 1px `--border` line between rows, `--surface-2` under the pointer. Name in `--text` 13 / 500. A long value wraps to a second line; neither is ever cut. The line pressed stays under the pointer when a taller row above it closes, then the panel scrolls until the opened controls show.
- `action` (Hear, Copy) shows while the row is open. `reset` (an undo arrow named "Reset {setting}") shows open and closed, only when there is something to take back. `lead` holds a camera's number. `hold` keeps a row open while it needs an answer. `lazy` makes the controls only while open (a tool that draws on the picture).
- Something wrong inside a closed row is said in its value ("Can't be saved like this"), and what is running or was saved is said in the panel's foot: a closed row never hides a problem.
- Each row is an h3 with a real button: named by its title, described by its value, `aria-expanded`, `aria-controls`. Inside an open row a `Section` is a plain titled part. A row never holds rows, with one exception: a clip's **Cuts** and **Motion** hold those panels' own rows, set in behind a 1px line.
- Every row is a landmark named by its title, so its title is never the panel's own name or another region's: "All drops" in Drops, "Camera mix" in Cuts.
- Rows that belong together (a camera each) stand in a `RowGroup`: a heading, then its rows. They still open one at a time with the rest of the panel.
- A row that can't be opened now (`unavailable`) keeps its place, dimmed, with the reason in its tooltip. A value that needs a look is a `WarnValue`: the warning mark, then the words.

### Tiles in the panels (`CameraTiles`, clip tiles, cut camera tiles)
- **Purpose**: a choice or a place to go whose label is a name or needs a picture. Two across, never a segmented row.
- **Section types are rows, not tiles** (`KindRows` in `components/cuts/controls.tsx`, Cuts and Motion): "Drop  8 beats", "Build  16 to 2 beats", each a `Row` that opens that level. They sit inside the row "Cut about every" on Cuts. A type with its own setting has the changed dot and a Reset beside its value.
- **`CameraTiles`** (`components/CameraTiles.tsx`; Export room sound and Match to, a clip's crowd camera): the camera's picture (`CamPicture`), its number chip and full name on one line under it. A radiogroup (`role="radio"`, arrow keys); names are the camera names. A room sound among them shows the shape of its sound (`RoomWave`) and no number.
- **Clip cards** (`ClipCard`, a tall 9:16 `Tile`) and the cut's **camera tiles** (`CutLevel`, with pictures) follow the same rules; a camera name is never clamped, the tile grows. On the Cuts row a camera's name shows whole or not at all (its number chip stays). A clip card reads: the song (two lines, then clamped; the whole name is its `title`), what follows the name's last " · " on its own line, never cut ("Drop 2", `tileName`), then its state, a dot and words. Its length sits on the picture.
- **Text**: names wrap to a second line, never an ellipsis.

### Camera mix bar (`MixEditor`)
- **Purpose**: each camera's share, as one bar split between the cameras (shares always add to 100; `normalizeMix` rounds an old mix that didn't). Replaces sliders and % boxes.
- **Use**: drag a divider, or focus it and use the arrow keys (steps of 5). Each divider is a range input named "{camera} {role} target" whose value is where it sits; `aria-valuetext` says that camera's percent and, after an edit, what the cut came to. Commits on release, Enter, blur or 400 ms after the last key.
- Under the bar, only what needs saying: a camera noticeably off its ask ("GOPRO 1 in the cut now: 30%") and the engine's reason.

### StepTrail (the app bar's step bar)
- **Purpose**: the project's eight steps with done (a check) and current: Import, Sync, Drops, Cuts, Motion, Color, Clips, Export (`projectSteps` in `lib/steps.ts`; ⌥1–8 go to them). A whole event has three: Import, Sync, Sets (`EVENT_STEPS`; ⌥1–3); Sets is done once every marked set has its project. Drops to Export are six routes of the Timeline screen (`/p/:id/drops`, `cuts`, `motion`, `colour`, `clips`, `export`); Clips and Export are pages of their own, without the timeline; the old `/timeline?step=` redirects to the matching one (Drops if none).
- **Done rules**: Import is done when Continue would be enabled. Sync is done when every usable recording (online, not failed: the set Import counts) is synced or set by hand and nothing needs a look; with no usable recording it is not done. The engine says the rest (`GET /steps`, `api/steps.py`) on Import and Sync and until the Timeline has loaded; from then on the Timeline reports it live (`TimelineStatus`). The Projects home's card marks its steps by the same answer. Drops is done when every found drop has a yes (a no removes it); the possible drops after that are optional. It carries the count of drops still waiting for an answer as a badge, the same number as the Drops strip, panel and the song map's "to check"; Cuts, Motion and Color are done once an edit exists; Export is done once an export has been written since the edit last changed (the engine's `done`); Clips is done once there is a clip and every clip has been exported since it last changed (`clipsStepDone`).
- **Look**: `.step-trail`; `.trail-step.current` is `--text` 600 with an accent underline; `.trail-step.done` shows a green check. An optional `badge` (the `Badge` primitive) follows the label: Sync carries its live attention count.
- **ARIA**: a `nav` named "Project steps"; the current step has `aria-current="page"`; a done step is read "{step}, done", the current one too; `name` overrides the link's name ("Sync, 2 need attention").
- **The marks are the same on every screen**: a finished step shows its check wherever you are, the step you are on included (it is `--text` 600 with the underline as well). An unfinished step shows its icon.

### Ladder
- **Purpose**: the editing ladder's breadcrumb (Whole set, All drops, Drop 2, Cut 47). It shows from the second level down: at the whole set there is nowhere to go back to.
- **Look**: `.ladder`, `.ladder-pill` on `--r-ctl`, a long name wraps left-aligned; the current one on `--surface-3` in `--text`, the others muted with no fill; a chevron between (`.ladder-sep`).
- **ARIA**: a `nav` named "Editing level"; the current one has `aria-current`.

### Menu (MenuButton and ContextMenu)
- **Purpose**: a short list of actions. One implementation (`Menu.tsx`) for every ⋯ menu and the right-click menu.
- **Look**: `.menu` one surface up, no edge, `--r-md`, `--shadow-pop`; items `.menu-item` (32px, 8px sides, `--r-ctl`); a check column (`.menu-check`); an item's `divider` draws a thin `.menu-sep` line above it, starting a group; muted `.menu-note` lines for hints ("Unlock it to re-cut."). When one item has an icon every name starts on the same line, with an empty space where an item has none, and a hint stands under the name. Destructive items use `--danger` text (`.danger-text`), never a fill. `.menu.context-menu` sits at the pointer, kept inside the window.
- **Keyboard**: ↑ ↓ (wrap), Home, End, type-ahead by first letter, Enter chooses (Space too, where nothing on the screen plays), Tab closes. Focus starts on the checked item, else the first enabled one.
- **Submenus**: replace the list in place with "Back" first; the menu draws the chevron, so a label is words only.
- **Closing**: Esc, a click outside, or a choice. Focus returns to the trigger (or to what had it before a right-click).
- **ARIA**: trigger has `aria-haspopup="menu"` and `aria-expanded`; `role="menu"` with a name; items `role="menuitem"`; an item that is one of a set is `menuitemradio` with `aria-checked`.
- **Never a menu of one**: `MenuButton` with a single item renders that action as a plain quiet button (its reason beside it when it is off; `singleIcon` for a tight row, e.g. a recording's Remove). Help is the one stable trigger that changes what it does (`direct`).
- **Only for actions, never for a choice**: a pick-one value is a Segmented row or Tiles, an on/off view option a toggle chip. A ⋯ menu holds a panel's rare actions ("Reset camera mix", "Use these settings for new projects", "Back to what BoothSync found").
- **In use**: the app bar's Help (`shell/HelpMenu.tsx`), a "?" icon button named "Help". On a screen with a tour it is a menu (title "Help (?)"): the tour first ("Show the Export tour", registered through `useHelpTour` in `lib/help.tsx`), then "Keyboard shortcuts" (`?`). With no tour it opens the shortcut sheet directly (title "Keyboard shortcuts (?)").

### Popover
- **Purpose**: a non-modal panel under its trigger (the jobs list, an InfoTip). It is drawn above the timeline's rows, and closes or moves with its trigger when the layout changes. It opens under its trigger, over it when there is no room, and beside it when there is none there either (`placePopover`): never over the app bar's steps.
- **Look**: `.popover` one surface up, no edge, `--r-md`, `--shadow-pop`.
- **Closing**: Esc, a click outside it and its trigger, or a route change. Esc returns focus to the trigger.
- **Focus**: goes to the popover as it opens (Tab then walks what is in it), and back to the trigger when it closes with the focus inside.
- **ARIA**: `role="dialog"` with a name; not modal (the page stays usable).
- **vs Dialog**: a Popover is a glance beside your work; a Dialog stops you for a decision.

### InfoTip
- **Purpose**: the info icon next to a label that still needs one or two sentences of explaining.
- **Look**: `.info-tip`, a round `--hit-min` button in muted text; opens a Popover (`.info-tip-body`, 280px max).
- **ARIA**: named "About {label}", with `aria-expanded`.

### Dialog (and ConfirmDialog)
- **Purpose**: a decision that stops the flow (confirm a destructive action, create a project, the `?` shortcut sheet).
- **Look**: `.overlay` (the `--scrim`, the dialog 15vh from the top) plus `.dialog` (440px, `--r-lg`, `--shadow-pop`). The body scrolls when tall; `.dialog-actions` stays visible.
- **Focus**: trapped inside; starts on the safe action (Cancel) in a confirm.
- **Closing**: Esc or a scrim click, unless it's busy or a form is dirty (`dismissible` false).
- **ARIA**: `role="dialog"`, `aria-modal`, named by its title.
- **ConfirmDialog** (`components/ConfirmDialog.tsx`): built on Dialog; the confirm button is `danger`: red words, no fill. Settings' Forget asks too: it can't be undone. A button ends in … only when pressing it asks first ("Sync all again…" when his moves would go, "Sync all again" when not).

### Toast
- **Purpose**: a short confirmation, or an action you can undo ("Removed Drop 4 · Undo").
- **Look**: `.toast` one surface up, bottom right in `.toast-region`, `--r-md`, `--shadow-pop`; an optional ghost action. Goes after 5s; hovering or keyboard focus inside it pauses it. Three at once: a fourth takes the place of the oldest with no action, so an Undo stays its full time (five at most). `useToast()` returns a function that takes the toast away early: an Undo toast belongs to its one change (a removed drop, a deleted clip, a removed tracklist, a removed camera) and goes as soon as something else changes, so its Undo never takes back a different change.
- **ARIA**: the region is always present with `aria-live="polite"` and `aria-atomic`, and has no role, so each screen's own `role="status"` stays unique.

### Notice
- **Purpose**: an inline message that stays until its cause is fixed.
- **Look**: `--surface-2`, `--r-md`, no edge. A warning starts with a `--st-review` dot, an error with a `--danger` one. Optional action button ("Retry").
- `.notice-bar` is the full-width version under the app bar ("BoothSync's engine stopped"). It takes its height from the screen under it (`--notice-h`), so the page still ends at the window's foot and the foot buttons stay put.

### Badge
- **Purpose**: a status, always as words. `.badge` plus `.ok`, `.review`, `.manual`, `.offline`, `.running`, `.failed` (see Status).
- **Look**: a `--surface-3` tag (`--r-sm`), 12 / 500, the words in the status color. A count is `.t-data`.

### StatusDot
- 6px: `ok`, `review`, `failed`, `offline`, `running`, `rec` (the last two pulse). Always beside its words; `label` names it where there are none. `rec` is for a live recording or render only.

### Progress
- **Purpose**: a job's progress (`JobProgress`).
- **Look**: `.progress-bar`, 4px; `.progress-msg` muted `--fs-sm`. Failed: the bar and message turn `--danger`. No value: an indeterminate slide.
- **ARIA**: `role="progressbar"`, named, `aria-valuenow` 0–100 (absent when indeterminate).
- **An honest bar**: a job's steps take the share of the bar that they take of the time, measured on a real set. A step of more than a few seconds moves the bar while it runs.
- **Time left** comes from `lib/timeLeft.ts` and nowhere else. A running job goes by its pace so far and lately; a waiting one by its footage's length and this Mac's pace; a batch counts the waiting jobs and what runs side by side. It counts down steadily and changes only when the estimate is well off. Nothing is shown until it is known.
- **Its words**: "About 12 min left" on a line of its own, "40% · 12 min left" beside a number, "less than a minute left" at the end. Never "~" and never "1 min" for the last seconds.

### Skeleton
- **Purpose**: the shape of content that is loading. `.skeleton`, a `--surface-2` block, `aria-hidden`. No shimmer.

### EmptyState
- **Purpose**: nothing here yet. `.empty`: an optional small picture (`icon`: footage, project or clips), a 2–3 word title (`.empty-title`, "No footage yet"), and one action ("Go to Import", "Back to clips"). It stands in place of what it is about, never above an empty copy of it. A longer explanation is the title's tooltip (`hint`); a body line only when a screen really needs one.

### Panel and Disclosure
- **Panel** (`ui/Panel.tsx`): `--surface`, `--r-lg`, no edge, a named `section`. A 48px header (`.panel-head`, which the layout drags by): icon, `.t-title`, an optional count, one ⋯ or icon button. A rule. A body that scrolls, padded 16; on the edit steps its first line is a `StepNote`, a region named "Status": one quiet line of what is true now, with its links. An optional `foot`: a rule, 16, the primary `lg` at full width, the others in equal columns under it. No panel has header CSS of its own. The drag holds the pointer from the first press, so a quick pull moves it too; Escape puts it back.
- **Disclosure**: a fold outside a panel's settings, for detail ("Also saved" under an export, the shortcuts sheet's "Other steps · Everywhere", an error's Details). Its summary fits on one line. `.disclosure-btn` at `--hit-min`, title, optional muted summary, the chevron at the right; `aria-expanded` and `aria-controls`.

### Transport (`Transport`, `TransportExtras`)
- **One bar, three groups**, the same on every step: play and the timecode · Program / Cameras, then **Snap** · the two zooms. 28px controls, 8 inside a group, 24 between (8 in a window up to 1200px wide). Undo and Redo sit at its left, **View** at its right. It fits one line at 1100px; `--transport-h` 40px is a minimum and it wraps only when the panel is dragged very wide.
- **Zoom**: two pairs, each an icon button and its slider. **Fit width** (`\`, the whole set) with **Zoom in time**, logarithmic, from the whole set to a few seconds, around the playhead when it is in view and the view's middle when not. **Fit height** (every row on screen fills the timeline exactly) with **Row height**, which scales them all. Pinch, − and =, and ⌥ + scroll move the same sliders. A slider is 96px, 48 at its shortest and 40 in a window up to 1200px wide (`--zoom-slider-w`, `--zoom-slider-min-w`): a `--surface-3` track, a round `--text` thumb. It takes the arrow keys while focused and gives the focus back after a drag.
- **Snap** (`G`, `lib/snap.ts`): a magnet and its word, `--surface-3` while on (`aria-pressed`); on until turned off, remembered on this Mac for every project. A drag along the timeline then lands on a drop or a song's start from 7px, else on the nearest beat (a beat is 8px or wider) or the nearest bar. A press on the ruler snaps too; a click on a row goes to its exact point, so the cut clicked is the cut under the playhead. Outside the music and where the beat is unsure nothing pulls. While the drag lasts a white label beside the playhead's head says where it is ("Drop 1", "Song 3 starts", "Bar 505, beat 3"). With no beats yet the button is off and its title says so.
- **Undo / Redo**: two IconButtons over the one history (song map, edit, clips), `⌘Z` / `⇧⌘Z`. Their names stay "Undo" / "Redo"; the title says what ("Undo Not a drop"), or why there is nothing ("Nothing to undo"). Pressed while a change is still saving, they wait and run once it has saved, in the order pressed (`lib/queuedSteps.ts`): no press is dropped.
- **View** (`ViewMenu`): one popover of everything about how the screen looks. Switches: Possible drops (n) and Beat warnings (both off by default), Phone buttons with a clip open, and **Hear the room** when the project has room sound (off by default: the room under the music while the timeline plays, `components/RoomAudition.tsx`). Buttons: Show the start / Show the end on Export. Then Reset row heights, the layout tiles, Panel side and Reset layout. It opens above the bar when there is no room under it.
- **Time**: only the timecode shows; the set's length and the frame rate are its title and sr-only text. A passing state ("Loading…", "Can't play") floats over the foot of the picture, so nothing moves.
- **Lane heads** (`TrackHead`) are one grid, 160px wide: the chevron that folds the row at 4, icon (or camera chip) at 24, name at 48 (13 / 500), one line, and at the right a count (`.t-data`) or the ⋯. No second lines: a state is a 6px dot with its words in the tooltip. A camera's role shows after its name only when it fits; the name is never cut (the column widens for it, up to 220, then the name takes the lines it needs, in 12px past two, and the row is never shorter than its name (`nameFloors`); folded it is one line; by hand the column goes to 360). The Cuts row's name is its count with its unit ("53 cuts"); locked cuts and liveliness are its tooltip. "Not saved. Try again" floats beside the head, over its row; a failure the open panel already shows ("Couldn't make the cuts.") is not said there too.
- **Side panels** are all `Panel` with the same body: 16 all round, `Section`s 24 apart with no rules, 8 inside one, every control starting and ending on the same two edges. `Row aligned` puts labels in one column, so the controls under each other start on one line. Buttons side by side share the width in a `.btn-row` and wrap when their words need it. The song map's panel (`TimelineSide`) is the Drops step's; on Cuts, Motion and Export it shows only while something on the song map is picked or the analysis needs attention, so each step's own panel stands alone. At the narrowest (240px) a control that no longer fits beside its label goes under it, whole: `shots.mjs` opens every row at 240 and lists what runs past the edge.

### PageHeader (`ui/PageHeader.tsx`)
- The one line at the top of Import and Sync: no box, no rule, 48px. One status line (13 / 500) at the left, quiet `links`, then `secondary` and `action`: the button that fixes what the line says (Sync all, Start them), never the way forward, which is in the app bar. `detail` is read out, not shown. A region named "Next step".
- Drops, Cuts, Motion and Color have none: the picture gets the height, and the panel's `StepNote` says where things stand. **Drops**: the panel's meter says it. **Cuts**: "Your cut is ready", then **Watch drop 1** (secondary, full width). **Motion**: which it is, "Club motion" ("Your own motion", "No motion on your cuts", "No cuts yet" before there are any).

### Next pill (`shell/NextStep.tsx`)
- The way forward, one pill at the far right of the app bar, before the jobs and help: "Next: Cuts" and a chevron. The same place and width on every step, so it never moves; none on Export, the last step. The screen owns it (`NextStepButton`) and the app bar holds it (`NextStepSlot`).
- **One white button per screen.** Which one:

| Screen | White | Next |
|---|---|---|
| Home | Continue (the first card's only); New set only when no project can be opened | none |
| Home, no projects yet | Two, and only here: Choose set folder… and Choose event folder…, equal because the choice is the question | none |
| Export, a set of an event just saved | Use on other sets…, while another set of the event isn't finished; then Save something else | Save something else |
| Import, Sync, Drops, Cuts, Motion, Color, Clips | Next, unless the screen holds something more pressing (Sync all, Accept, a drop's Yes, Make cuts, Update cuts, Re-run analysis) | white or gray |
| Export | Save, in the bar at the bottom ("Save the full video", "Save 3 clips", "Save 4 videos"); Continue while a line from last time waits; Save something else once all is saved | none |
| Clips, one clip open | Save clip; on the page, Add a clip for every drop with none, and Save 2 clips while selecting | gray |

- Off, it is gray and says why in a few words in place of its name (`.next-why`: "Waiting for sync", never a second line in the bar), one thing at a time ("Add the music first", then "Add a camera first"). An off button's reason is on the screen, never only in a tooltip or for a screen reader. It is off only when the next step has nothing to work on ("Make your cuts first"); drops left to check never turn it off.

### NextStepStrip
- The older form of PageHeader, kept only in `/_design`. New screens use PageHeader.

### Tour
- **Purpose**: first-run coach marks, 2–3 per screen, each one line, pointing only at controls that exist.
- **Look**: `.tour-card` (280px, one surface up, no edge, `--shadow-pop`) beside its target, and a `.tour-ring` (2px `--accent`, `--r-md`, a soft accent halo) round every element the step targets, so a row step rings the head and the track as one row. The ring is cut to any panel that scrolls, follows its target when it resizes, and jumps between steps (no slide); the card sits by the visible ring. A title and one short line, progress dots (sr-only "Step 2 of 3"), a small close button (named "Skip tour", title "Skip tour (Esc)"), then Back (from step 2) and Next / Done. The target scrolls into view first.
- **Behavior**: no scrim, so the page stays clickable. Opens once while unseen; seen-state is stored per screen in `localStorage` (`boothsync:tour:{id}`, safe if storage is blocked). `useTour().start` replays it (from Help). It takes focus only when re-opened by hand.
- **ARIA**: `role="dialog"`, named by the step title.
- **Accent**: while a tour card is open, its Next / Done is the one accepted second accent button, because the card is a temporary top layer, like a dialog's own primary. It leaves with the card.

### Sync check (`SyncInspector`, `SyncFineTune`, `SyncDetails`, `ManualOffset`, `ProxyFrame`)
- **Purpose**: one `Panel` that answers "is this camera in time with the music?". It opens in one of two ways, and a key or button never acts on something out of sight.
- **The check** (a camera that is in time): its name, the picture as big as the window allows, **Play to check** and "The hands should match the music." Nothing else. Play runs the preview with the music, eight seconds round and round, from a spot BoothSync checked. The picture is kept on the sound by `PictureFollower` (`lib/pictureFollow.ts`), never by changing its speed.
- **The fix** (a camera that needs a look, or "Looks off?" on its row): one plain line saying why, then **Play**, **Picture is early** and **Picture is late** in a row of three equal buttons. Each press moves the camera one frame and plays the same moment again at once. "Moved 2 frames later." and "Reset my moves" show only after a move. `⌘Z` / `⇧⌘Z` take back or repeat one move at a time (`lib/useNudgeHistory.ts`), a held key being one; it goes to the camera it was made on, and a new sync of that camera ends its steps. Then **Looks right** (the white button when the camera needs a look), "Another spot" and "Try again automatically".
- **More tools** (a `Disclosure`, closed until asked for): the waveform with its draggable line, the spots, Beats / Waveform, the span, Loop, Line up by hand, where the camera starts, and `SyncDetails`: a warning with "Why?" and one caption of at most two facts, every number in its title and an sr-only list. With the tools open, Play puts the music in the left ear and the camera in the right.
- **Parts**: a camera with several recordings gets a Segmented row, Part 1 / Part 2, in the panel's header; the file names are the titles.
- **Line up by hand** (`ManualOffset`): "Find one moment you can see and hear: a clap, a drop.", then "1 · Camera" and "2 · Music" side by side (← → step a frame on the time bars; no step buttons), "These line up" with "Starts 1:05 before the music" beside it. "Type the start time instead" is a Disclosure under it. A camera with no sound, or one BoothSync could not match, opens straight in it. Esc goes back, as Back does.
- **ProxyFrame**: the preview, paused at one time or playing along with the music; a slate when outside the recording (before a preview exists the recording's own files play; "No preview yet." for a kind of file the app can't play); dims while seeking; "Try again" reloads a failed preview. An original that won't play says "Couldn't play the original file." with Try again, here and in the picture (`VideoGrid`), unless its preview is on the way.
- **Spacing**: 16px (`--sp-4`) between the parts. Rules live in `styles/sync.css`.
- **Keys**: listed in `SYNC_SHORTCUTS`. A key whose control is hidden does nothing and says why (see Patterns).

### KeyHint
- **Purpose**: an inline key cap (`D`, `⇧J`). A `kbd` in the data role on `--surface-3`, `--r-sm`.

### Logo
- See Brand. `variant` "lockup" (default) or "mark"; `height` 22 by default.

### Scrolling and the trackpad
- **No swipe-back.** The page never scrolls sideways: `html, body` have `overscroll-behavior-x: none`, and `useNoSwipeBack` (in `AppFrame`) drops a mostly-sideways wheel that nothing inside can scroll, so a two-finger swipe never becomes the browser's Back.
- **The whole timeline takes sideways swipes** (heads, ruler and tracks): sideways pans, pinch or ⌘/⌥ + wheel zooms (over the heads, around the tracks' nearest edge), ⇧ + wheel pans. A mostly-vertical swipe with a little drift scrolls the rows without the drift.
- Scrolling panels (`.tl-side`, `.edit-panel`, dialog bodies, the jobs popover) have `overscroll-behavior: contain`, so reaching their end never scrolls the page under them.
- Every icon-only control has a hover title as well as its aria-label: what it does and its key ("Play (Space)", "Zoom in (=)", a ⋯ menu's name).

### Layers and the keyboard (`ui/src/ui/layers.ts`)
Every menu, popover, dialog and tour registers as a layer while open.
- **One Esc closes one layer**: the top one. The Esc stops there, so nothing behind it also reacts (a busy dialog takes the Esc and stays open).
- **A panel that shows only while something is picked has a Close button**, last in its header (`Panel` `onClose`): a song, a section, a drop, a cut. It lets the pick go, as Esc does. On Drops the panel takes the place of the step's own, so it has "Back to Drops" instead. A long name in a panel's header wraps beside the header's buttons; it never pushes them onto a line of their own.
- **`topLayerOpen()` is the single gate.** Screen shortcuts (⌫, ⌘Z and the rest) return early while it is true. There is no `modalOpen()`; do not add a second gate.
- **Space plays and pauses, whatever has the focus** (`lib/playKey.ts`): after a click on a button, a tab or a slider, and with a menu, a tour card or a dialog open. Only a text field keeps it, to type a space. Enter presses the focused control. What plays registers with `usePlayKey`, and the last one has the key: a preview sound over the set, a saved video over the timeline, a clip card on Clips. No other place listens for Space.
- **A drag is a layer while it lasts** (`components/useWindowDrag.ts`, the one way to drag). Esc puts back what was dragged, and the playhead with it; so does a window that loses focus. No other key acts and no menu opens until it is let go. Held at the view's edge, a drag along the timeline pans at the same speed on every display.
- **⇧J** toggles the jobs popover.
- **⌥1–8** switch steps. The app bar lets ⇧J and ⌥1–8 through beside its own jobs popover only (the route change closes it), never behind a menu, dialog or tour.
- **The one deliberate variant**: the app bar checks `layerCount()` (zero, or one when that one is its own jobs popover) instead of `topLayerOpen()`, so ⇧J can close the popover it opened. Nothing else uses `layerCount()`.

## 9. Patterns

### Workspace (the edit screens)
- **The screen is the window.** `.tl-screen` is exactly as tall as the window under the app bar (and a notice bar, while one shows); the page never scrolls. `.tl-work` is one grid: strip, picture, picture divider, transport, timeline, and the side panel at full height on the left or right. The timeline and the panel scroll inside themselves.
- **One panel, two places.** Pick the panel up by its title (6 px of movement in any direction) and two outlined zones appear, Left and Right, with the nearer one lit; drop to dock, Esc to cancel. There is no bottom dock and no floating panel: both make the picture, the timeline and the panel all smaller.
- **Dividers follow the pointer.** A drag writes sizes straight to the grid (no React render per move) and saves once on release; `measure` reads the real size and limit at the start, so there is no dead zone. Double-click resets. Until the picture divider is dragged, the timeline has room for every row at its default height, up to half the height, and the picture takes the rest; sizing or folding a row never changes that, so the edge being dragged stays under the pointer. One arrangement serves all six steps (`boothsync:layout:all`), so the picture and the timeline never move when you change step.
- **The picture** is centered with `--r-lg` corners; the camera's name on it is a dark translucent tag (`--r-ctl`, `--tile-cap-bg`).
- **Projects open where the music starts**, not at 0:00.
- **Tour cards sit beside their target** (`placeCard` in `ui/Tour.tsx`): next to a panel, above a full-width row, never on the rows under it. At a timeline row it starts past the names, so it covers none of them.
### Calm screens (every screen follows these)
- **No drop-downs or pick-one menus for a choice.** A short choice is a Segmented row; a choice with a name or a picture is Tiles; an on/off view option is a Switch in the View menu. A ⋯ menu holds rare actions only.
- **No − / + steppers, and no sliders for a choice.** Sliders are for continuous amounts in five places: the moment shown in All settings, the timeline's zoom (in time, and the rows' height), how much Motion there is (each with its number to type), how strong the camera match and the look are, and grading (Color: Light, the wheels' brightness, an area's light and softness, and one color's shade, saturation, brightness and range). Everything else is presets as a Segmented row; fine control by dragging the thing itself (a handle on the timeline, a cut's edge, the Camera mix bar, the camera's line on the Sync waveform). A saved value that isn't a preset shows as its own extra option.
- **One fact per line.** Show the fact the user acts on ("8 beats · on the drop", "In time", "Drop at 0:14"); the rest goes in a tooltip (`title`) and sr-only text, not a paragraph. The page header shows its title only; empty states are a picture, a few words and one button; an error is one line with Try again and the reason under Details; a tour step is one line.
- **Labels fit.** No ellipsis on a button, segment or tile label; names wrap to a second line (drop cards, tiles, `NameField`, which is a two-line textarea) instead of being cut. Check at real widths: the ~300 px side panel and a 1024 px window.
- **Shortened, not lost.** When a visible label or line is cut down, the full wording stays as `aria-label`, sr-only text or `title`, so screen readers and tests keep the meaning.

### The next step, one panel, the ladder
- **Next pill**: every step but the last has exactly one way forward, in one place: the right of the app bar. If an action is blocked, it says why, and the screen links to the fix. Steps guide; they never block.
- **The Mac menu and what is open on the page**: a popover, menu or tour card closes and the choice is done; a dialog has to be answered first, so the page's items are gray until then.
- **Previous and next drop** (`[` `]`, ⌥ for possible drops, the menu and the buttons) go from the playhead, not from the selected drop. While playing, a drop passed under a second ago is skipped going back. Past the last one: "No drop after the playhead."
- **One side panel**: a screen's details and settings live in one side panel, not in floating windows. On the Timeline it is the step's panel: Drops, Cuts, Motion, Color, or This clip with a clip open. Export has no timeline and shows its columns side by side instead. One exception: **All settings** (a saved video's) fills the window, because its picture has to be judged beside its settings.
- **The editing ladder** (Cuts and Motion): Whole set › This song › All sections of a kind › This section › From here to here › This cut. The most specific setting wins. Every setting says where its value comes from, short: "Same as the whole set", or "Own setting" with Reset (the full source line, "Cut every 8 beats · from whole set", is sr-only and the title; `Source` in `components/cuts/controls.tsx`). A level with its own setting gets the accent custom-setting dot or tile edge.
- **Precedence and sources**: a setting can live at the whole set, a song, a kind of section, one section, a range or one cut. Most specific wins: cut › section › kind › song › whole set. Every value shows where it comes from, and Reset on a level falls back to the next one.
- **No silent overwrites**: changing a broader level while a narrower one has its own setting asks a literal question inline ("2 sections have their own setting." with the buttons "Change them too" and "Keep theirs"). "Keep theirs" changes only the broader level; "Change them too" clears the narrower ones. Either is one undo step.
- **Hand edits lock**: changing a cut's length, camera, split or merge locks it. Re-cutting (everything, a range or a section) never changes a locked cut and says how many stay.
- **Every side panel reads the same way** (`Rows`, §8): where things stand, then one line per setting saying what it is set to, then the foot with one white button. A line opens in place, one at a time; the panel's main decision is first and open. A ⋯ menu holds the rare actions.

### Steps over one mounted timeline
- Drops, Cuts, Motion, Color, Clips and Export are routes under one layout route (`TimelineLayout`). Clips and Export hide the timeline and keep it mounted. The timeline stays mounted when you change step, so the playhead, zoom, selection and playing audio carry over. A step changes the lit rows, the side panel and the Next pill, nothing else.
- **The same rows on every step**: ruler 28, Songs 28, Sections 24, Music 56, Cuts 32, Motion 24, 28 per camera. A project with room sound has a **Room** row under Music, folded (20) until it is opened (40); it folds, drags and fits like the others. Those are the defaults; a step only lights its own (`lib/stepRows.ts`) and never resizes, moves or removes one. More rows than room scroll inside the timeline, never the page: the ruler stays pinned and the playhead spans them all.
- **Every row is his to size and fold** (`lib/laneSizes.ts`, kept per project, the same on every step). Drag a row's bottom edge in the names' column (a 6px strip, 24 × 24px over the row's icon, `LaneGrip`; a 2px `--accent` line on hover and while dragging), 20 to 240px; the edge tracks the pointer live and saves on release. Double-click puts that row back, ↑ ↓ work when it is focused. The chevron folds a row to a 20px line with its name and opens it as tall as it was; a folded camera still shows where the video uses it as a thin bar. Two cameras or more sit under a **Cameras** line whose chevron folds them all into one.
- **Camera rows are for choosing a camera**, so they show only on Cuts and in an open clip, once there are cuts (`Lane`, `lib/cameraRows.ts`). A row is `--surface-3` where the camera filmed, 70% of its color where the video uses it, `--hatch-offline` where it wasn't filming. Pointing at a cut the camera isn't in outlines that cut and offers **Use {camera}**; only that button switches (the cut locks, one undo step), a plain click moves the playhead. No offer on a cut under 24px, without footage, or while the cuts can't change. File names are in the tooltip.
- **On every other step the cameras speak only when something is wrong**: one Cameras row (`CameraProblems`) hatches the stretch and says it beside it ("POCKET 3 stopped filming, 26:10 to 29:40"), or only the camera's name where the line has no room, or nothing but the tooltip. A gap counts from half a second and only inside the music. A camera nobody has lined up gets **Line up**. Nothing wrong: no row.
- **The height those rows leave goes to Music** (`lent` in `Timeline`), so the picture and the timeline stay the same size on every step. It is never saved as Music's own height, and never so much that Cuts and Motion leave the timeline: with many cameras Music gets what is left of it.
- **An empty row says so in one line**: "No songs found", "No sections found", "No cuts yet". What went wrong ("Couldn't load the song map. Try again") is read at full strength on every step.
- **No cameras**: Drops works from the music alone. Cuts, Motion and Color keep the timeline, and their panel (Export: its one panel) says one thing, "Add a camera first", with **Go to Import**.
- **Loading** (`TimelineSkeleton`): the picture, the transport, every row the step will show at its height, and the panel, laid out as this Mac last had them, so nothing moves when the project arrives. Clips is a wall of tiles.
- **The way back to the playhead**: playback follows the playhead until he pans away. While it plays out of view, a **Playhead** pill with an arrow sits at the edge it left through; a press brings the view back and follows again. Nothing about following is on the transport.
- **Folded picture**: a 28px rounded strip, "Video" and a chevron, nothing else.
- **Dimmed rows**: dim content, not the container: a dimmed row keeps its content, focus and clicks. Its content graphics drop to `--row-dim-opacity` (0.6, never lower); its head's text turns `--text-muted` at full opacity (never opacity on text, so it still passes AA); its menu, badges and camera chips stay.
- **Lines**: the playhead is the only full-height white line. Where it stands on a word (a song, a section, a cut, a camera, a chip, a clip's "Drop at 0:14") it breaks round it, so the word always reads, on every row alike (`PlayheadLine`, `lib/playheadGaps.ts`). A drop is a small `--rec` flag in the Sections row and a 1px line (`--drop-line-ink`, white at 25%) through Music and Cuts only. Section edges are 1px `--border`; songs are blocks with a gap between them. While Snap is on, the lines a drag lands on run from under the songs and sections down (`SnapGrid`): beats `--snap-beat` with their bars `--snap-bar`, only the bars further out, none once a bar is under 8px. With Snap off the beats show in the Music row alone.

### Drops first
- The Drops step is a walk, not a form, and never a gate: the cuts already follow the drops BoothSync is sure of. The count is in two places only: the step's badge and the panel's meter.
- **One card per drop** (`components/DropsPanel.tsx`, `.drops-cards`): found drops and possible drops in one list in time order, each with its frame (`GET /api/projects/{id}/frame?t=`), the song's name, then one line: the time and how it lands ("2:35 Lands big"). The open card, on `--surface-3`, asks "Is this a drop?": **Yes** (Y) / **No** (N), and "Move a bar" **Earlier** / **Later** (⌥← ⌥→, or drag its flag on the timeline); ⌥[ ⌥] step between cards (the possible drops once every drop is checked). Yes is accent while a card needs an answer; a checked card has a green check. The meter at the top of the panel reads "3 of 8 checked" over a 4px rounded bar (`.drops-meter`: `--surface-3` track, `--text` fill); once all are checked it goes and the panel says "All 8 checked".
- **Play through** plays each card from 2 bars before to 4 after, back to back, opening each as it plays so Y / N act on the one you hear; a countdown tag (`.drop-countdown`) over the video counts into each drop. Pausing ends it.
- **Mark drop at {time}** (D), the panel's foot, adds a drop at the playhead, confirmed: one PATCH and one undo step. A ⋯ menu holds the rare ones: "Add the {n} likely drops", "Mark the {n} unlikely ones as not drops" (each one undo step) and "Song map summary".
- **Two rows once every drop is checked** and there is more to look at (§8 Rows): **All drops** ("8", the cards) and **Anything missed?** ("2 possible", "3 unlikely", "All answered"), which opens by itself; **Skip the rest** closes it. While drops still need an answer, or with nothing more to look at, the cards stand alone.
- **Anything missed?**: the possible drops, most likely first, then the bass jumps; the ones BoothSync thinks **Unlikely** wait behind a quiet "Show {n} unlikely" (last in the list, kept per project with the walk), so Y / N walk the rest.
- **After an app update** that re-analyzes the same music, the notice says so ("BoothSync got better at finding drops. Your drops and edits stay.", "Re-analyzing… 40%"), never "the new music".
- **"Not a drop" is a song map edit, so Undo takes it back.** Nothing is deleted; the guess stays in the data, marked.
- **Engine away**: changes are disabled with "Reconnecting…"; hearing still works.
- **Done** = every found drop has a yes (a no removes it). The possible drops are optional. Then the step bar shows Drops as done. Steps guide; they never block.
- The engine decides what is possible: `dismiss_possible` on the effective song map, and `missed` moments. The UI never works them out.

### One accent across the panel and the app bar
- A step has one accent button on screen in total. `panelAmber` and `sidePrimary` in `TimelineScreen` decide: when the side panel shows its own primary (Make it a drop, Re-run analysis, Make cuts / Update cuts), Next goes gray. When Next is white, the panel's buttons are secondary (see Next pill for each screen).
- A tour card's Next is the one accepted exception (see Tour).

### A whole event (Sets)
- **One night, split into normal projects.** An event is a project with Import, Sync and Sets. It is never analyzed, cut or exported itself: each set marked on it becomes a project that works like any other. An event opened on any Timeline step goes to Sets.
- **A set is a block on the timeline and a card in the panel**, and both show the same one picked. `S` or **New set here** starts one at the playhead; it ends where the next one starts, or with the music. Each edge drags by itself: pulling one over a neighbor leaves the neighbor alone, and the minutes both have are shaded on the music (`shared`). Sharing more than 20 minutes is no handover but an end nobody set: the card says "Shares 2 h 10 min with the next set" and offers **End it where the next starts** (`longShare`). Neighbors' blocks take two rows, so both edges of a handover can be held.
- **Numbers by the clock.** A set nobody named is "Set 1", "Set 2" in the order of the night, and is numbered again when one is added before it (`numbered`). A name that was typed stays.
- **Cameras say what they filmed.** Every camera has a switch. One that filmed a tenth of the set or more starts on. "Filmed 53 min of 1 h 8 min" shows only when some is missing; "Wasn't recording" has no working switch, and neither has a camera with no place in the music yet ("Syncing…", "Not synced yet"). When no camera was recording, the button says that. With no camera placed at all, it says so and **Go to Sync** is under it.
- **The one white button** is "Make 4 projects", or what is missing instead: "Opener: turn on a camera". A made set is locked and offers **Open**; a failed one says why under its card; one taken off the Projects list offers **Put back** and **Make again**. **This is one set** is there until the first project is made.
- **One set's settings on the others** (`components/UseOnSets.tsx`, `lib/useCarry.tsx`; what goes along is listed in `engine/src/boothsync/carry.py`). Offered in a card over the Export step's bar once a set's full video is saved ("3 more sets from this event"), and always in the project's menu: **Use settings on other sets…**. The dialog is a tile per set and six switches: Color, Cuts, Motion, Sound, Export, Cameras. Everything starts on, except a set that was already saved. A set whose drive is away can't be picked and says so. Cuts that are there stay, said on the tile and after ("Marisol kept its cuts", **Re-cut**). One **Undo** in the message takes it off every set; later each set's own menu has **Undo settings from Opener**, which asks first when some of them were changed since.
- **It asks twice at most**: when recordings still need a look ("Make them anyway", "Go to Sync"), and when the drive can't share files between folders, with the size ("Use 5.0 GB").
- **A set's clock starts with the set** (`lib/setClock.ts`, `set_clock.py`). Its project holds up to five of its neighbors' minutes on each side, so an edge can still move. Everything shown, typed or told to an AI counts from the set's start, with "−" before it. Songs, drops and To check leave the neighbors' out. The project opens at 0:00, and its ruler covers its own piece, never the cameras' whole night. Times in code stay seconds of the music file: go through `shown` and `typed`.

### A check, not a tool (Sync)
- **The app does the work, and says so first.** The header is the verdict ("All 3 cameras are in time with the music"). Moving a camera by hand is never offered as a step: it is behind "Looks off?" or shows because BoothSync itself is not sure.
- **All cameras first** (`components/SyncAll.tsx`). With two or more cameras placed, the list starts with an "All cameras" row, and it is the one open when nothing needs a look: every camera's picture in a grid (two across, three from five), the room sound as its shape, one **Play to check** and "The hands should match the music." The music plays 8 seconds on a loop with every picture running along; a room sound that was recording plays with it, so an echo is heard. **Play from** Start / Middle / End (a segmented row) moves the spot inside the stretch the cameras share: a camera that slips shows at the end. A camera's name on its picture opens that camera alone; one that needs a look is outlined in `--st-review` and named "… needs a look". The row itself says "Play them together" or "2 need a look".
- **How sure, once.** A camera matched by sound that nobody has decided on shows "In time" and, in mono, "96% sure" (the least sure of its recordings). No other number is in the list; the rest stay in More tools.
- **Import skips a check with nothing to check.** When every recording is matched by sound or lined up by hand, none failed and none is offline, Import's pill reads Next: Drops. Sync stays in the steps.
- **One accent that moves.** In the panel the one accent button is whatever comes next: Looks right, then Next: check {camera}, or Try again for a failed sync, or These line up while lining up by hand. In the header it is Sync all (nothing synced yet); in the app bar, Next: Drops (nothing left). They never compete: a decision is accent in the panel while Next stays gray.
- **Say it the way it looks.** The two moves are named for what the person sees ("Picture is early"), never for the direction the file moves. Nothing is decided until Looks right; on a camera already in time it saves nothing and only closes the fix.
- **Next is honest.** Blocked (disabled, with the reason under it) while a sync is running or a reachable recording was never synced. Otherwise a soft gate: with recordings still needing you, or never synced and out of reach (offline, no media), Next opens a dialog that lists them. It never blocks on a decision. The gate's way back reads "Check it" for one, "Check them" for more.
- **Undo is real.** After Looks right, "Undo" shows only while the engine still holds the state from before the accept (`pre_accept`), and puts the camera back to "Not sure about this one". Any later change (a nudge, a re-sync, a hand-set start) clears it, so Undo is never shown for something it cannot undo. If it was cleared first, Undo says so and the button goes.
- **Next: check.** After Looks right, and on any camera in time while others need you, the accent button goes to the next one that needs a look, wrapping round (`nextToReview`). With none left it goes, and the app bar's Next: Drops is the only way on.
- **A silent camera.** A camera with no sound opens straight in Line up by hand ("No sound on this camera"): mark the same moment on the camera and in the music, then "These line up".
- **Keys off while their control is hidden.** While Line up by hand is open, ⇧↵ (Looks right) and the nudge keys (⌥← ⌥→ ⌥⇧← ⌥⇧→ ⌥0) do nothing, and say why aloud: "Go back first, then press Looks right." (only on a camera with sound that does not have to be lined up; otherwise "Press These line up when both are on the same moment.") / "Nudges are off while lining up by hand." A key never acts on a control you cannot see. Z and B only work with More tools open. ⇧↵ also only works inside the panel, so a stray press in the list accepts nothing. Everywhere else ⇧↵ does exactly what the Looks right button does, also on a camera that is already in time.

### 360 cameras
- **On Import a 360 camera is one card**, with a `360` badge: the strip of everything it saw, then its angles as tiles, then **Add angle** as the last tile (gone at eight). No picture at the left, no role on the card: a role is an angle's.
- **Insta360's own files (.insv)** are such a card too. Their pictures come with the preview, not before it, and the **360 camera** switch isn't there: they are never ordinary footage.
- **The strip** (`components/Sphere.tsx` `SphereStrip`) is the middle 1/1.8 of the height, 3.6 times as wide as high. Each angle's frame is drawn on it in the camera's color, 1.5px; the one being aimed 3px with a faint fill. A frame over the seam is drawn at both ends.
- **Angles** (`/import/angles/:camId`, `screens/AnglesScreen.tsx`) is a page of Import: the picture, the transport and the strip at the left, one panel at the right. **Done** is the white button, so the Next pill there is not. The picture is dragged like a photo, scrolled for Width, moved with the arrow keys (Shift: 10°); the strip is pressed or dragged. A drag saves when it is let go, keys and the wheel when they rest: one step of Undo each.
- Everywhere else an angle is a camera like any other: number, color, name, lane. What belongs to the camera itself (sync, sound, how it was held, how it was filmed) shows once, under the camera's own name (`lib/roomSound.ts` `soundRows`, `lib/sphere.ts` `realCameras`, `cameraName`).

- **Aim** (`components/cuts/AimSection.tsx`) is a row of one cut's level, only on a 360 angle: Same as angle / Own aim, then Camera (Hold still, Follow the DJ, Move), Start view / End view for a move, Width, and the strip. Its value is one phrase ("Same as angle", "Follows the DJ", "Moves"); its reset is the icon in the row's head. In a clip the same row, without Move, aims every cut of the angle on the picture, and says whose ("Every cut of INSTA360 1").
- **Dragging the program picture aims the cut** (`components/AimOver.tsx`, `useAimHand.ts`) and gives it its own aim. The picture says so on one line while the row is open ("Drag to aim this cut"). A drag saves when it is let go, keys and the wheel when they rest or when anything else is pressed: one step of Undo each.
- **Looking for the DJ** says one line under the choice ("Finding the DJ…", "Nobody found there, so it holds still."), and only a failure has a button. "Wrong person? Pick the DJ" shows once somebody is followed.

### Cuts panel
- **Looks first** (`components/cuts/Looks.tsx`, whole set, two cameras or more): tiles, the app's four (Smooth, Club, Hype, DJ focus), then the user's own. Each is a name, a strip `--look-strip-h` tall and one short line ("Your own" on the user's). The strip is drawn from the look's real settings (`lookPattern` in `lib/looks.ts`): 64 beats, a verse, a build and a drop, in the camera colors. A look is Energy, the shot plan and the Style switches, nothing else: the camera mix and the settings of section types, songs and sections belong to a set and are left alone. Picking one is one undo step, and the lit tile is whichever look the settings match.
- **Your own Look**: when no look matches, "Custom" shows beside the title and **Save as my Look** under the tiles; it asks for the name in place (`NameForm`, 40 characters, a name in use says "Replaces your Late night."). Saved in the app, so every project has it. Its tile's ⋯ menu holds Rename (the same form) and Delete, asked in place: "Delete Late night? Your cuts stay as they are." Delete / Keep.
- **Trying a Look** (`components/cuts/LookPreview.tsx`): 250 ms under the pointer, or the play button on its strip, and the picture plays about 8 seconds around the nearest drop (the playhead, in a set without drops) as that look would cut them, labeled "Previewing Hype" top left. Its tile wears the trying ring (see Tile). Under the pointer it is silent and starts over; from the play button it has the music and plays once. Leaving the tile, Esc, choosing the tile, playing the set or any change to the cuts gives the real picture back at once. It lies over the program with players of its own: the playhead, the edit and undo are never touched. The pointer starts nothing with Reduce Motion on, or while the set plays. No play button on the lit tile, or where the picture can't show it (folded, the Cameras view, the list of Looks not read).
- **Rows** (§8), in order, on the whole set: **Look** (first, open; its name or "Custom"), **Energy**, **Shot plan**, **Camera mix** ("Equal", "40 / 35 / 25%", or "Own mix" past four cameras), **Cut about every** ("By section" or "2 changed"), **Style** ("3 on"), then Re-cut all. Below the whole set: **Cut about every** ("8 beats", "Auto · 4 beats"; a build has **Speed up into the drop**, "16 to 2 beats") and **Camera mix** ("Set mix", "Own mix"). One cut: **Camera** and **Length**. A row stays open while a question inside it waits for an answer. A new control is a row, or goes inside one.
- **The first cut makes itself.** Arriving on Cuts or later with no edit generates one (once per project per visit; never over an unreadable saved edit, never after a failure). The header reads "Making your cut…". Unchecked drops never block it. The step bar's count and the To check list say them; the Cuts and Motion panels don't repeat it.
- **Whole-set zoom draws a skyline** (`DenseCuts.tsx`, cuts under 3 px on average): one column every 5 px, as tall as the cutting is fast there, split by each camera's share. Closer in, cuts draw one by one.
- **Words**: "Re-cut all", "Re-cut selection", "Re-cut this section" make those cuts again (locked cuts stay); on one cut it is "Try another". Never "re-roll".
- **Shot plan** (whole set or clip, under Energy): Standard, Crowd, DJ, Even, a segmented control (Standard is saved as `club`; only the Look is called Club); each plan's help is its option's tooltip. A plan weights each camera's share by its role in each type of section (the DJ in builds, the decks while tracks blend, and on a drop the crowd after its opening shot; Hero camera on drops opens each on the DJ, except under Crowd); a mix set on a section type or a section replaces it there, and a camera at 0 % stays at 0 %. New projects start on the Look picked in Settings (Club, with the Standard plan, until another is); a project made before plans reads Even, so its cuts don't move until you pick one.
- One panel for the whole ladder: the selection picks the level, shown as the Ladder. A crumb, or a section type's row, moves the level until the selection changes. The panel's body is that level's own controls: Energy and camera mix, the kinds, a song or section, a range, a cut.
- **Section types** are lines inside "Cut about every" (Cuts) ("Drop 4 beats"); in Motion, chips that open each type ("All drops"). **Camera mix** is the Camera mix bar; "Reset camera mix" is in the panel's ⋯ menu. The footer is one line: "A cut about every 8 beats" (the liveliness score, "59 of 100", is its tooltip and sr-only text, never a bare number on screen). Beats are whole; a cut of one shot, or one with no beat found, says nothing about its pace.
- **Before an edit**: Energy and the Camera mix bar, then Make cuts with "From 2 cameras, on the beat". **Out of date**: one accent note "The song map or sync changed · Update cuts"; the controls under it dim but still work. **Footage check**: one row, "Checking footage", a bar, "2 of 4".
- A cut's level: its range to the tenth ("6:50.0 – 8:20.0") with a lock icon button (the ladder already says "Cut N"), one fact line ("24 beats · on the drop"; the full "Why here", seconds and liveliness as its title and sr-only text), Length as presets (1 / 2 / 4 / 8 / 16 beats, or drag its edges on the Cuts row; edges snap to the beat, and a drag made while the last one is still saving waits its turn), camera tiles with pictures, then Split here (at the playhead) / Merge with next / Re-cut / Shuffle… and a "Motion" row. "Choosing a camera locks the cut" is the tiles' tooltip.
- Keys: `,` `.` previous or next cut, `⌥← ⌥→` move the selected cut's end one beat (each edge handle also takes focus: ← → move that edge, the start edge too), `⇧L` lock, `⇧R` re-cut, `1`–`9` camera. All are in the `?` sheet. The Mac menu's Timeline › Camera lists every camera by name; from the tenth on there is no key, only the menu, the tiles and the row's Use.
- **"Cut about every"**: shots run ½× to 2× the rate (phrase lines and drops cut too), so the visible heading says "about"; the setting keeps its name "Cut every" for screen readers, and the heading's title says the range.
- **Style** (whole set or clip, after the section types; `components/cuts/Style.tsx`): four switches: Hero camera on drops, Strobe into drops, Pace follows the music, Camera rules. One short help line only where the name doesn't say it. Each is one settings change and one undo step.
- **Shuffle…** (beside Re-cut on a song, section, range or cut; `components/cuts/Shuffle.tsx`): a dialog with up to three choices side by side, each a small filmstrip (a thin camera-color bar of its cuts, four frames from the recordings' stills), one fact line ("3 cuts · 2 cameras", each fact unbroken) and "Use this" (named "Use choice N"). Nothing is saved until Use this; that is one undo step. Cancel or Esc keeps nothing. A locked stretch's Shuffle is off for the reason shown beside its Re-cut.
- **The same camera never jumps**: two shots back to back on one camera are one shot. A "continue" piece (the same camera carrying on into its next file) shows as part of the cut before it: no edge, no chip or label, no handle, not counted; its name is "Cut N continued, …, same camera, next file".

### Motion panel
- **Rows** (§8), from quick to exact (`components/motion/NumberLevels.tsx`): **Preset** (first, open; its name, "Custom" or "Mixed"), a row per group of numbers, then **Own Motion**, what doesn't follow the whole set. Every level of the ladder shows the preset and the numbers for just that.
- **Presets** (`components/motion/Presets.tsx`): picture tiles, the app's eight (Still, Subtle, Cinematic, Club, Bounce, Hype, Handheld, Strobe) and the user's own. Each picture is drawn from the preset's own numbers (`lib/motionTile.ts`): a small booth with the zoom over 16 beats, the drop in the middle. It plays under the pointer or with keyboard focus, never with Reduce Motion on. A pick applies at once, one undo step; it asks first only when songs, sections or cuts have their own (the ladder's inline question). When the numbers are no preset's, no tile is lit, the title says "Custom" ("Mixed" for a range that differs) and **Save as my preset** offers a name, in place. The user's own have a ⋯ menu on the tile, Rename and Delete, answered under the tiles, as a saved Look has.
- **The numbers** are built from the engine's list (`GET /api/motion`), a row a group, which says what is on ("Punch, flash", "Pulse 2%", "4 – 10%", "Off"): **Zoom** (one amount per section type, Direction, Feel, both with drawn pictures), **One section type**, **On the drop** (Punch and its length, Way in as Cut / Flash / Whip, Lights as Off / Flash / Strobe), **On the beat** (Pulse, how often, which sections as chips), **Camera feel** (Handheld, Slow pan, Aim), **Color split** ("Saved MP4 only"), **Each camera** ("100%"), **Keep sharp** ("On"). A number that does nothing yet is off, with what to do once under its group ("Turn up Punch first."). A place with no drop has no drop groups.
- **Below the whole set** each number follows the level above until it is changed here (then it has its own Reset). Changing a number never asks; only a preset does.
- **Keep the picture sharp** (on by default) never enlarges a camera more than 4% past its own pixels. Each camera says how far it can go ("Stays sharp up to 38% zoom"). A camera just the video's size zooms 4% at most and a smaller one stays still: one line over the presets, with **Turn off Keep sharp**, when the Motion asks for more.
- **Own Motion** (whole set): how many songs, section types, sections and cuts have their own, a row to each (five, then "Show 12 more"), and **Clear all**, one undo step.
- **Only in the MP4**: Motion the editors can't be handed (color split) says "Color split shows only in the saved MP4." here and on Export.
- **Settings, New projects, Motion** shows the same presets as tiles (`.motion-presets`: picture and name, the detail as the tooltip; no delete there). New projects start on the lit one. A strength saved before the presets (Off / Low / Medium / High) reads as the nearest preset (`motion_presets.nearest_builtin`); numbers of the user's own light no tile and say "Now: Custom".
- Motion uses the ladder pattern of the Cuts panel: the same Ladder, the same levels (Whole set, Song, Section type, Section, range, Cut), the same "no silent overwrites" question and one undo step for "Change them too". A short source line says where a level's Motion comes from ("Same as all drops", or "Own setting" with Reset).
- **Show in preview** (⇧E) is a switch at the end of every level. "Use these settings for new projects" is in the ⋯ menu.
- **How a value is passed down, in plain words.** A preset means the same wherever it is set: "bigger on drops, gentler in quiet sections". Subtle (the older Medium) zooms a drop 6%, a build 5%, a verse or groove 4%, an intro 3%, whether it comes from the whole set, a song, a section type, a section or a cut. A section type with no value of its own shows the whole set's preset.
- **Speed**: a zoom runs from the cut's first frame to its last, the same in the app and in Premiere: at an even speed (two Scale keys per cut) unless Feel says otherwise. A drop that lands inside a cut (not on its first frame) splits that cut's zoom at the drop: its own zoom up to the drop, then the drop's pull-back (four keys). A drop within about a frame of a cut's start counts as on it.
- A locked cut, or one with its own Motion, keeps its zoom direction: a re-cut around it never flips it.
- A cut's own Motion locks the cut (so a re-cut keeps it; said by the lock mark's tooltip), and "Use the section's Motion" clears it.
- **To check** (`lib/checks.ts` finds them, `lib/useChecks.ts` holds them, `components/Checks.tsx` draws them): everything the app is unsure about, in one list for the whole project. Three places say the same:
  - **The count** in the app bar, left of Next: a flag and "7 to check", only the number under 1240px, `--st-review` on a wash of it. It opens and closes the list; from Clips, an open clip or Export it goes to Cuts first. Gone when nothing is left; then View has "Show 8 checked".
  - **The To check row**, first under the ruler, 26px, on every step with a timeline: a flag where each thing is, a bar over a stretch. Flags nearer than 20px are one with a number, and each press goes to the next one in it. No row when nothing is left.
  - **The list** takes the side panel's place: one line each with its time, in time order. A press picks the line, moves the playhead there and shows its buttons under it: what settles it, then a quiet **It's fine**. An answer goes on to the next line. **Checked** at the bottom keeps what was answered, each with **Put it back**. Picking a song, a drop or a cut on the timeline closes the list.
  - The kinds: a drop that may not be one (low or medium confidence, or two bars or less from another; the answers are the Drops step's own: It is a drop / Remove it, so no "It's fine"); a song with no name under 30 seconds (Join it to song 1 / Name it); a camera that loses detail in strong colored light (Use BoothSync's conversion when it is on a color file of its own, else Open Color); a cut over 5 seconds held because the beat is unclear (Open this cut); a file that isn't synced (Line it up); a camera zoomed past what its picture holds, with Keep sharp off (Zoom out).
  - "It's fine" is saved with the project (`Project.checked`, by key) and is one undo step.
- **The Light row** (Color step, under Motion; there only when the room's light changes for good and Auto grade graded each stretch by itself): "Light 1", "Light 2" in two grays, with a bar where the light changes. The bar drags (a guide line and the picture follow it) and moves a second with ← → (⇧ ten); a stretch is never under five seconds. The merge button by a stretch's name, or Delete on the bar, joins it with the one before. Each is one undo step. Putting a camera's Light back to nothing, or turning it off, takes away what each light adds to that camera too. The row takes its 24 px from the Music row, so the picture never moves, and it can't be folded.
- **The Motion row** (Motion step: tall; elsewhere: short and dim): one wedge per cut, rising for a zoom in and falling for a zoom out, its height the zoom size (full height is the biggest a preset reaches, High on a drop: 9%); a cut split at a drop draws both stretches. Hover or focus says what the cut zooms and where that comes from ("Zoom in 6% · from All drops", "Motion off · from Song 2", "Zoom in 2% · this cut's own"). A click selects the cut, which is the panel's cut level, and seeks there. A cut with its own Motion carries the accent custom dot, as on the Cuts row. A cut whose Motion has a style carries one small muted glyph at its top left (◎ aimed at the DJ, ↔ slow pan, ⤢ snap zoom, ≈ beat pulse, » whip, ✦ flash; a 2 px dot at far zoom); the words are in its name and tooltip.
- **In the preview** (`lib/effects.ts`, `ProgramFx`): an event with `keys` follows straight lines through them, scale and the window's center alike (written as `translate() scale()`); a flash is a white fade from its peak to nothing (a `contrast()` / `brightness()` filter on the picture, no extra element). All outside React, per tick.
- Keys on the Motion step: `,` `.` previous or next cut, `⇧,` `⇧.` extend, `A` play from 2 bars before, `⇧L` lock, `P` Program or Cameras, `⇧E` effects in preview. All are in the `?` sheet's Motion group.

### Export: what to save, how, and the save
The last step, a page of its own (`components/ExportScreen.tsx`, `styles/export.css`), with no timeline. Everything the project saves starts here and is watched here.
- **Three columns over one bar.** **What to save** (`ExportPicks.tsx`, `lib/exportPicks.ts`): the full video and every clip that can go, each a tile to tick, with All / Not saved yet / None over the clips. **Full video** and **Clips** are the settings, and each shows only while something of its own is ticked. Nothing ticked: "Nothing picked", "Tick the full video or a clip.". Until something is ticked by hand it is what isn't saved yet, or the full video when all of it is.
- **One set of settings for every clip** (`ExportClips.tsx`): Video, Length, Watermark, Crowd sound, Loudness, Fade out, File names. "Same for all 16" is in the head. What differs by clip (cuts, framing, poster) is on Clips.
- **The bar**: what it comes to ("16 GB · about 1 h 15 min", with the free space under it, red when it won't fit), the folder with Change…, **For an editor** (Export to Premiere, Resolve / Final Cut) and the white Save, which says what it saves.
- **Saving** (`ExportSaving.tsx`) takes the page's place: every tile with its own state (Waiting, 31%, Saved, or why not with Try again), the one being saved shown large, and one bar for the lot with Cancel all. Clips go first, the full video last. They are one batch in the export queue (`POST /export/render/batch`, `Item.batch`), so leaving the page or the project stops nothing and coming back finds it. All done: how many, how big, Show in Finder, Save something else. After a restart it waits for **Continue**.
- **Start and end** (`ExportEnds.tsx`): the set's picture with the whole set under it to move through, then the start and the end as two zoomed waves, each with its handle. **Watch the start** / **Watch the end** play the engine's mix; Space or a second press stops it.

The parts, in detail:
- **Music** (top of Start and end): "Music 0:12 – 33:34" (its title says who set it), then **Start at playhead** / **End at playhead** as quiet buttons. Music starts at the start of the file · Music ends at the end of the file · Back to what BoothSync found are in the panel's ⋯ "Export actions" menu. It is a song map edit (`set_music_start` / `set_music_end`, stored in `music_bounds`, with an Undo step); the start, end, fades and chapters count from it. The songs stay the analysis' own, so no cut goes out of date.
- **Rows** (§8), in order: **Video** (first, open), **Start and end** ("1:55 – 44:24"), **Sound** ("Auto · no crowd"; inside, Room sound and Crowd under the music), **Fades** ("Standard" or "Changed"; Intro and Outro to hear, then the lengths), **Loudness**, **Color** (what is on, and Go to Color), **YouTube text** ("15 chapters"; the chapters, then the description), **Poster** ("None" or "At 12:40"), **File name** (inside, Sound only), **Editor's files** ("29.97 fps · posters"; the frame rate and what else is made). Watermark comes after Loudness. The panel's foot holds what was written for an editor and what needs a look, in a box that scrolls.
- Inside the rows (words and limits in `lib/exportPanel.ts`): **Before** and **After**: presets 0 / 5 / 10 / 15 / 30 s from the music (a value in use that isn't one shows too), with one line when a handle can't go further or moved ("No camera has picture before this.", "GOPRO 2's sound starts later: the start moved to 9 s before the music.", "The fades need at least 2 s."), also under a preset that is off; **Room sound** with "Hear" at its title's right (the room camera's own sound for the 10 s before the music) and the cameras as `CameraTiles` ("Only the master during the music." is the heading's tooltip); **Crowd**: Off / Low / Medium / High (18 / 12 / 6 dB under the music, Off by default; a saved custom level shows as its own option, "Custom") with "Hear" at its title's right (named "Hear the crowd at Drop N", the engine's 12 s mix), `components/CrowdLevel.tsx`, the clip panel's Crowd sound too; **Fades**: Intro / Outro and the lengths (picture, room, crossfade as presets, with Reset lengths once changed); **YouTube chapters** with Copy, the video's title with its own copy button, the first 3 then "+N more", each name a `NameField`. The handles are text-colored, never accent.
- The handles (`components/ExportHandles.tsx`, math in `lib/exportFades.ts`, mirroring the engine's `fades.py`): a Start and an End handle, each over its own wave, a `--text` line with a grab knob and a chip ("Start · 15 s before"), named "Start: 15 s before the music. Use arrow keys to move."; grayed (`--outside-export`) outside them; the picture fades and the crossfades as soft ramps; a "Music starts" / "Music ends" line, its words up in the ruler so they never cover a song name. Between a handle and the edit the Program monitor shows the picture the export holds there (`lib/exportPicture.ts`, mirroring the engine), and on this step the picture is faded as Premiere will fade it. A drag snaps to whole seconds from the music within the limits and saves once, when let go (one undo step); a focused handle takes ← → (a second) and ⇧ ← → (five). Play the intro / outro plays the engine's mix and moves the paused playhead with it while the picture fades from black with the same curve; a second click, Esc, Play, any seek, Hear it or leaving the step stops it (and it stops Hear it). Handle keys do nothing while a menu or dialog is open, and a key that moves a handle off screen brings the view along.
- After an export to Premiere: the hand-off (`components/ExportHandoff.tsx`), a check and "Exported" (`--st-ok`) with the file's name under it (mono, wraps, never cut), a toast "Exported: {file}", and the engine's warnings as warning Notices under it. With Premiere Pro on this Mac (`GET /api/system/premiere`): **Open in Premiere** (the engine runs `open -a` on the newest one) and **Show in Finder**, both plain, then the facts as label and value ("Sequence" 4K · 33:44, "Markers" 15 songs, 23 drops, from the export's answer; "YouTube" Chapters with a small Copy, the list's own copy). Without it: **Show in Finder**, plain, and one line, "On the editing Mac, use Import in Premiere's File menu and pick this file." The hand-off, the things to look at and the warnings scroll in their own box (`.export-foot-info`, at most 30% of the window's height); the buttons stay in view under it at every window size. A refused export says what to do ("Your cut is out of date. Update it on Cuts, then export."). What is being made now comes first in that box (`.export-foot-info`), and it scrolls past 30% of the window, or three lines of a short one, so the settings keep their room.
- **Room mic** (`components/ExportPanelSound.tsx`, words in `lib/exportExtras.ts`): picture tiles named "Room mic", an **Auto** tile first (null: the engine picks the best mic; its line "Picks GOPRO 2"; a room sound that heard at least half of the music comes before any camera, unless all it has is the music), then each room sound, then each camera with one short line from its score ("Clean, steady sound", "Wind or handling rumble", "No sound"). Under them, for a room sound with more than two channels, which mics to use (`ChannelPick`: "Mics 1–2 / Mics 3–4"), then the **Mic** distance as 0 / 5 / 10 / 20 m (a saved value shows as its own option) and, when the engine measured one, a button, "Use our estimate, 14 m". While the crowd is on: **Remove the PA** (switch; Subtract / Filter only while on) and **Ride the music** (switch). **Loudness**: Off / YouTube −14 / Custom, Custom's **Level** as −16 / −14 / −12 / −9 presets; "Measure the mix" turns into one line, "Now −9.9" (the units, the peak and the trim are in its title). The export result's loudness fills it too.
- **Color** is always in this order: log to normal, then the match, then the grades (whole set, camera, section, cut: they add up), then the look (the narrowest level that has one). All of it is in the previews, the MP4 and the clips, through one table per clip (`grade.py`). An editor's file points at the originals, with a color file (.cube) beside it for each color the clips have; a clip whose file is numbered names it. With **Graded clips** on it points at ProRes files that have their color already, and needs none.
- **Look** (`components/ColourLooks.tsx`, the Color step's first tool): five tiles, Natural (no change, the default) / Warm club / Cool / Punchy / Black and white, then the person's own files, each drawn by the engine on the set's own frame; **Add a LUT**; **Strength** only once one is chosen, and **Made for** (Normal or log) for a file. A look shows on every preview at once: the app draws each camera through the engine's own color table (`lib/liveColour.ts`), the one the export uses, and nothing is made again.
- **Files an import can't take** (`lib/mediaWarnings.ts`, words from the engine): on the camera's row, closed too, one line with the file's name and what to do: "Not added: A001.braw is Blackmagic RAW. Export it as ProRes from DaVinci Resolve, then add that. And 2 more files." A cut-off file is added, and says where its picture stops: "GX010044.MP4 is cut short: its picture stops at about 12:40. Copy it from the card again."
- **How it was filmed** (`components/CameraColour.tsx`, last in the Color panel, a row per camera that says how it was filmed or what it needs ("Needs an answer", "Preview to update"); also "Filmed in" in Import's Details): per camera Auto / Normal / Log, and one line: "Filmed flat (log). BoothSync adds the normal color back." Log chosen by hand shows a tile per camera maker, then that maker's logs when it has more than one. Then the log's name with "Tested" (BoothSync's own conversion, looked at on real clips), "Exact", "Approximate" (its maker hasn't published the numbers) or "Your color file", and "Choose GoPro's color file…", or **Use BoothSync's conversion** to stop using one. A color file that cuts off much more of strong colored light than BoothSync's own (`own_file_clips` in `media/color.py`) says so, on the closed Import row too: "Your color file flattens strong colors.", with that same button. "Not tested with this camera yet" stays under a log nobody has checked on a real clip (`tested` in `media/log_curves.py`). A camera from before BoothSync could read this asks once, on its closed Import row too: "Add its color" does it, or "Add color and match" with two cameras or more, as the new color can sit further from the others. The button reads "Matching…" while it works. When nothing in the files says how they were filmed, BoothSync goes on with the likely answer and asks on the same row: "Check: its files don't say how it was filmed. Is the color right?" with **Yes, it's right** / **No, it's log**, or "Check: this looks filmed flat (log). Is it?" with **Yes, it's log** / **No, normal**. One press ends it. HDR and wide color are found by themselves and offer no choice: "Filmed in wide color. BoothSync makes it normal color." Another log shows at once: every preview is made as filmed, and its color goes on as it plays (`lib/liveColour.ts`). Only a preview from before that, with another color in it, is made again, once. Every answer here is an undo step; a color file taken away comes back only if it was picked since BoothSync opened (the engine keeps no copy of an older one).
- **Video** (`components/VideoPresets.tsx`, rules in `lib/videoRecipe.ts`): the presets as tiles, two across, each its name and one short line ("YouTube 4K", "4K · H.264"); your own come after BoothSync's. Under them what it comes to ("About 14 GB, 1 h 6 min to save"), then the numbers, small ("3840 × 2160 · 29.97 · H.264 · 45 Mbps · MP4"), then **All settings**. **Watermark** is a row of its own: a switch, and **Size and place** once it is on. The switch brings back the watermark used last, or asks for an image when there is none. A preset changed by hand has no tile on: the row says "YouTube 4K, changed", with its reset. What this Mac can't make is an error line; what a platform won't take is a warning ("Facebook takes 4 GB at most."); neither stops anything but the save, and the bar says why beside **Save** ("Full video: …" or "Clips: …"). Only presets made for the shape show, so YouTube Shorts, Instagram Reels and TikTok come with 9:16 (`panelPresets`). This clip has the same row with the upright presets, and every clip is saved one way.
- **Shape** (`components/VideoShape.tsx`, first in Video here, in All settings and on This clip): the set's own ("16:9"), 9:16, 4:5 and 1:1; a clip has 9:16, 4:5 and 1:1. In another shape than it was filmed, **Fill** cuts the sides off and **Fit** shows all of it with black around. The presets under it are the ones for the shape. A preset that isn't made for the new shape gives way to the first that is; in the set's All settings every preset stays, and picking one sets its shape. The shape is no change to a preset. A set in another shape saves beside the wide one ("#014 9x16.mp4").
- **Check framing** (`components/CheckFraming.tsx`, a set that is filled): the whole window. Cameras left, all the camera filmed in the middle with the part that is saved lit, a moment of every song under it. Drag the window or use ← → (⇧ for bigger steps); **Fixed** or **Follow the DJ** per camera; ⌘Z takes it back. "Your clips use this framing too." is said once, beside the title.
- **All settings** (`components/AllSettings.tsx`, `VideoSettings.tsx`, `styles/all-settings.css`): the whole window. Presets left, a finished frame in the middle drawn by the code that saves the video, settings right, with what it comes to fixed under them. Every change is kept as it is made, so **Done** and Esc are the same. **Fit / 100%**: 100% is every pixel of the video, scrolled from its middle. **Test 10 seconds** saves the 10 s from the moment shown, beside the set's files. A choice that can't be made is off and its tooltip says why ("No camera films this fast"). Numbers are typed (`NumberInput`: saved on Enter or on leaving it; one that can't be read keeps the last and says the range). **Advanced** puts the plain word first and the trade's own beside it, muted (`term` on `Row` and `Switch`): Players (Profile), Size limit (Level), Full picture every (Keyframes), Smaller file (B-frames). The last frame stays up until the next has loaded. Pictures come from the engine's address, never a blob: the page's security rule refuses those. ⌘Z and ⇧⌘Z undo what was changed since the window opened. **HDR** is a switch under Format, off for H.264 and where no camera filmed in log or HDR, with that reason in one caption; on, the caption says the preview shows the normal picture.
- **Watermark** (in All settings: `components/WatermarkSettings.tsx`, `MarkPlacer.tsx`, rules in `lib/watermark.ts`, drawn by `engine/src/boothsync/export/watermark.py`): placed on the picture itself. Drag it, drag a corner to size it in proportion, arrow keys for 1 px and with Shift 10. A drag snaps to the middle, the edges and a 4% margin, with a thin white line where it holds. Size (100%: one pixel of the image is one of the video's), Across, Down and Opacity are typed; nine tiles place it, **Fill the frame** covers it. Over 100% says "Enlarged. Use an image 3840 wide for a sharp one." In Fit the image lies over the frame; at 100% the engine has drawn it in, as it is saved. A built-in preset leaves the watermark alone, one of your own remembers it. Each shape of frame has its own place. The first one on a shape goes by the part of the image that shows: the same corner, and on an upright video top right, clear of what phone apps draw. Under the switch: "On the full set. Clips have their own.", or on a clip "On every clip. The full set has its own." It is on saved videos of sets and clips, not on posters or in an editor's file.
- **Sound only**: Save WAV, Save M4A and Save MP3, the same mix as the video; **MP3 quality** Standard / High, and **Artist** (kept for the next project). M4A and MP3 carry the title, the artist and the tracklist as chapters. Every saved video and sound keeps its peaks at −1 dB or under, whatever Loudness says; nothing on screen mentions it.
- **No camera in time with the music**: once the music is analyzed the sound can still be saved. The panel says "Sync a camera first" (with no camera at all, "Add a camera first") with its white button to Sync or Import, then **Sound only** by itself, with its progress and the question about a taken name. On Color, **Next: Clips** is on then, and gray.
- **File name** (`components/ExportFile.tsx`): the project's until changed. The folder is in the bar, with **Change…**, which opens the Mac's folder picker (a line to paste a path where none opens, `components/FolderPick.tsx`). The path shows under it, its middle cut in the text ("~/Movies/…/Full sets"), the whole one as the tooltip. Both are kept with the project. A folder that is away says so in one line.
- **The full set's files carry the name as it is**, with no date: "Winter set.xml", "Winter set.mp4", "Winter set poster.jpg". When one is there already the bar asks, "A file with this name is already there.", with **Replace it**, **Keep both** ("Winter set (2)") and Cancel, and nothing is written before the answer. One of the user's recordings can't be replaced. Clips keep a date and time in their names, so they never ask. Replacing it also takes away the song posters that export wrote, and only those: a picture changed since, or one BoothSync didn't write, stays.
- **Poster** (`components/PosterSection.tsx`, on This clip too): **Use this frame** takes the picture at the playhead as the video has it, shown small; it is saved beside every export at full size (16:9, a clip's 9:16). **Save picture** writes it on its own, **Remove poster** clears it. Outside the video a toast says to move the playhead.
- **YouTube description** (`components/ExportDescription.tsx`): the name, the chapters and **Your links and credits** (kept for the next project too) as plain text, **Copy** in the heading, and **Save as a text file**. Over YouTube's 5,000 characters, one line says by how many.
- **A slow Mac**: the panel keeps its gray rows and, after 6 s, says "Still loading. Your Mac is busy."; it asks again by itself. "Couldn't load the export settings." with Try again is for a real failure. Copy YouTube Chapters says "Getting your chapters. This can take a minute.", then "Chapters copied" or why not.
- With the engine away every save on Export is off with "Reconnecting…" in the bar; Copy still works.
- **Editor's frame rate** (in Editor's files, `components/ExportVideoFile.tsx`): **Same** (as the cameras), 24, 25, 30, 50, 60, for the editors' files only: a video has its own, in All settings. A rate faster than every camera is off. The heading's right says the exact rate. "Your cameras film at 29.97 and 59.94." only when they differ; "Motion can stutter at 23.976." when the frames don't divide evenly.
- **Also make**, in Editor's files (`components/ExportPanelOut.tsx`): Graded clips (one line under it while on: "About 78 GB, 14 min to make", then "Made and up to date", or "Some footage isn't connected"; an export makes them first, as "Making graded clips" with Cancel, then goes on by itself on any screen, and after the window is reloaded; `lib/editorExport.tsx`), Sequence per song, Multicam sequence, Poster frames (switches). A save that won't fit says so before it starts: "This needs about 566 GB free while it saves, and that disk has 231 GB." **Resolve / Final Cut** writes an FCPXML; the foot then shows its card in place of the Premiere one ("Exported", the file, Show in Finder, where each app's File menu takes it), until the next export to Premiere: one card, for the file written last, after a reload too. The strip names the latest of all three ("Saved as MP4", "Exported to Premiere", "Exported for Resolve / Final Cut"); once anything in the set is newer than every file, it says "Changed since your last export" and "Save it again to include the changes." While an export runs, the foot says the step ("Crowd sound…", "Loudness…", "Writing files…", "Posters…", from `GET /export/progress`) over a bar of the whole export; before the first answer, "Making the crowd sound…" with the crowd on.
- After an export the written files fold under **Also saved** ("4 files · 15 posters"), each a short name with Show in Finder; "Keep the crowd folder with this file." only with the crowd on ("Keep the project's folder: its crowd sound plays from there." when exports go to another folder). The engine's long warnings are one short line each (`warningLine`: "The music and crowd are too loud together", "Can't read GOPRO 2's sound: no crowd", "2 held frames are empty", "A little quieter than you asked: louder would distort"), the full words as title and sr-only text. The clipping one has its fix as a button, **Lower the mix**: Loudness goes to Custom, that many whole dB under the mix as measured (the master trim), the mix is measured again, and the line reads "Mix lowered. Export again."
- Before it can run: an EmptyState in the panel, said once ("Make your cut first" with Go to Cuts; "Update your cut first"; "Sync a camera first" with Go to Sync; "Waiting for the music analysis", or once it failed "The music analysis failed" with Try again; "The music is offline"; "The music is too short for these fades", which keeps the fade lengths). No accent then.
- The export view is read on load (for the step's check), on entering the step, and on a change only while on the step or while that check shows: answering `done` makes the engine rebuild the whole sequence.

### Clips: the page and one clip open
Clips is not a view of the main edit. It is a page of cards, and each card opens an editor for that clip alone. The set's timeline is on neither; the one place it shows is **Add a clip**.

- **The page** (`/p/:id/clips`, `components/clips/ClipsGallery.tsx`, words in `lib/clipsStep.ts`): a `PageHeader` ("9 clips", Select, Add a clip, More), then 9:16 cards as many across as fit (`--clip-card-w`). The cards scroll; the header stays. Best first: the engine ranks drop clips by how big the drop lands and the build into it (`score`, `rank`), ranges after them in set order. The first of two or more is **Best pick**; of five or more, the next two are **Strong pick**. More holds Add a clip for every drop and Export all to Premiere. **All / Not saved yet** shows only while there are some of each.
- **A card** (`ClipCard`): the whole picture opens the clip. After 250 ms under the pointer, or from its play button, it plays its own cuts without sound, cropped as it will be saved (`ClipPreview`; no hover play with reduced motion). One card plays at a time. Its ⋯: Open, Save, Show in Finder, Rename, Show in full set, Delete.
- **A card's state** (`cardState`), one at a time, what is happening first: Re-cutting…, Waiting to save, Saving 40% (Cancel), Couldn't save or Couldn't re-cut (Try again), "Too short: 0:11", "Too long for a Reel: 1:24", Needs a re-cut (**Re-cut**), Changed since saved, Saved, In a Premiere file, Ready. Changed is a dot after the card's name line (the words are its title), and the page's head counts them once: "18 changed since saved".
- **Re-cutting**: one clip out of date is one click on its card. Two or more are also said once above the cards, "The song map or sync changed, so 4 clips need a re-cut.", with **Re-cut all**. Hand-set cuts are kept.
- **Select** turns the cards into checkboxes and the header into "2 clips selected": Select all, Length (15 s / 30 s / 45 s / 60 s: each chosen clip keeps its start and ends on the last bar line inside that length, with Undo in the toast), Delete, Done, and Save 2 clips. Deleting always asks (Keep / Delete 2 clips); it is one undo step, with Undo in the toast. A tick is `--accent`, never the system's blue.
- **Add a clip** (`AddClipDialog`, `C`): the set's songs in a strip, the picked one's sound drawn large under it, its drops as buttons. A click on a drop makes its clip. A drag over the sound, or Pick a part, marks 15 to 60 s; Add this part makes it. Parts already in a clip have a gray line under them.
- **Nothing to show yet**: loading is empty cards; reading the music says so with its progress; no drops links to Drops; a failed load has Try again. The first visit with no clips makes one for every drop.
- **One clip open** (`/p/:id/clips/:clipId`): `ClipHead` across the top (Back to clips, the name with its pencil, "2 of 9" and the previous and next arrows, in the cards' order), the upright picture as tall as there is room for, the clip's own timeline, and its panel. It never scrolls as a page. A clip that no longer exists shows only "Clip not found" and **Back to clips**.
- **Its timeline** is the shared `Timeline` over the clip's own range (`clipBounds`: the clip and 3 to 8 s of the set either side). The Music, Cuts, Motion and camera rows are all lit (the camera rows once the clip has cuts); there are no song and section rows (`songRows`). 0:00 on the ruler and the transport is the clip's start (`clockFrom`). Drag either end to pull more of the set in; the range grows with it. Zoom, row heights and folds work as on the other steps, and the set's own zoom is back when the clip closes.
- **Its panel** (`ClipPanel`), "This clip": "Changes here never touch your full set.", said once, then rows (§8): **Framing** (first, open; "Follow the DJ", or a warning), **Cuts** ("Every 4 beats") and **Motion** ("Club"), each the ladder trimmed for clips (Whole clip, This section, From here to here, This cut) with its own rows inside; **Length** ("24 bars · 0:45"), only the lengths that fit 15 to 60 s at this tempo (of 8 / 12 / 16 / 24 / 32, plus the current one; `lengthChoices`), so no button is refused (also `[` `]`); **Video**; **Crowd sound** (`CameraTiles`, then Off / Low / Medium / High, with "Hear" while open; "Same in every clip"); **Loudness**; **Fade out** (Off / 1 / 2 / 3 / 4 s, each one undo step); **Poster** (as on Export, upright, one undo step); **Watermark**. The foot: the white **Save clip** across (an upright 1080×1920 video from the original files), then **Add to queue** and **Premiere file**. All of them together are saved on Export.
- **Framing** (the picture shows the clips' shape, 9:16 until another is picked; with Fit all of it shows and this section is gone): one framing per camera for every clip (a camera nobody framed gets Follow the DJ when the first clip is made, once people are found in its footage; Fixed or Follow the DJ, and where the window sits: drag it, or focus it and use ← →); a cut can carry its own, which locks it ("Back to GOPRO 1's"). The picture is upright 9:16 and shows exactly the window that is saved (`.video-grid.program[data-crop]` cut by `--crop-l` and `--crop-w`, which `VerticalWindow` sets); while it is dragged, and while the DJ is being picked, the whole wide picture shows, dimmed around the window. The camera's pill is in its top left corner; "Show phone buttons" (`F`) marks the top 14% and bottom 20%. Following, the window stays still while the DJ stays near its middle and otherwise moves ahead of them, never past their head; a dashed box marks who is followed, and "The DJ isn't in the picture here" says when nobody is. **Wrong person? Pick the DJ** (the one button under the modes) pauses, outlines everyone in the picture and takes one click (or Tab and Enter; Esc stops). A click that could be on either of two people who overlap leaves just those two outlined and asks "Which one is the DJ?" (Esc goes back to everyone); the pick is the camera's, for every clip, one undo step. A picked camera reads "Pick again" and "Clear pick". "Click the DJ" sits at the bottom of the picture, clear of the camera's pill; the person clicked is followed at that very frame and for up to 3 s around it, for as long as nobody else can be mistaken for them (`PIN_HOLD_S`, `edit/dj_track.py`).
- **Off, with the reason shown.** Save clip and Premiere file are off while the clip can't go, with the reason above them and in `aria-describedby`: "Too short: 0:11", "Too long for a Reel: 1:24", "Re-cut it first: the song map or sync changed.". With the engine away every change and save is off, with "Reconnecting…" shown once.
- **Saving** runs one job per clip, with one bar and Cancel all for several, then "5 clips saved". A finished video is the clip's `last_export`, so it reads Saved until something in the clip changes.
- **After an export**, in either panel: as on the Export step, "Saved {file}" (a click shows it in Finder; how to import it is its title), and a toast "Exported: {file}"; the clips the engine left out in plain words ("“Song 1 · 0:12–1:36” is left out (Too long for a Reel: 1:24)."); the engine's warnings as warning Notices. The result goes when the next export starts and when a clip changes after it (the export's own marks are not a change). A refused export says what to do; anything else says "Couldn't export. Try again." with the engine's words under Details.
- **The full set's keys rest while a clip is open**: S, R, D, Y, N, ⌫ on a drop, ⇧N and ⌥[ ⌥] do nothing there, the `?` sheet leaves them out and the Mac menu grays them.
- **Keys** (the `?` sheet's Clips group): on the page `C` adds a clip and ← → ↑ ↓ ↵ R ⌫ work on the cards; with a clip open `[` / `]` move the start / end a beat (⇧ a bar), a focused handle takes ← → (⇧ a bar), `Esc` goes back to the cards when nothing is selected, `F` shows the phone buttons. With nothing focused, the first arrow lands on the first clip, as on the projects page.
- **Clip sound**: under Crowd sound, Remove the PA and Ride the music (while the crowd is on; the clips follow the full set's Subtract / Filter) and Loudness as on Export, one setting for every clip (`PATCH …/export/clip-audio`).
- **Import**: a recording's clipped or silent camera sound is one short warning line ("Sound clips in 2.3%", "Silent for 40%", "Silent: mic off?"), the engine's words in its title.
- **Tour**: opens the first time a clip is open: One clip, on its own; Length; Framing. Replayed from Help → Show the Clips tour.

### Plain refusals
- The engine decides whether a cut can change and returns a reason when it cannot: "That's the last cut.", "The next cut would be shorter than a beat.", "The cut before would be shorter than a beat.", "A cut can't cross into the next song.", "Too short to split.", "There's no beat there.", "There's no cut there.". The UI shows the engine's words beside the control that was refused. It also pre-checks a few cases itself and words them in the same plain voice ("It's already 1 beat.", "This is the last cut.", "Move the playhead inside this cut.", "Unlock it to re-cut.", and the Energy reach reasons), so the control is disabled with its reason shown, never silently. A refused change changes nothing. A disabled control keeps its reason in `aria-describedby`.

### Tour
- 2–3 one-line cards per screen, on the screen's first visit, skippable (the close button or Esc), re-openable from Help ("Show the Import tour"). Never blocks a click. A step never describes a control that isn't there; change the tour in the same change as the control.

### Toast vs Notice vs Dialog
| Use | When | Example |
|---|---|---|
| Toast | Something just happened; maybe undo it. Goes away. | "Removed Drop 4 · Undo" |
| Notice | Something is wrong or worth knowing, and stays until fixed. | "BoothSync isn't responding. …" + Check again |
| Dialog | You must decide before going on, or the action can't be undone. | "Reset edits?" Cancel / Reset |

### Empty, loading, error
- **Engine not there**: a request with no answer, and a gateway's own 502 / 503 / 504 with no engine words in it, both read "BoothSync isn't responding. Quit and reopen it, then try again." (`ENGINE_LOST_COPY`); a raw "Bad Gateway" is never shown.
- **Empty**: EmptyState: a small picture, a few words ("No footage yet", "Start your first project") and one action.
- **Loading**: Skeletons in the shape of the content. Keep the old content (dimmed) while new data loads; never blank it.
- **Error**: a Notice that says what happened and what to do, with an action. Under a field: the field error.
- **Failure line under a row**: a failed job shows one line naming the camera ("Couldn't sync GOPRO 2.", `plainJobError` in `lib/errors.ts`) with Try again; the plain reason and what to do (`jobErrorReason`) and the raw engine text (mono) sit under a "Details" disclosure. The raw text is never the line itself.
- **Skipped failed recordings**: a recording whose latest preview job or latest sync job failed is skipped, and Import's counts line notes it as skipped; it does not block Continue or Sync's check. The row keeps its failure line and "Try again".
- **A recording's facts** (`RecordingRow`, in the camera's open Details): a line above, then five even columns with each label right above its value (Picture, Frame rate, Color, Sound, Sync; a room sound has its own), then "Files, 4 chapters" with the names. A second line, then the actions: Move to at the left, Remove recording at the far right.
- **Removing on Import** (a camera, a room sound, "Remove recording" at the end of a camera's Details): one press and it is gone, with a toast "Removed GOPRO 2 · Undo"; ⌘Z does the same. No dialog: Undo puts it back exactly as it was (its place, its sync, its color), and files on disk are never touched. A failure shows on the row. Adding a camera, files or a room sound is a step too (`lib/takeOut.ts`). The music has no step.
- **Saving**: `.save-state` says Saving… / Saved / the rejection ("Not saved. Try again" in `--danger`).

### Something broke (`shell/Crash.tsx`)
- A screen that throws gives way to **CrashScreen**, centered: "This screen stopped working", "Your project and recordings are safe.", **Reload** (primary), **Back to projects**, then Details. The app bar stays, and going to another step tries again. When the app bar broke too, or the window's page died (`desktop/src/crash.js`, address `/stopped`): "BoothSync stopped working", with no app bar.
- **Details** is closed. Open, it has the raw error and the version in mono, and **Copy details**.
- The app's Settings window has no Back to projects. A frozen window asks **Wait** or **Reload** in a Mac dialog; a page that can't load asks **Reload** or **Quit** (**Close** for Settings).

### Reasons (why a recording needs a look)
- Reasons come from the engine (`short` and `detail`); they are never UI copy. An overlap reason's `short` is followed by " · {camera} {recording}".
- A camera BoothSync lined up closer by itself says so on its own quiet line over the numbers in More tools: "Lined up closer, cuts unchanged".
- A warning shows only while the result is open (needs a look, needs lining up, not synced). A fine or decided row stays quiet, with at most an info note ("Note: placed using camera clock").
- On a row: the first warning's `short`, one muted line, `detail` in the title.
- Lane head: "{recording}: {reason}", plus "+N more" when others are flagged. A tile shows one clamped line (`.tile-reason`).
- Inspector: every reason (`.reason`; notes `.reason.info`, read "Note:"), warnings first with a review dot, each with a "Why: {short}" disclosure showing `detail`. After a decision: "Checked by you", and old warnings become notes.
- A recording name repeated within one camera gets the folder that differs ("Card A/100GOPRO") or an ordinal by clock start ("2nd") as a muted `.rec-suffix`, read "from …". In sentences and job titles: "GX010001 (Card B)". Names always show beside their camera.

## 10. Voice
### Rules (today)
- Plain and short, sentence case, verbs on buttons ("Create project", "Choose folder"). The same action keeps its name everywhere.
- **Symbols, one meaning each, always an `Icon`, never a typed character** (`language.test.ts` fails on one): play, stop (a button that says Stop), pause only on the transport; a chevron for every fold; close. A drop or a song-map item moves a bar with the words "Earlier" / "Later".
- **Headings and step names**: no full stop at the end of a heading; a step is always capitalized in a button ("Back to Drops", "Show in Clips").
- **One fact per line; no explaining paragraphs on screen.** The explanation lives in the control's tooltip and in sr-only text (see Calm screens). A heading or button reads in a glance: "Keep", "Not a drop", "Start at playhead", "Match color".
- **"Camera", never "GoPro"**, unless the thing is really GoPro's: GP-Log and its color file, GoPro's split file names, a camera BoothSync detected as a GoPro and named "GoPro 1".
- Errors say what happened and what to do; no apologies. "BoothSync isn't responding. Quit and reopen it, then try again."
- Empty states invite the next step in a few words, with the button doing the rest: "Start your first project", "No footage yet · Go to Import".
- Time reads `M:SS` in the data face ("2:35", "9:59"), with hours only from one hour up (`fmtShort`) and a tenth only where a cut needs it ("6:50.0", `formatClock`). Only the transport shows a timecode, and the typed start time shows and takes `M:SS.s` ("-0:07.3", hours only when needed, `formatStart`; finer or `H:MM:SS` text still reads). Timecodes at 29.97 and 59.94 fps are drop-frame (`HH:MM:SS;FF`), as in Premiere; other rates are non-drop (`HH:MM:SS:FF`).
- Section kinds read "Intro, Verse, Hook, Groove, Build, Drop, Breakdown, Outro, Mix" (sentence case, words only), listed in that order (the order they come in a song) wherever kinds are listed. In words on screen it is a "section", never a "part".
- **No editing or sound jargon on screen**: say "preview", never "proxy"; "start time" or "starts 1:05 before the music", never "offset"; "music", never "master"; "slips", never "drift"; "save", never "render"; "BoothSync", never "the engine" (the exceptions are its one download, on the starting window, and the Engine row in About). LUFS and dB go in a tooltip (loudness reads "Now quieter than YouTube"), and so do frame rates, except in Export's Frame rate section, where the number is the choice. A command to type sits behind "How to set this up", never in a message.
- Product terms, kept exactly: the status labels above; "Why it cut" phrases; "Liveliness"; effect name Motion; "Beat unsure"; "Bar start unsure"; "Checked by you"; "Waveform unavailable"; "Offline".

### Terms
- **"Try again"** is the one retry wording. A drive or LUT check keeps "Check again": it checks, it does not redo.
- **"Sync"**, not "Sync review", everywhere.
- **Confidence**: "{n}% sure" ("95% sure").
- **Cuts**: "Make cuts" the first time, "Update cuts" when the music or sync changed, "Re-cut" to make some again. "Reset camera mix" in the panel and in its menu.

An event:
- **"Event"** for the whole night, **"set"** for one DJ's part of it. Never "segment", "split" as a noun, or "sub-project".
- **"New set here"**, **"Set at playhead"**, **"Delete set"**, **"Make 4 projects"**, **"This is one set"**, and in the project's menu **"Split into sets"**. To start: **"New set"** and **"New event"**, **"One set"** and **"A whole event"**.
- **"Use settings on other sets…"** and **"Apply to 3 sets"**; never "sync", "batch", "template" or "copy to projects".

Drops, and the Timeline's steps:
- **Drops**: one card per drop or possible drop; the open card asks "Is this a drop?" with "Yes" (Y) and "No" (N), "Play through", "Mark drop at {time}" (D).
- **Undo / Redo** keep those two names; the title carries the action ("Undo Not a drop") or "Nothing to undo".
- **"Possible drops (n)"** and **"Beat warnings"**: switches in the transport's View menu.
- Short errors on the Cuts row; a failure says what happened in a line, with "Try again".

The Export step:
- **"Save the full video"**, **"Save 3 clips"**, **"Save 4 videos"**: the one white button says what it saves. **"For an editor"** holds **"Export to Premiere"** and **"Resolve / Final Cut"**. "Start" and "End" are said from the music: "15 s before the music", "12 s after the music"; never timecodes or "lead" / "tail" in the UI.
- **"Before"** / **"After"** for the room left before and after the music. **"Room sound"** for the room heard before and after the music, and for a file from a recorder in the room (never "poly WAV", "ambience" or "stem"); **"Hear"** (named "Hear it") plays it. **"Crowd"** (Export) and **"Crowd sound"** (clip panel, one setting for every clip) for the room camera kept under the music; **"Hear the crowd"**. **"Match color"** (named "Match camera color"): every camera gets the reference's white balance, brightness and contrast; Premiere gets it as a Lumetri Color. **"Look"**: the color over the whole set. **"Filmed flat (log)"**, and "color file" for the one that turns a camera's footage normal, never gamut or transfer. "LUT" is said only on the Color step, for a look: **"Add a LUT"**, **"Save as a LUT…"**. **"Lengths"**: picture, room, crossfade. **"Fades"**: "Intro", "Outro" (named "Play the intro", "Play the outro"). Every preview sound stops on Space, K, Esc, a second press, or when what it plays changes (`lib/useStopKeys.ts`), and pauses the set.
- Why a handle stopped: "No camera has picture before this." / "after this.", "{camera}'s sound starts later: the start moved to 9 s before the music.", "{camera}'s sound ends earlier: the end moved to 12 s after the music.", "The fades need at least 2 s.". A fade at its cap: "No longer than the time before or after the music."
- Done: "Saved {file}", "In Premiere, choose File, then Import", "Show in Finder". Before a cut: "Make your cut first".

Sync:
- **"In time"**, never "synced" or a percentage, for a camera that is fine, whether BoothSync or a person put it there. "Needs lining up" for one with no start time; the tool is "Line up by hand" (M).
- **Where the camera starts**: "Starts 1:05 before the music", "Starts 0:02 after the music", "With the music" under 0.05 s, where it would round to "0.0 s" (`startsText`); in the sentence, "This camera starts …" with no trailing period (`startsSentence`).
- **Moves**: "Moved 2 frames later.", "Moved 1 frame earlier.", "Not moved yet." (`movedText`, also under 0.5 ms); under a frame, in milliseconds ("Moved 10 ms later."). A confirm that replaces moves says them in frames: "Your moves (2 frames later) will be replaced." (`movesPhrase`).
- **"Spots"** for the places along the recording that were checked, never "windows" or "check points". "[ ] next or previous spot". `reasonText` maps the engine's own words to these. All of it is in More tools. Details calls the span being heard the "Listening span", not "Window". "In numbers" uses the unicode minus ("−0:01:04.680").
- **Numbers live in one footer line and its tooltip** ("Slips about 1 frame by the end · 60 of 63 spots agree"; start time, ppm and the listening span in the title). They are only in More tools; the check and the fix speak in words and frames.
- **"Try again"** for a failed sync or preview and for a nudge that did not save; "Try again automatically" is the deliberate re-run (confirmed when it would replace moves).
- A camera BoothSync placed by its clock alone says "Placed by its clock" on a neutral dot, never a green "In time".

## 11. Screens: sizes and marks
Each size with its reason. They are tokens unless marked as a literal.

### App bar
- App bar `--appbar-h` 48px, so the 28px Next pill has 10px above and below it (the jobs and Help are 28px too, 12px and 8px after it): brand, project menu, the step bar (StepTrail), the jobs button and the "?" Help button. Sticky.
- **Jobs** popover: one row per job ("Preview · GOPRO 1", a thin bar, "40% · 3 min left" or "waiting"; with more than one, the time until all are done on top); a failed job says in one plain line what went wrong and what to do, with **Try again** where the engine can run it again and a **Details** fold with the raw text and Copy (`ErrorDetails`). The line comes from the job's `error_code`, never from matching the raw text; idle, only "Nothing running". A clip's job is named by the clip ("Song 1 · Drop 2 · save as MP4"); a long name wraps beside its bar.
- **Exports** come first in the Jobs popover (`shell/ExportsList.tsx`): the videos in line, from every project, one saved at a time. A row is the file's name, then "project · clip · preset" (its size and format once a setting was changed); the one being saved has the bar, percent and time left. Waiting rows have a grip: drag it, or press the up and down arrows on it. Cancel on each; a failed one says why in one line with **Try again** and **Dismiss**; saved ones fold under "Saved (3)" with **Show in Finder**. After a restart they wait: "3 left from last time" with **Continue**, and the bar's button says "3 exports wait". The button shows on Projects too while the list has anything in it. What Export saves joins this line, ahead of everything that only waits. In a clip's panel **Add to queue** sits under Save clip.
- **Project menu** (`shell/ProjectMenu.tsx`): inside a project the brand is the mark alone, then the project's name as a ghost menu button with a chevron (`.project-switch`, up to 280px wide; the name always shows whole, `lib/fitProjectName.ts`: two lines, then 12px type, then the steps give up their icons, and past that the bar grows). Its menu: All projects · the open project (a check icon) and up to 5 others, newest first (one whose own folder is away disabled, "offline"; footage on an unplugged drive still opens) · New project… (opens the dialog on Projects home via `/?new=1`). The list loads each time the menu opens. No accent: the step underline stays the bar's one accent.
- **Opening a project** goes to its next step, whichever way it is opened (a card, the project menu, an address with no step in it).
- **Next pill**: first in the right group, on every step but Export (see Next pill). In a narrow window the project's name wraps first; the steps, Next, the jobs and help always show whole.

### Import
- Sticky under the app bar: the `PageHeader`: what is next in a few words ("3 cameras ready": it counts what the list below shows), quiet links (recordings that need a look, the skipped note), and the button that fixes what it says. The way on is Next: Sync in the app bar; why it waits is said under it. A camera whose file is away isn't counted as ready: "2 of 3 cameras ready".
- The header's order: music, recordings, all offline ("Connect your footage drive.", or "Locate your footage." when every file is gone), all failed, the music's drive offline ("Connect the drive with your music.", or "Locate your music."), stuck, waiting, ready. Footage the app can play (H.264, HEVC) never waits for its preview: its own files play on every screen until it is there (`lib/originalPlayer.ts`), and Import goes on once it is synced. A recording is stuck only when nothing in the pipeline (import, preview, sync, clock check, footage check) is queued or running: a batch queues its syncs only once every preview in it is done.
- Jobs of a removed recording or camera are left out of every count (jobs button, tab title, strip), so a removed failure does not linger.
- Two columns with the same top edge: the music and the cameras, and the tracklist (320px, 280px under 1240px, below them under 960px).
- **A camera (`CameraCard`) says everything that matters unopened**: its picture (`CamPicture`, `--cam-pic-w` 184px), its name with a pencil, resolution and length in plain words ("5.3K, 45:58", `specShort`), one status with a dot, its role as chips (nothing lit and a quiet "Choose what this camera shows" until one is picked, because the engine's default "Other" is not a choice and the shot plans weight cameras by role; "New role" ends the row) and how it is held (Fixed / Handheld / Gimbal). A warning shows by itself only when it needs you.
- **Locate…** (`lib/useLocate.ts`, `POST /locate`) finds what was moved or renamed: in the bar on every project screen for everything that is missing, on a camera's row or the music's card for that one. One picker takes files or the folder they are in now. A file fits only when it is the same recording (its facts say so, not its name alone), so sync, previews, colors, cuts and clips stay as they were. What was found is a toast ("Found 3 files"); what wasn't is one line that stays under the warning ("It isn't in Sets 2026.", "That's a different recording: 2:00, not 45:58.") until the next press. It only changes where the project looks: no file is moved, renamed or written, so it is not an undo step. The word is always Locate, as on Projects home.
- **Details** (a `Disclosure` on the row) holds the rest, one fact per `Row`: the files, picture size, frame rate, color ("Log (GP-Log)" or "Standard", under the **Filmed in** choice), sound, how sure the sync is, the preview, **Move to** (a button per other camera, and "New camera" when this one holds several files), and Remove recording. A file filmed at the same time as another of the same camera says so without Details, with "Make it its own camera". A camera left empty by a move goes; undo brings it back. The words are "preview", never "proxy". The music's row sits on the same grid. Three cameras fit unopened at 1440×900. The first-run tour is `screens/importTour.ts`.
- **A room sound (`RoomCard`)** is a row under the cameras on the same grid: the shape of its sound (`RoomWave`) for a picture, its name with a pencil, its length and one status; then **Music / Room sound** (`SoundKind`, on the music's row too) and, past two channels, which mics to use. **A recorder's take is one card** (a Zoom writes its mics, inputs and mix as files side by side; same name, start and length): one place on the music for all of them, and under the choices a switch per track (`RoomTracks`: "Room mics", "Inputs 1–2", "Recorder's mix"; the file's name in the title) with what was heard on it beside it ("The music", "Has the music in it", "Silent"). The recorder's own mics start on, a track that is the music starts off, and the last one on can't be turned off. A press is one undo step, like every name, role, way of holding, mic choice and moved file here: `⌘Z` / `⇧⌘Z` or the menu bar while Import is open. The steps are kept until another project opens (`lib/useImportHistory.ts`). One line under them when it matters: "The music will play twice." or "This is the music, not the room." Channels, sample rate and bit depth are in Details only. Sound files dropped on the list, or picked with **Add room sound**, come in here; in a project with no music yet the first one is the music. Parts of one recording join like camera chapters. Changing what a file is asks first when it would clear start times.
- **A new set** starts with **Drop the whole set folder** (`SetFolderDrop`): the engine sorts it (`POST /sort-folder`) into the music, a camera per device (two of the same model are two: "GoPro 1", "GoPro 2"), room sound (other long sound files; a recorder's take is one row, "122326_163110" 3 files · 45:45) and the track files; the list is checkboxes (finished videos start unticked), then **Start import** adds them, music first. If a part fails the list stays: what went in is ticked off "Added" and disabled, the button reads **Try again**, and a camera that was made is reused, never added twice. Add camera never leaves an untouched empty camera behind (it is removed on leaving Import), and a camera nobody named takes its footage folder's name.
- **Tracklist** (`TracklistPanel`): the empty card is the text box (its label and help sr-only), "Use this tracklist" and one "Add from…" menu (track files, DJ history, my music folder, online lookup, SoundCloud). Once there is a list, the same sources are in its More menu. Track files that play nowhere in the set are named under the list ("Not found in the set") and count in its total ("10/12"). A short playlist says "Only the first {n} came" with its fix beside it (Read again, or Connect SoundCloud…).

### Projects home
- A left rail (`shell/HomeRail.tsx`): **New set** (`N`) and **New event** (`E`), both gray (New set white only when no project in the list can be opened), then Projects and Settings. The main area leads with **Continue**, one card the width of the page: the newest project's picture, name, one caption, "13 songs / 9 drops / 3 cameras", where it stands and the white "Continue to {step}"; under them the set's strip (songs, drops) and the eight steps with a check on each one done.
- **The whole card is one click target.** The Continue link stretches over it (`.project-link::after`), so there is one link to tab to and nothing clickable inside it; the card lights on hover.
- The other projects are tiles under it (picture, name, one caption with date and length); the name is the link, a right-click or More for the rest. Find shows past 8 projects and looks at set names too.
- **An event is one card** (`screens/home/EventCard.tsx`, `lib/homeList.ts`): its name, "4 sets · 1 exported", **Open event**, **Continue**, and a tile per set in the order of the night with its picture, length and stage. Continue goes to the set that was open last, or when that is exported the next one that isn't: "Continue Marisol", or "Continue to Drops" when the name is over 24 characters. A set without a project says "No project yet" or "Off the list" and leads to Sets. The newest event takes Continue's place at the top; the others stand under "Other events". An event with no sets marked yet is a card like any project, with its three steps. Take the event off the list and its sets are ordinary projects.
- **The first launch** (`screens/home/Welcome.tsx`): "What did you film?", and two equal panels, **One set** and **A whole event**. Each shows what goes in and what comes out (`FilmedPicture`), says it in two lines, and has its own folder button and drop.
- **The new project dialog** (`screens/home/NewProjectDialog.tsx`) asks the same with two tiles (`FilmedTiles`), the one that was asked for picked; switching keeps the folder and the name. "New project" in the project menu and the Mac menu opens it on One set.
- **Import asks once** when a one-set project's music is over 2 h 30 min (`MoreThanOneSet`): "Is there more than one set in here?", with **Split into sets** (white; Next waits in gray) and **It's one set**.

### Settings
- **New projects**: **Look** and **Motion**, picture tiles both. Look has the very tiles of Cuts (`LookStrip`, the user's own after the app's four), so the words and pictures mean the same in both places. A press saves all six of its settings; settings that are no Look light no tile and say "Now: Custom". There is no Energy or Shot plan here: a Look is both.
- **Exports, Saves to**: one folder for every project's exports, or "Each project's own folder" (the default); a project's own choice on Export wins.
- The same rail, left edge and width as Projects. One list of `Section`s, each `Row aligned`: the label muted at the left, the control at the right, saved at once ("Saved" with a check). The BoothSync version is a caption in **About**, last.
- **Connect an AI** (`components/ConnectAi.tsx`): one switch, off at first. On, the apps are a segmented row, and the rows under it say where to paste, what, and what to do then. The key is never drawn (dots in its place; people share screens): Copy has it. Its state is a dot and two words, Not connected yet or Connected. New key… asks first: it shuts out every app connected before. An AI's changes are undone on the timeline, each named "AI: …".

### Sync
- Layout: the app bar, the `PageHeader`, then two panels as tall as the window (`.sync-split`), so the page never scrolls. Left, the camera being checked (see Components, Sync check): its picture takes all the room that is left, 16:9, never under `--sync-pic-min` 240px; past that the panel scrolls. Right, **Cameras** ("Cameras and room sound" when there is any; `--sync-pane-w` 300px, 280px under 1240px): one row per camera (`SyncTable`, a `role="grid"` table with sr-only column headers) with its picture, its name, and a dot with one fact ("In time"). A camera in time also has a quiet **Looks off?**, which opens the fix. The chosen row is filled `--surface-3`. Rows keep the set's own order (`components/syncOrder.ts`): one that needs you is marked, never moved; the one opened first is the most urgent. A room sound is a row like a camera, with its waveform for a picture: **Play to check** plays it and the music together ("You should hear one sound, not an echo."), and its fix moves by 10 ms, not by frames.
- The header, counted in cameras: "All 3 cameras are in time with the music" / "1 camera needs a look, 1 couldn't sync" / "Lining up 2 cameras with the music…" / "3 cameras not synced yet". One accent button: Sync all when nothing is synced, Next: Drops in the app bar when it can go (also when only recordings out of reach are left: it goes through the soft gate), none while cameras still need you (the decision is accent in the panel). When Next waits, its reason is its tooltip and description (`aria-describedby`). Once any recording has a result, "Sync all again…" is a quiet button beside it, confirmed when it would replace moves; when it can't run it is disabled with the reason beside it. Before any result the header shows a plain "Sync all" button instead, only when the strip does not already offer it (for example a failed sync beside never-synced ones). The soft gate is "{n} cameras still need you" ("recordings" when two are the same camera, `continueGateTitle`), one short line per recording ("GOPRO 2 · needs a look", "· needs lining up", "· couldn't sync", "· offline"); "Check them" is the focused safe default (it opens the first one), "Continue" the other. `syncStrip` in `lib/syncReview.ts` holds the wording and order.
- While syncing, each camera's row says how far it is ("Syncing 40%") and its panel shows the progress; the ones that are done can be checked meanwhile. A failed one says "Couldn't sync {camera}." with Try again. With no cameras: the EmptyState with Go to Import.
- The first-run tour (`screens/syncTour.ts`) points at the list, Play and Looks off? (`.sync-list`, `.sync-listen`, `.sync-off`). It opens on its own only once the chosen camera can be played; Help → "Show the Sync tour" opens it any time.
- `--strip-h` 72px: room for ±1 frame with ±½ frame gridlines in the spots strip.
- `--wave-h` 120px: two overlaid traces read at 1.5px.
- `--offset-input-w` 160px (the typed start time) for `-H:MM:SS.mmm` (the longest it accepts) plus a margin; `--time-input-w` 120px for `H:MM:SS.mmm`.
- Spots strip: 6px dots, agreeing spots filled muted, ones that disagree hollow, the chosen spot an accent ring (it marks the playhead). Spots beyond ±1 frame are triangles at the edge, so a clamp never reads as exactly one frame. Visited spots dim.
- Waveform: the music `--wave-master` filled, camera a 1.5px `--wave-cam` line, an accent playhead while auditioning. Beats mode (the default view at every span) draws each trace's onset envelope. The legend is the waveform's title ("Filled: the music · line: {camera} · drag the line to move it"), not a line under it. Draggable (`.waveform.draggable`, ew-resize) while a result can be nudged. At 250 ms frames are 1px `--border` gridlines.
- Engine: `POST /api/projects/{id}/sync/{rec}/unaccept` restores the pre-accept result (`PreAccept` on the sync result: status and accepted overlaps); 409 `not_undoable` when nothing was held. A nudge, a re-sync or a hand offset clears it.

### Sets
- Pictures, transport, timeline and a 320px panel, as on the Timeline steps; the sizes come from the same tokens. No Snap, no View menu and no rows to fold.
- Rows: ruler 28, Sets 80 (two rows of 34px blocks, the picked one white with dark text), Music 56, 28 per camera with its footage as a 12px bar in the camera's color. A long camera name makes its row taller, never the bar.
- A card: 12px inside, the name and length on one line, cameras under it. The picked card opens on a lighter gray with the name field, Starts and Ends, and the switches.

### Timeline (Drops / Cuts / Motion / Color / Clips / Export)
One screen with six steps, each its own route, over one mounted timeline (see Patterns). The step sets the Next pill, the lit rows and the side panel.
- **Drops**: the drop cards and Play through (see Drops first). Songs, Sections and Music lit.
- **Cuts**: the editing ladder (see Cuts panel): a row each for Look, Energy, Shot plan, Camera mix, Cut about every and Style; per cut, Camera and Length. Songs, Sections, Music, Cuts and Cameras lit.
- **Motion**: the editing ladder for Motion (see Motion panel). Songs, Sections, Music and Motion lit; each cut's wedge shows its zoom in or out and how big it is.
- **Color** (`components/colour/`): the stage is three columns: scopes (Wave / RGB / Vector, and the histogram under them), the picture being graded, and every camera as it is graded. Pressing a camera shows it and grades it when the level is Camera. The transport carries **After / Before / Split** (hold B for Before). **Warn on clipping** (stripes, never a color) is in the View menu, so the bar stays one line at 1100.
  - **Every camera stays in sight** (`lib/stageFit.ts`): the camera column never scrolls while all can fit. Each tile shows as much as lets them: picture, name and how it was filmed; then without the filmed line; then the picture alone with its number on the corner, in the 1 to 4 columns that make it largest, never under `--hit-min` tall. A name shows whole or not at all. Past that the densest grid scrolls, the picked camera is brought into sight, and a line under it says "4 more below". The tooltip always says "Grade {camera} ({n}) · {filmed}", and "no picture here" when that camera has none at the playhead; its tile stays, dark. One camera keeps its column.
  - The panel, top to bottom: **Cameras matched** (Auto grade), the level **Whole set / Camera / Section / This cut**, a row per tool (§8 Rows): **Look / Light / Wheels / Curves / Colors / Areas / Detail**, then **How it was filmed** with a row per camera ("GOPRO 1 · GP-Log · tested"). A tool's row says what it changes at this level ("Not changed", "Exposure, contrast", "4 changes", "1 area", "Off"), and once it changes something it has a reset at its right and **Turn off** while it is open. Look starts open; a camera that needs an answer opens first instead. Curves: light, red, green and blue, then **Curves by color**, drawn over the colors; Detail: sharpen, noise, grain, fade, vignette. **Presets** in the ⋯ menu adds a row of the user's own saved grades, as tiles, each holding the level's grade and its look. A dot marks a level that changes something. Section and This cut are the ones under the playhead and follow it, named on the line below with the cut's camera; with none there the tools are off and the line says where to go. During a drag the level stays on what the drag began on. A cut's section is the one its middle is in, and a grade on a cut locks it. On This cut, **Change over the cut** gives it a second grade for its end: **Start / End** says which one the tools are on and takes the playhead there; the color goes evenly from one to the other. Look and Detail are the same all through, so their rows can't be opened on End.
  - **Areas** (`components/colour/AreasTool.tsx`, `AreaShape.tsx`): Oval, Rectangle or Gradient, four at most on a level, each with Light's controls, a soft edge, and **Everything outside it**. The open one is drawn on the picture: a white line with a dark edge, dashed where its softness begins and ends. Drag it to move it, a knob to size it, the knob on the stalk to turn it; the arrow keys do each. It stays on its spot of the camera's picture when the shot zooms or is cropped. Where two overlap, the one added later is on top. **Follow the DJ** (a switch under "Where it is", not for a gradient) keeps it as far from the DJ's head as it is now; one line under the switch says when they are being looked for, are never seen on that camera, or couldn't be found.
  - **Auto grade** (`components/colour/AutoGrade.tsx`, on since 1.0.17) is at the top: one full-width button, the screen's only white one until it has been used (Next: Clips is gray until then). Graded, it is the row **Cameras matched** with **Grade again** at its right ("1 to check" when a camera needs a look). Open, it has a line per camera ("Others match this", "Matched", "Brightness matched", "Graded on its own", "Needs a look"), the camera the others match (`CameraTiles`) and **Remove**. The tools wait while it works. Changes made by hand are kept and counted, with **Replace them**. It waits, and says why, while a camera's log is unknown. A set matched before keeps a **Match color** row under it until it is graded.
  - Every control shows its number, takes the arrow keys, and goes back to nothing on a double-click. On a curve, Enter adds a point halfway to the next and Delete takes one away. A drag draws on the picture while it moves and is one Undo step.
  - The rainbow rings of the wheels and the swatches are the only bright colors besides REC red and the camera colors: they are what is being chosen.
  - Keys: 1–9 pick a camera, `,` and `.` step a frame.
- **Export**: not on this timeline either: what to save, its settings and the save (see "Export: what to save, how, and the save").
- **Clips**: not on this timeline. `/p/:id/clips` is the page of cards and `/p/:id/clips/:clipId` one clip's own editor: see "Clips: the page and one clip open". Both live in `TimelineScreen`, so the undo history, the keys and the clip bank are the same ones; the set's playback stops on the page. `⇧C` goes to Clips and back to the step you were on (Drops, Cuts or Motion; never Export, which edits nothing).
- Each step has its own first-visit tour (Drops: `DropsTour`; the others: `StepTour`), replayed from Help.

- `--grid-max-h` 55dvh: the video grid stops there so the ruler, the Music row and at least three camera lanes stay visible on 1440×900. On Drops, whose panel sits beside the timeline, the grid and the program cap at `clamp(200px, 100dvh − 576px, …)` (so it still fits 1280×800) instead, so that panel ends above the fold.
- `--transport-h` 40px: 28px controls with 6 around them.
- `--lane-head-w` 160px: the chevron, then "GOPRO 1 Wide" with its chip; the longest camera name widens it (`autoHeadW`), and it can be dragged.
- `--ruler-h` 28px, on `--bg` with no line under it, so it reads apart from the song blocks. Top to bottom: the playhead's head, the times (Geist 500, `--fs-xs`, tabular, `--text-muted`), the ticks (`--tick-h` 6px under a time, `--tick-small-h` 3px between). A time stands centered over its tick; the first moves in from the left end. It shows whole or not at all, and is left out where the playhead or Snap's label stands. Times are 72px or more apart. Below 10 s of view: a small tick per frame and drop-frame `;FF` labels (M:SS when only whole seconds have room).
- `--master-lane-h` 56px: twice a camera lane, because the music is the clock you read. It keeps its three band colors.
- `--room-lane-h`: the Room row, folded (`--row-folded-h`) until opened, then 40px (`lib/laneSizes.ts`). One gray, `--wave-master`.
- `--status-edge` 3px: a coverage block's status edge reads at any zoom without hiding the file name. Set by hand included (ok color), so a hand-set start never looks automatic.
- `--playhead-head` 13px wide, `--playhead-head-h` 8px tall: big enough to grab, no wider than it needs, with clear air above the ruler's times at any zoom. The playhead is the one full-height white line.
- Tiles: 16:9 on `--bg`, no edge (selected: the 2px accent ring). A sync readout ("Starts 1:05 before the music · 95% sure") shows on hover, focus and for the selected camera. A tile still seeking dims. The maximize button rests at `--tile-tool-rest` 0.6 (quieter than the picture, distinct from disabled). An 8:7 or 4:3 picture gets a dashed guide (`.crop-guide`) for the output crop.
- Coverage blocks (`.block`): flat `--surface-2`, `--r-sm`, no edge; the file name only when it fits whole (left out while an export or a clip dims part of the row). Offline blocks use `--hatch-offline` plus the word "Offline".

### Song map
- `--song-row-h` 28px, each song a `--surface-3` block on `--bg` (2px in from the row's top and bottom, 1px each side, `--r-sm`; its name, then BPM and key when they fit; its number when the name does not); `--part-row-h` 24px (a section's label). The map costs 52px.
- ⇧N goes to the next line of the To check list and opens it. On Drops, and when the list is empty, it goes to the next thing to check in the song map.
- `--side-w` 320px: fits "Beat 1 · Earlier · Later" (named "One beat earlier/later") and a time range on one line, and leaves about 884px of track at 1440px.
- **The side panel** (`TimelineSide`): a summary line ("8 songs · 138.3 → 141.6 BPM · 13 drops"); an item is a mono span plus one fact line ("Bars 349–484 · 138.3 → 141.6 BPM · 2 drops"), its full facts list sr-only; notes are one short line with the long wording as the title ("Is beat 1 right? Listen from 2 bars before (A).").
- **Sections are filled blocks**, a gray step per kind (`--sec-*`, §3) with the lane showing 1px between them, so the set's shape reads at whole-set zoom: breakdown `--sec-breakdown`; intro fades up to `--sec-ends`, outro fades down from it; groove, verse and hook `--sec-body` (a hook has a 2px `--text-muted` line on top); build rises from `--sec-body` to `--sec-build`; drop `--sec-drop` (the REC red); mix `--sec-breakdown` with a dashed outline. The name, in `--text` (a drop's in 600), shows whole when it fits, or not at all. A selected section keeps its fill and gets a 2px `--accent` ring.
- **How sections are made** (engine `analysis/phrases.py`, per song): cuts sit on the song's phrase lines (8, 16 or 32 bars where the music allows, never over 32), at each shown drop and song start. A shown drop starts a drop (at most 32 bars, while kick and bass play); the phrase before it is its build (at most 16). No kick is a breakdown. The kick without the bass is an intro before the song's first build and an outro after its last drop (at most 32). In the groove left, a sung phrase is a verse, and one that sounds like another sung phrase in the song is its hook. With "Use my rekordbox phrases" on, a song rekordbox knows takes rekordbox's lines and names; the drops shown still decide the drops and builds. The user can retype any section (Type), and their edits stay when the way sections are made changes.
- **Tracklist** (Import, beside the music, shown once there is music; optional): paste what was played, one track per line ("Artist – Title", optional leading number, optional start time like 12:34 or 1:02:03), or a SoundCloud playlist link (soundcloud.com/…/sets/…). With a time on every track the songs start there (snapped to a downbeat); otherwise the set is cut into exactly that many songs by how they sound. A track read from SoundCloud brings its public waveform, and BoothSync finds where it plays in the set by matching that shape (tempo ±8 %); a found track names the song it covers, whatever the playlist order ("· plays at 9:57" on its row, "· not found by sound" when unsure). Tracks not found take the songs left in list order only when the found ones play in list order; otherwise the song map summary names the ones to place by hand. A name typed on the song map wins. When they don't match, the song map summary and Export › Chapters say so and whether to split or merge. SoundCloud's public page shares only the first few tracks; the rest read "Track n". **Connect SoundCloud…** (the card's compact SoundCloud row, or beside "Only the first {n} came") takes the user's own API key (Client ID and Secret, from an Artist Pro account; kept in the app folder, readable by the user only, the secret never sent back) and then reads every track of a playlist, Go+ and preview-only ones too, with "Read again" (and ⋯ "Read the playlist again") for a list read before connecting. SoundCloud track links, one per line, work with or without a key. **Add track files…** (beside "Use this tracklist" on the empty card, in ⋯ once there is a list; any time there is music and a current analysis) takes the user's own copies of the tracks (a native picker, ⌘A for all; only read, on this Mac): a "Find tracks" job compares each with the set beat by beat on how its harmony and timbre move (tempo-proof), places it where it plays, pairs it with its list track by name (a file that pairs with none fills a SoundCloud "Track n" or adds a track), and — every track placed — starts each song where its track takes over (at the sound change between two tracks, else where the next was found) and names it. Rows then read "· plays at 4:48 (its file)", the list in play order. Files can also be **dropped** on that part of the card (files or a folder; an accent dashed outline while over it): they are copied into the project's tracks/ folder ("Copying 3 of 8: …"), then found. From each placed file BoothSync also reads **its drops** (kick and bass gone 16 beats, then back as a step), mapped onto the set: inside the song that track names, a file drop confirms the set's own drop within 8 bars (a shown one preferred), else adds one (`source` "file"), and any possible drop left there is marked not a drop — the user's removals and dismissals win. And, in a second step of the job (about 15 s a track, cached), **where it is sung**, from its own vocals stem: those bars decide verse / hook there in place of the set's own vocal guess.
- **The edit keeps itself up to date**: when the song map, drops, sync or settings change, the set's edit is made again from its own seed with locked cuts kept, the moment it is next shown or exported (a clip's edit keeps its own rules). "Update cuts" remains for a project that can't be updated (blocked). With a tracklist there are no "Possible new songs". Saved list: "{n} tracks · pasted / from SoundCloud · with start times", the numbered list (12 shown, "+n more"), Edit (back to text, times kept) and Remove tracklist… (a danger confirm, then a toast whose Undo puts the list back exactly as it was).
- **Possible new songs** (`song_maybes`): a dashed `--st-review` line over the songs row (not a control), answered in the summary panel's "Possible new songs" list: play (from 2 bars before), **New song** (named "New song here"; a split, so a chapter), **No** (named "Not a new song"; hidden).
- A drop is a `--rec` flag, an outline until somebody has said it is one. A possible drop is hollow and dashed.
- "Bar start unsure": a 2px dotted `--st-review` underline. "Beat unsure": `--hatch-unsure`.
- While dragging: `.drag-origin` (dashed line where the drag began), `.downbeat-tick` marks, `.drag-readout` (mono bar and time under the flag).
- **Markers are edited on the map** (`styles/markers.css`). Every drag snaps to bar lines; holding ⌥ snaps a section edge or a music edge to any beat (drops and song starts stay on bar lines: the engine keeps them there). Each drag is one song map edit with an Undo step; a read-only map (out of date, engine lost, no beats) has no grips.
  - **Section edges** (`.part-edge`): a `--hit-min` grip between two adjacent sections, shown on hover, focus or beside the selected section; dragging moves the edge (`move_part_edge`, each section keeps a bar). An edge where a drop starts its drop section has no grip: drag the drop. Named "Edge between Groove and Build, {time}. Drag to move."; focused, ← → move it a bar, ⌥ ← → a beat. Right-click (and the panel's ⋯) on a section: **Type** (Intro, Verse, Hook, Groove, Build, Drop, Breakdown, Outro, Mix), **Split here** (the pointer, else the playhead), **Rename**, **Delete section** (joins the one before).
  - **Songs** stay back to back. A selected song shows grips on its edges and, on the steps that light the song rows, a floating bar under the strip (`.song-bar`): Rename · Split here (at the playhead, in this song) · Delete song (joins the song before; the first joins the next; the song that stays keeps its name). The bar, and a drag's readout, never pass either end of the timeline (`FloatLine`).
  - **Music starts / ends** (`.music-edge`): a 2px `--text-muted` line on the songs row at the music's start and end, the first song's left and the last song's right edge; editable, a grip (`set_music_start` / `set_music_end`). Before the first beat or after the last it moves in tenths of a second.
  - ⌫ / Delete removes the selected drop, song (joins the one before), section (joins the one before) or song boundary (merge).

### Edit lane (the cut)
- `--edit-lane-h` 32px, `--program-max-h` max(45dvh, min(100dvh − 520px, 62dvh)): 45% of the window, growing on tall screens while the timeline keeps its room (smaller on Drops, as the grid), `--cam-chip` 16px, `--shot-edge` 3px (camera color along the top), `--lock-bar` 2px (muted bar along the bottom of a locked cut).
- No footage and beat-unsure marks are drawn only by the `.shot-gap` (`--hatch-offline`) and `.shot-held` (`--hatch-unsure`) overlays over the exact spans, never by hatching the whole cut. `.shot.no-footage` and `.shot.held-unsure` are state classes with no style.
- Drop lines run through the edit lane above the cuts. Zoomed out, the cuts are a skyline (`DenseCuts`): the cameras' colors at 60% over the row, on a 1px `--border-strong` baseline.

### Effects and clips
- `--look-strip-h` 32px: a Look's strip of cuts, tall enough for the tile's 28px buttons.
- `--clip-card-w` 176px: a clip card's narrowest width. `--pick-w`, `--pick-set-h`, `--pick-wave-h`: Add a clip's width, its strip of songs and its sound.
- Switch sizes: `--switch-w` 28px, `--switch-h` 16px, `--switch-knob` 10px, `--switch-inset` 2px, `--switch-travel` 16px.
