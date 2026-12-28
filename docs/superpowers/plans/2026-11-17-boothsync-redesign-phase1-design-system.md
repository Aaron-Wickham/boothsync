# BoothSync Redesign Phase 1: Design System and Brand Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give BoothSync a real design system:
- the "Booth" look as tokens, Inter bundled, and the Offset Cut logo;
- shared React primitives in `ui/src/ui/`;
- a dev-only `/_design` showcase;
- `DESIGN.md` rewritten around them.

Today's screens then wear the new look, and their hand-built menus, dialogs, toggles and tabs are swapped for the primitives. No screen is restructured.

**Architecture:**
- **Look and brand:** tokens stay CSS custom properties in `ui/src/styles/tokens.css`, under the same names where the role is the same, so the whole app re-skins by value. Inter woff2 files and the logo kit live in the repo.
- **Primitives:** small, dependency-free React components in `ui/src/ui/`, with styles in `ui/src/styles/ui.css`. They keep today's ARIA roles, names and keyboard behaviour, so existing tests keep finding them.
- **Migration:** call sites move to the primitives one family at a time, with the existing screen tests as the safety net.

**Tech Stack:** React 19, TypeScript, Vite, Vitest + Testing Library, plain CSS. No new runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-11-17-boothsync-redesign-design.md` (§3, §6, §7, §8 Phase 1). Inputs:
- `.design-steward/2026-11-17-ds-audit/canon-report.md` (the conflicts to settle);
- `.design-steward/2026-11-17-ds-audit/logo/kit/` (logo files).

These sit in the main checkout at `/Users/aaronwickham/Documents/GitHub/boothsync/.design-steward/`, outside this worktree. Copy what a task names from there.

## Global Constraints
- Work in the worktree `/Users/aaronwickham/Documents/GitHub/boothsync/.claude/worktrees/redesign` on branch `redesign/design-system`. Never touch the main checkout's files except to read `.design-steward/`.
- **No new runtime dependencies. Offline:** no `http(s)://` URL in any CSS or HTML the app ships.
- **Tests must pass at every commit:**
  - `cd ui && npx vitest run && npx tsc -b && npm run build`
  - `cd engine && uv run pytest -q`
  - Tests never touch `~/.boothsync`.
- **Do not change visible copy or accessible names in this phase.** Labels, roles, `aria-label`s, test ids and the classes tests assert on stay the same. Copy changes (Voice) land with each screen's own phase. Exception: Task 2 adds the logo's accessible name inside the existing "BoothSync" brand link.
- **Behaviour is unchanged:** every keyboard shortcut, undo and redo, every state.
- **Colours come only from tokens.** No hex, `rgb()` or named colour outside `tokens.css`. The existing exception is `--fx-flash`'s white, which stays until Flash is removed in Phase 4.
- **Booth tokens (exact values):**

  | Token | Value |
  |---|---|
  | `--bg` | `#070708` |
  | `--surface` | `#111113` |
  | `--surface-2` | `#18181B` |
  | `--surface-3` | `#232327` |
  | `--border` | `#26262B` |
  | `--border-strong` | `#3A3A41` |
  | `--text` | `#F2F2F0` |
  | `--text-muted` | `#A1A1A8` |
  | `--accent` | `#FFB23E` |
  | `--accent-ink` | `#1A1000` |
  | `--danger` | `#FF6B6B` |
  | `--st-ok` | `#5FD38D` |
  | `--st-review` | `#E9E46A` |
  | `--st-failed` | `#FF6B6B` |
  | `--st-running` | `var(--text)` |
  | `--wave-low` | `#2F6BFF` |
  | `--wave-mid` | `#FF9A3C` |
  | `--wave-high` | `#F2F2F0` |
  | `--r-sm` | `6px` |
  | `--r-md` | `10px` |
  | `--r-pill` | `999px` |

  `--st-manual` and `--st-offline` are re-chosen in Task 1 so that they pass the contrast test and stay distinct from accent and review.
- **Type:**
  - Inter, bundled locally as woff2 at weights 400, 500, 600 and 700, under the SIL OFL 1.1 with its licence file. `--font-ui: "Inter", system-ui, -apple-system, sans-serif`. Mono stays `ui-monospace`.
  - `--fs-md` 14px (body), `--fs-sm` 12px (labels), `--fs-xs` 11px, `--fs-lg` 16px, `--fs-xl` 22px.
- **Accent (amber) is used only for:** the primary action, focus ring, playhead, selection, current step, the custom-setting dot (Phase 4) and the logo. Running status is no longer accent.
- **Every text and background pair passes WCAG AA** (4.5:1 for text at 14px and under; 3:1 for UI marks), checked by Task 1's test.
- **Logo:**
  - The app bar shows the horizontal lockup, amber mark plus `--text` wordmark, 22px high.
  - The favicon set and manifest live in `ui/public/brand/`.
  - The masters and `USAGE.md` live in `docs/brand/`.

## Review Focus
1. **Menus opened from the keyboard keep their keys.** Arrow, Home, End and Esc inside an open Menu must not also move the timeline playhead or clear the selection.
   - Today's menus call `stopImmediatePropagation` in a capture listener on `window`; the shared Menu must do the same.
   - Test: Task 4, "arrow keys inside an open menu do not reach a window keydown listener".
2. **One Esc closes one layer.** With a Menu open inside a Dialog, the first Esc closes only the Menu and the second closes the Dialog. The same holds for Popover over the page.
   - Test: Task 4, "Esc closes the topmost layer only".
3. **Focus returns.** After a Menu, Popover or Dialog closes, focus goes back to the control that opened it (`useDialogFocus` does this for dialogs today; Menu and Popover must too).
   - Test: Task 4, "focus returns to the trigger".
4. **A tall Dialog scrolls inside the window.** On Timeline today the shortcut sheet runs off a 1440x900 screen.
   - Test: Task 4, "a dialog taller than the viewport scrolls its body and keeps its actions visible": assert the body has `overflow-y: auto` via the `dialog-body` class, and the actions row is outside the body.
5. **The new palette stays readable.** Every documented text/background pair (text, muted, each status on its tint, accent-ink on accent, camera colours on surface) passes its threshold.
   - Test: Task 1, `tokens.test.ts`.

---

## File map

**Create**
- `ui/src/styles/fonts.css`: Inter `@font-face` rules.
- `ui/src/assets/fonts/Inter-{Regular,Medium,SemiBold,Bold}.woff2` and `ui/src/assets/fonts/LICENSE-Inter.txt`.
- `ui/src/styles/ui.css`: primitive styles.
- `ui/src/styles/tokens.test.ts`: the token and contrast checks.
- `ui/src/ui/` (one component per file, with a test file beside each):
  - Controls: `Button.tsx`, `Field.tsx`, `Segmented.tsx`, `Switch.tsx`, `Slider.tsx`.
  - Overlays: `Menu.tsx`, `Popover.tsx`, `Dialog.tsx`, `Toast.tsx`, `layers.ts` (the shared Esc stack).
  - Feedback: `Notice.tsx`, `Badge.tsx`, `Progress.tsx`, `Skeleton.tsx`, `EmptyState.tsx`, `KeyHint.tsx`.
  - Layout and navigation: `Panel.tsx`, `Tabs.tsx`, `NextStepStrip.tsx`, `Ladder.tsx`, `StepTrail.tsx`.
  - Guidance: `InfoTip.tsx`, `Tour.tsx`.
  - Brand: `Logo.tsx`.
  - `index.ts`: the barrel.
- `ui/src/screens/DesignShowcase.tsx`, the `/_design` route (dev builds only).
- `ui/public/brand/`: the favicon set, `site.webmanifest`, `boothsync-app-icon.svg`, `lockup-horizontal-amber-on-black.svg`.
- `docs/brand/`: master SVGs, `USAGE.md`, `kit.py`.

**Modify**
- Styles and entry: `ui/src/styles/tokens.css`, `ui/src/styles/app.css`, `ui/src/main.tsx` (import `fonts.css` and `ui.css`), `ui/index.html` (favicon and manifest links).
- Shell: `ui/src/App.tsx` (the `/_design` route when `import.meta.env.DEV`), `ui/src/shell/AppFrame.tsx` (brand link shows `Logo`), `ui/src/shell/ShortcutSheet.tsx`.
- Screens and components that move to primitives:
  - `ui/src/screens/ProjectsHome.tsx`;
  - `ui/src/components/ConfirmDialog.tsx`, `SongMapActions.tsx`, `SongMap.tsx`, `ShotInspector.tsx`, `CameraCard.tsx`;
  - `ui/src/components/EditControls.tsx` (Segmented, tabs), `EffectsSection.tsx` (Switch), `Transport.tsx`, `SyncInspector.tsx` (segmented).
- Docs and housekeeping: `DESIGN.md`, `docs/superpowers/specs/2026-11-16-boothsync-ui-phase1-ux.md` (a superseded note at the top), `.gitignore` (add `.design-steward/`).

---

### Task 1: Booth tokens, Inter, contrast test

**Files:**
- Modify: `ui/src/styles/tokens.css`, `ui/src/main.tsx`
- Create: `ui/src/styles/fonts.css`, `ui/src/assets/fonts/*` (4 woff2 + licence), `ui/src/styles/tokens.test.ts`

**Interfaces:**
- Produces: the Global Constraints token values, plus these new tokens:
  - `--wave-low`, `--wave-mid`, `--wave-high`, `--r-pill`;
  - `--ctl-h` 32px, `--btn-h-lg` 40px;
  - `--z-menu` 30, `--z-popover` 40, `--z-dialog` 50, `--z-toast` 60;
  - `--disabled-opacity` 0.45.

  All existing token names keep working.

- [ ] **Step 1: Write the failing test `tokens.test.ts`**

  - **Parsing:** read `tokens.css` with `fs.readFileSync(new URL("./tokens.css", import.meta.url))`. Resolve `var(--x)` one level for plain hex values, and alpha-blend `color-mix(in oklab, A p%, B)` approximately in sRGB, which is close enough for a threshold test. The parser handles only hex and `var()`; skip a token whose value is neither.
  - **Tests:**
    - `test("Booth values")`: asserts each value in the Global Constraints table, case-insensitive.
    - `test("text pairs pass AA")`: `ratio(text, bg) >= 4.5`, `ratio(text-muted, surface-2) >= 4.5`, `ratio(accent-ink, accent) >= 4.5`, `ratio(danger, surface) >= 4.5`.
    - `test("status text on its 16% tint passes AA")`: each of ok, review, manual, offline and failed blended 16% over `--surface` gives ratio ≥ 4.5.
    - `test("camera colours read on surface")`: each `--cam-1..6` against `--surface` gives ratio ≥ 3.
    - `test("review and manual are told apart from accent")`: the hue of `--st-review` and of `--st-manual` each differ from `--accent` by ≥ 25° in HSL.
    - `test("no network URLs")`: `tokens.css`, `fonts.css` and `app.css` contain no `http://` or `https://`.

- [ ] **Step 2: Run it**

  Run: `cd ui && npx vitest run src/styles/tokens.test.ts`. Expected: FAIL on "Booth values".

- [ ] **Step 3: Update `tokens.css` and add the fonts**

  - Set every Global Constraints value.
  - Pick `--st-manual` and `--st-offline` to satisfy the tests. Suggested: manual `#FF8A4C` if it clears the 25° hue rule, otherwise a red-orange like `#FF7A59`; offline `#A1A1A8`.
  - Swap `--cam-6` to a hue clear of amber and yellow (suggested `#6FD3E8`). Keep `--cam-1..5`.
  - Update the `--hatch-*` and `--selected-bg` mixes so they use tokens only.
  - Copy `Inter-Regular/Medium/SemiBold/Bold.woff2` from `/Users/aaronwickham/Documents/GitHub/commerce/commerce-central/commerce-central-client/node_modules/typeface-inter/Inter Web/`, and `LICENSE.txt` from its parent folder, renamed `LICENSE-Inter.txt`.
  - `fonts.css`: four `@font-face` rules, `font-display: swap`, `src: url("../assets/fonts/Inter-….woff2") format("woff2")`.
  - Import `./styles/fonts.css` first in `main.tsx`.

- [ ] **Step 4: Run the token test, then the whole suite and the build**

  Run: `cd ui && npx vitest run && npx tsc -b && npm run build`. Expected: all PASS.

  Screen tests do not assert colours. If any fails, it is asserting a token value; update it to the new value.

- [ ] **Step 5: Commit**: `git commit -m "Design system: Booth tokens, Inter bundled, contrast test"`

### Task 2: Logo in the app, favicon, brand files

**Files:**
- Create: `ui/src/ui/Logo.tsx`, `ui/src/ui/Logo.test.tsx`, `ui/public/brand/*`, `docs/brand/*`
- Modify: `ui/index.html`, `ui/src/shell/AppFrame.tsx`, `.gitignore`

**Interfaces:**
- Produces: `Logo({ variant = "lockup", height = 22 }: { variant?: "lockup" | "mark"; height?: number })`. It renders an inline `<svg role="img" aria-label="BoothSync">` with the mark in `var(--accent)` and the wordmark in `var(--text)`.

- [ ] **Step 1: Failing test**

  `Logo.test.tsx`:
  - `getByRole("img", { name: "BoothSync" })` exists.
  - Its `height` attribute is `"22"`.
  - The mark paths use `fill="var(--accent)"`.
  - With `variant="mark"` there is one `<g>` of paths and no wordmark group.

- [ ] **Step 2: Run, expect FAIL**: `npx vitest run src/ui/Logo.test.tsx`.

- [ ] **Step 3: Implement**

  - **Logo paths:** copy the path data from `.design-steward/2026-11-17-ds-audit/logo/kit/lockup-horizontal-amber-on-black.svg` (main checkout). Keep its viewBox, drop the background rect, and replace the fills with the `var()` values.
  - **Brand link:** in `AppFrame.tsx`, the brand `Link` keeps its accessible name "BoothSync". It renders `<Logo />`, and the visible text "BoothSync" is removed because the SVG carries the name.
  - **Files:** copy into `ui/public/brand/`: `favicon.svg`, `favicon.ico`, `favicon-16/32/48.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `maskable-512.png`, `site.webmanifest`, `boothsync-app-icon.svg`. Rewrite the manifest's icon paths to `/brand/…`.
  - **`index.html`:** add the `<link>` lines from `kit/head-snippet.html` with `/brand/` paths, plus `<meta name="theme-color" content="#070708">`.
  - **`docs/brand/`:** copy `kit/*.svg`, `USAGE.md` and `logo/kit.py`. Change `kit.py`'s `FONT` constant to a note that the outlines are already in the SVGs.
  - **`.gitignore`:** add `.design-steward/`.

- [ ] **Step 4: Run the full UI suite**

  `cd ui && npx vitest run && npx tsc -b && npm run build`. Expected: PASS. Also check that `ui/dist/brand/favicon.svg` exists.

  The shell tests find the brand link by name "BoothSync", and the name is kept.

- [ ] **Step 5: Commit**: `"Brand: Offset Cut logo in the app bar, favicon set, brand masters"`

### Task 3: Control primitives: Button, Field, Segmented, Switch, Slider

**Files:**
- Create: `ui/src/ui/{Button,Field,Segmented,Switch,Slider}.tsx`, a test beside each, `ui/src/ui/index.ts`, `ui/src/styles/ui.css` (start it here)
- Modify: `ui/src/main.tsx` (import `ui.css` after `app.css`)

**Interfaces:**

Button:
- `Button(props: ButtonHTMLAttributes & { variant?: "primary" | "secondary" | "ghost" | "danger"; size?: "sm" | "md" | "lg"; busy?: boolean; busyLabel?: string })`
- Renders `<button type="button">` with class `btn` plus the variant and size. Secondary is the default, matching today's `.btn`.
- `busy` disables it and shows `busyLabel`.

IconButton:
- `IconButton(props: ButtonHTMLAttributes & { label: string; variant?: "ghost" | "secondary" })`
- Requires `label`, which becomes `aria-label`. Class `btn ghost icon-btn`.

Field:
- `Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: ReactNode; children: (ids: { id: string; describedBy?: string }) => ReactNode })`
- Renders a `<label htmlFor>` above, hint and error below, and wires `aria-describedby`. The error has `role="alert"` and class `field-error`.

Segmented:
- `Segmented<T>({ label, options, value, onChange, disabled, describedBy, size? })`
- Moved from `EditControls.tsx` with the same props and behaviour (radiogroup, roving tabindex, arrow keys, commit on change). `RadioOption<T>` is exported from here.
- Buttons get class `btn ghost` per DESIGN; checked shows on `--surface-3`.

Switch:
- `Switch({ label, checked, onChange, disabled, describedBy })`
- Moved from `EffectsSection.tsx` unchanged; disabled uses `cursor: not-allowed`.

Slider:
- `Slider({ label, value, min, max, step, onChange, onCommit, disabled, describedBy, valueText?, withNumber? })`
- A labelled `<input type="range">`. `withNumber` adds a numeric `<input type="number">` named "{label} value". `onCommit` fires on pointer up and on Enter.

Steps:
- [ ] **Step 1: Failing tests**, one file per component:
  - Button: renders the variant class; `busy` sets disabled and shows `busyLabel`.
  - IconButton: name equals `label`.
  - Field: `getByLabelText(label)` finds the input; the error is announced and linked by `aria-describedby`.
  - Segmented: ArrowRight moves the checked option and focus.
  - Switch: click toggles `aria-checked`.
  - Slider: Enter calls `onCommit`; the number input exists only with `withNumber`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement the components and their styles in `ui.css`**
  - Heights: `--ctl-h` 32px for md, 28px for sm, `--btn-h-lg` 40px for lg.
  - Radius `--r-sm`.
  - States: hover, focus-visible, active and disabled per DESIGN States.
- [ ] **Step 4: Point the old exports at the new components**
  - `EditControls.tsx`: `export { Segmented } from "../ui/Segmented"` and `export type { RadioOption } from "../ui/Segmented"`.
  - `EffectsSection.tsx`: `export { Switch } from "../ui/Switch"`. Delete the old bodies.
  - Run `cd ui && npx vitest run && npx tsc -b`. Expected: PASS.
- [ ] **Step 5: Commit**: `"Design system: Button, Field, Segmented, Switch, Slider primitives"`

### Task 4: Overlay primitives: Menu, Popover, Dialog, Toast, one Esc stack

**Files:**
- Create: `ui/src/ui/{layers.ts,Menu.tsx,Popover.tsx,Dialog.tsx,Toast.tsx}` with tests

**Interfaces:**

layers.ts:
- `useLayer(open: boolean, onClose: () => void): void`
- It pushes onto a module-level stack. One capture-phase `window` keydown listener closes only the top layer on Escape and calls `stopImmediatePropagation`.
- `topLayerOpen(): boolean` lets screens ask whether a layer is open. It replaces `modalOpen()` checks where they exist, and `lib/shortcuts.ts#modalOpen` keeps working.

Menu:
- `MenuItem = { label: string; onSelect?: () => void; disabled?: boolean; hint?: string; danger?: boolean; submenu?: MenuItem[]; checked?: boolean }`
- `MenuButton({ label, items, trigger?, align? })`: an icon or text trigger with `aria-haspopup="menu"` and `aria-expanded`. The menu has `role="menu"` with an `aria-label`, and items are `role="menuitem"` buttons.
- `ContextMenu({ x, y, items, label, onClose })`: positioned at the pointer and kept inside the viewport.
- Both:
  - Arrow up and down, Home, End and type-ahead move between enabled items, in a capture listener with `stopImmediatePropagation`.
  - Enter or Space activates an item.
  - Esc or an outside click closes it, and focus returns to the trigger.
  - A `submenu` item ("Camera ▸") replaces the list in place, as `ShotInspector` and `TimelineScreen` do today, with a Back item first.
  - `hint` renders under the item as muted text, matching today's `.menu-note` and "Unlock it to re-roll." lines.

Popover:
- `Popover({ anchorRef, open, onClose, label, children })`: a non-modal `role="dialog"`.
- It closes on Esc (through the layer stack), on an outside mousedown, and on route change (`useLocation`).

Dialog:
- `Dialog({ title, onClose, children, actions, describedBy?, dismissible = true, initialFocus? })`
- Built on `useDialogFocus`: `role="dialog"`, `aria-modal`, `aria-labelledby`.
- The body is wrapped in `.dialog-body` (`overflow-y: auto`, `max-height: calc(100dvh - 30vh)`), and the actions row sits outside the body.
- A scrim mousedown or Esc closes it only when `dismissible`.

ConfirmDialog:
- `ConfirmDialog` (existing props unchanged) is re-implemented on `Dialog`, with focus starting on Cancel.

Toast:
- `ToastProvider` wraps `App`.
- `useToast(): (msg: string, opts?: { action?: { label: string; onClick: () => void }; ms?: number }) => void`
- Toasts render in a `role="status"` `aria-live="polite"` region at the bottom centre. The default is 5000 ms, and hovering pauses it.

Steps:
- [ ] **Step 1: Failing tests**
  - Menu:
    - "arrow keys inside an open menu do not reach a window keydown listener": add a bubbling `window` keydown spy, press ArrowDown in the open menu, and the spy is not called;
    - "type-ahead jumps to the first item starting with the letter";
    - "focus returns to the trigger" after Esc;
    - "a submenu item swaps the list and Back returns".
  - Layers: "Esc closes the topmost layer only" (a Menu inside a Dialog: the first Esc leaves the dialog in the document, the second removes it).
  - Popover: closes on an outside mousedown and on navigation (render in a `MemoryRouter` and navigate).
  - Dialog: "a dialog taller than the viewport scrolls its body and keeps its actions visible" (the body has class `dialog-body`; the actions are not inside it); a scrim click closes it only when `dismissible`.
  - Toast: the message appears in the live region; the action button calls back; the toast leaves after `ms` with fake timers.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement and style**
  - Styles go in `ui.css`: `--shadow-pop` for menu, popover and dialog; `--r-md`; z-index tokens.
  - Run the full suite. The existing `ConfirmDialog` users (9 files) must pass unchanged.
- [ ] **Step 4: Commit**: `"Design system: Menu, Popover, Dialog, Toast on one Esc stack"`

### Task 5: Feedback, layout and guidance primitives

**Files:**
- Create: `ui/src/ui/{Notice,Badge,Progress,Skeleton,EmptyState,KeyHint,Panel,Tabs,NextStepStrip,Ladder,StepTrail,InfoTip,Tour}.tsx` with tests

**Interfaces:**

Feedback:
- `Notice({ tone: "info" | "warning" | "error"; children; action?: { label; onClick } })` uses classes `notice` and `notice error`, as today.
- `Badge({ tone: "ok" | "review" | "manual" | "offline" | "running" | "failed"; children })` renders `.badge.{tone}`.
- `Progress({ label, value /* 0–1 or null */, message?, failed? })` renders a `role="progressbar"` named `label`. `JobProgress` is re-implemented on it later.
- `Skeleton({ width?, height? })`
- `EmptyState({ title?, children, action? })`
- `KeyHint({ keys: string })` renders a `<kbd>`.

Layout:
- `Panel({ title?, actions?, children, label? })`: a `section` with an `aria-label`, `.panel`, and an optional `.panel-head`.
- `Disclosure({ title, summary?, defaultOpen?, children })`: a button with `aria-expanded`, the title, a muted summary and a ›/⌄ glyph.
- `Tabs({ label, tabs: { id; label; ariaLabel?; count? }[], value, onChange, storageKey? })`: `role="tablist"` with arrow keys, matching today's `.panel-tabs` behaviour in `EditControls.tsx:308-339` including the `localStorage` key format.

Navigation and guidance:
- `NextStepStrip({ title, children, action?: ReactNode, secondary?: ReactNode })`: `role="region"` named "Next step".
- `Ladder({ levels: { id; label }[], current, onSelect })`:
  - a `nav` named "Editing level", with a pill button per level and › separators;
  - the current level has `aria-current="true"` and amber pill styling.
- `StepTrail({ steps: { id; label; state: "done" | "current" | "next"; href }[] })`:
  - a `nav` named "Project steps", with a `Link` per step;
  - `aria-current="page"` on the current one;
  - done steps show ✓ and their name says ", done".
- `InfoTip({ label, children })`: a 24px (`--hit-min`) ⓘ button named "About {label}" that opens a Popover.
- `Tour({ id, steps: { target: string /* CSS selector */; title; body }[], open?, onClose })`:
  - A card anchored next to the target, with "1 of n", Skip tour and Next/Done.
  - It never blocks clicks elsewhere.
  - The seen-state lives in `localStorage` key `boothsync:tour:{id}`, with every access wrapped in try/catch.
  - `useTour(id)` returns `{ open, start }` and auto-opens once when unseen.

Steps:
- [ ] **Step 1: Failing tests**
  - Tabs: ArrowRight changes the tab and persists to `storageKey`.
  - Ladder: clicking a level calls `onSelect`; the current one has `aria-current`.
  - StepTrail: a done step's name ends with ", done"; the current one has `aria-current="page"`.
  - Disclosure: toggles `aria-expanded` and shows the children.
  - InfoTip: opens on click and Esc closes it.
  - Tour:
    - auto-opens when unseen;
    - Skip sets `boothsync:tour:{id}` and closes;
    - it does not open again on remount;
    - when `localStorage.getItem` throws, it still renders and closes (stub it to throw).
  - Progress: `aria-valuenow`.
  - Notice: the action button calls back.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement and style in `ui.css`.** Then run the full suite.
- [ ] **Step 4: Commit**: `"Design system: feedback, layout and guidance primitives"`

### Task 6: Move menus and dialogs to the primitives

**Files:**
- Modify:
  - `ui/src/components/SongMapActions.tsx` (`ContextMenu`, `PanelMenu` and `MenuButtons` become thin wrappers over `ui/Menu`, keeping their props and labels);
  - `ui/src/components/SongMap.tsx:640-690` (the head ⋯);
  - `ui/src/components/ShotInspector.tsx:60-120` (the Camera menu);
  - `ui/src/components/CameraCard.tsx:260-290` (the camera ⋯);
  - `ui/src/screens/TimelineScreen.tsx` (the shot context menu and the "Camera ▸" submenu use the Menu `submenu`);
  - `ui/src/shell/ShortcutSheet.tsx` (uses `Dialog`; the table stays);
  - `ui/src/screens/ProjectsHome.tsx:240-300` (the New project dialog uses `Dialog` with `dismissible` false while the form has typed input, true when empty);
  - `ui/src/shell/JobsButton.tsx` (the jobs popover uses `Popover`, so it now closes on an outside click and on route change).

**Interfaces:**
- Consumes: Task 4's `MenuButton`, `ContextMenu`, `MenuItem`, `Dialog`, `Popover`.
- Produces: no new exports. Menu names, item labels, hints and disabled reasons stay as they are.

Steps:
- [ ] **Step 1: Add the new behaviours to the existing tests (failing)**
  - `shell.test.tsx`:
    - "jobs popover closes on an outside click";
    - "jobs popover closes when the route changes".
  - `ImportScreen.test.tsx`: "camera ⋯ menu moves with arrow keys".
  - `SongMap.test.tsx`: "song map ⋯ menu moves with arrow keys".
  - The shortcut sheet: "keeps Close visible": the `Close` button is not inside `.dialog-body`.
- [ ] **Step 2: Run, expect those to FAIL.**
- [ ] **Step 3: Swap each call site.** Delete the replaced local handlers, keeping roles, names and labels. Run the full suite after each file.
- [ ] **Step 4: Run** `cd ui && npx vitest run && npx tsc -b && npm run build`. Expected: PASS.
- [ ] **Step 5: Commit**: `"Menus, dialogs and the jobs popover use the shared primitives"`

### Task 7: Move segmented controls and tabs; settle the CSS conflicts

**Files:**
- Modify:
  - `ui/src/components/Transport.tsx:105-130` (the video view uses `Segmented`);
  - `ui/src/components/SyncInspector.tsx:630-650` (the two `role="group"` toggle rows become `Segmented`. Keep their group labels "Show" and "Time span" as the radiogroup labels, and update the 2–3 assertions in `SyncReview.test.tsx` that query `getByRole("group", …)` to `getByRole("radiogroup", …)`);
  - `ui/src/components/EditControls.tsx:300-340` (the panel tabs use `Tabs` with the same `storageKey`);
  - `ui/src/styles/app.css`.

**CSS conflicts to settle** (from `canon-report.md`):
- Remove the duplicate `.inspector`, `.tile-box .slate` and `.shot.locked::after` rules, keeping the later effective ones.
- Add the missing rules:
  - `.shot.no-footage` (hatch `--hatch-offline`);
  - `.shot.held-unsure` (`--hatch-unsure`);
  - `.tile.on-air` (`--accent` border).
- Replace the two hardcoded selected mixes (`app.css:166`, `app.css:250`) with `--selected-bg`.
- `.strip-hit` radius `50%` becomes `var(--r-pill)`.
- Input fill is `--bg`, and DESIGN.md is updated to match.
- Menus may have `--shadow-pop`, and DESIGN.md says so.
- The `white` in the hover mixes (`app.css:38`, `:180`) becomes `var(--text)`.
- Replace literal z-index values with the z tokens.
- Replace the literal `0.45` with `var(--disabled-opacity)`.
- Bump radii to `--r-sm` and `--r-md`.
- The running status no longer uses accent.

Steps:
- [ ] **Step 1: Failing test**
  - In `tokens.test.ts`, add "app.css uses no literal colours, z-indexes or 0.45": no `#hex`, `rgb(`, `white` or `black` outside `var()`/`color-mix` arguments; no `z-index: <number>`; no `opacity: 0.45`.
  - Allow-list `--fx-flash` usage.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Swap the components and edit `app.css`.** Run the full suite after each file.
- [ ] **Step 4: Run** the UI suite, `tsc` and the build. Expected: PASS.
- [ ] **Step 5: Commit**: `"Segmented and tabs use primitives; CSS conflicts settled"`

### Task 8: The `/_design` showcase

**Files:**
- Create: `ui/src/screens/DesignShowcase.tsx`, `ui/src/screens/DesignShowcase.test.tsx`
- Modify: `ui/src/App.tsx`

**Interfaces:**
- Consumes: every export of `ui/src/ui/index.ts`.

The page has one section per primitive. Each shows every variant and state: default, hover is not forced, focus via an `autoFocus` example, disabled with a reason, busy, error and empty where they apply. It also has a token swatch table (name, value, sample) and the logo at 22px and 64px.

Route: `/_design`, registered only when `import.meta.env.DEV`.

Steps:
- [ ] **Step 1: Failing test**: rendering `<App>` at `/_design` shows the heading "Design system" and at least one element per primitive (by role or name).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Check that `npm run build` output does not contain the string "Design system". The route is tree-shaken because `import.meta.env.DEV` is false in production: grep `ui/dist/assets/*.js`.
- [ ] **Step 4: Commit**: `"Design system showcase at /_design (dev only)"`

### Task 9: `DESIGN.md` rewritten around the system

**Files:**
- Modify: `DESIGN.md`, `docs/superpowers/specs/2026-11-16-boothsync-ui-phase1-ux.md`

**Content** (keep each section short; lists, not long paragraphs):

1. **Character**: Booth: true black, amber, rounded, calm.
2. **Brand**: the logo, its files and the `docs/brand/USAGE.md` link.
3. **Colour**: every token, its value, its role and its measured ratio (copy the numbers from the Task 1 test output). Include the accent rule from Global Constraints.
4. **Type**: Inter, the scale and the weights.
5. **Space, size, shape**: spacing, control and row sizes, radii, z tokens.
6. **States**
7. **Motion**
8. **Components**: one entry per primitive: purpose, variants, states, keyboard, ARIA, and when to use it versus its sibling.
9. **Patterns**:
   - NextStepStrip, one side panel, the editing Ladder, Disclosure for advanced controls;
   - Tour;
   - Toast vs Notice vs Dialog;
   - empty/loading/error.
10. **Voice**: today's rules plus the new terms from the spec §7, marked "applies from the phase that rebuilds each screen".
11. **Screen sizes**: the Timeline, Sync and Import sizes, kept from today.

Keep every product term and status label that exists today. Delete text that described removed classes.

Add this line to the top of the Phase 1 UX spec: "Superseded for the design system by DESIGN.md (2026-11-17 redesign); kept for history."

Steps:
- [ ] **Step 1: Write it**, checking each class and token named in DESIGN.md exists:

  ```bash
  grep -o '`\.[a-z-]*`' DESIGN.md | sort -u
  ```

  Each class must be found in `ui/src/styles/*.css`. Each `--token` must be in `tokens.css`.
- [ ] **Step 2: Commit**: `"DESIGN.md: the BoothSync design system (Booth)"`

### Task 10: Verify in the running app, then open the PR

- [ ] **Step 1: Run the full suites**
  - `cd ui && npx vitest run && npx tsc -b && npm run build`
  - `cd engine && uv run pytest -q`

  Expected: all PASS. Record the counts.
- [ ] **Step 2: Start this worktree's engine on a spare port**

  ```bash
  cd engine && BOOTHSYNC_PORT=8766 BOOTHSYNC_NO_OPEN=1 ../scripts/start.sh
  ```

  It reads `~/.boothsync`. Open projects; change nothing.
- [ ] **Step 3: Check every screen and overlay**

  Open each at 1440x900 in the browser pane:
  - Projects; the New project dialog;
  - Import #012; Sync review #012;
  - Timeline #012: Program and Cameras, a shot selected, the right-click menu with Camera ▸, the ⋯ menus, the `?` sheet (it scrolls), the jobs popover (it closes on an outside click);
  - `/_design` on the Vite dev server (`cd ui && npm run dev`, then `http://127.0.0.1:5173/_design`). The showcase needs no engine.

  Screenshot each. Confirm:
  - nothing overlaps or is cut off;
  - text is readable;
  - amber appears only where the accent rule allows;
  - the logo shows in the app bar and the favicon in the tab.
- [ ] **Step 4: Fix what fails** (each fix with a test where behaviour changed), then re-run Step 1.
- [ ] **Step 5: Push and open the PR**

  ```bash
  git push -u origin redesign/design-system
  ```

  `gh pr create` with:
  - the title "Redesign Phase 1: design system and brand (Booth look, Offset Cut logo)";
  - a body with what changed, the screenshots' takeaways, the test counts, and what's next (Phase 2: shell, Projects, Import).

  End the body with the attribution line from the session's reminder.
