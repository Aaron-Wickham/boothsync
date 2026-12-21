# BoothSync logo: usage

**The idea:** three camera lanes, offset before the slash and lined up after it. That's what BoothSync does to a
multicam set. The slash is Synced Up's: BoothSync is by synced/up.

Every file here, the app's icons and the in-app logo are drawn by `kit.py` from one set of measurements:
`python3 docs/brand/kit.py` (needs `pip install fonttools cairosvg pillow`).

## Files
| Use | File |
|---|---|
| Mac app icon | `app-icon.svg` (the Mac icon grid: an 824 tile, 100 around it). `kit.py` writes `desktop/build/icon.icns` and `icon.png`; `npm run art` on a Mac renders them again with Chromium |
| App bar, website header | the mark and the word in the text colour (`ui/src/ui/Logo.tsx`, `logoPaths.ts`) |
| Light backgrounds | `lockup-horizontal-black.svg`, `wordmark-black.svg`, `symbol-black.svg` |
| Dark backgrounds, photos, footage | `lockup-horizontal-white.svg`, `wordmark-white.svg`, `symbol-white.svg` |
| A badge with its own background | `lockup-horizontal-on-black.svg` |
| Square: splash, social | `lockup-stacked-black.svg`, `lockup-stacked-on-black.svg` |
| With "BY SYNCED/UP" | `wordmark-by-synced-up-black.svg`, `wordmark-by-synced-up-white.svg`, and both stacked lockups |
| Browser icons, manifest | `ui/public/brand/` (`favicon.svg`, `favicon.ico`, `favicon-16/32/48.png`, `apple-touch-icon.png`, `icon-192/512.png`, `maskable-512.png`, `site.webmanifest`) |
| Link previews (GitHub social preview, 1280×640) | `social-preview.png` |

## Colour
Black and white only, as Synced Up's guide has it: the footage is the colour.
- **Black** `#111111`: the icon's tile, the logo on light backgrounds.
- **White** `#FFFFFF`: the mark on the tile, the logo on dark.
- **Mid grey** `#5E5E5E`: "BY SYNCED/UP" on light (`#BDBDBD` on dark).

## Type
- **Geist Medium** for booth/sync, tracked in by 3% (`fonts/`, SIL Open Font License).
- **Geist Mono** for BY SYNCED/UP, spaced out.
Both are outlined to paths: no font is needed to show the logo.

## Rules
- **Clear space:** at least one lane's height on every side.
- **Minimum size:** the icon holds up to 16 px; the horizontal lockup 22 px tall, the size the app bar uses.
- **Don't:**
  - recolour it, add a colour accent, or put it on a busy background without its tile;
  - mirror it (the lanes line up on the right, after the slash);
  - move the lanes: the left ones are offset on purpose, the right ones always line up;
  - stretch, outline or add effects.
