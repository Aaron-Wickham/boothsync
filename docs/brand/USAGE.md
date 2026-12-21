# BoothSync logo: usage

**The idea:** one frame, one cut; the right half drops a beat. It's a cut landing on the drop.

## Files
| Use | File |
|---|---|
| App bar, website header (dark) | `lockup-horizontal-amber-on-black.svg` (amber mark, off-white word) |
| Dark pages with their own background (README on GitHub, dark mode) | `lockup-horizontal-amber.svg` (the same, no background) |
| Light backgrounds | `lockup-horizontal-black.svg`, `multicut-black.svg` |
| On photos / reversed | `lockup-horizontal-white.svg`, `multicut-white.svg` |
| Square / splash | `lockup-stacked-amber-on-black.svg`, `lockup-stacked-black.svg` |
| Mark only | `symbol-amber.svg`, `symbol-black.svg`, `symbol-white.svg` |
| 16–32 px (favicon, tiny UI) | `symbol-small-amber.svg`: wider cut and bigger step, so both survive at small sizes |
| Mac app icon | `app-icon.svg` (on the Mac icon grid, a soft top light, a hairline edge), `app-icon-small.svg` for 16 and 32 px; `desktop/scripts/make-art.js` (`npm run art`) renders `desktop/build/icon.icns` from them |
| Browser icons, manifest | Live in `ui/public/brand/` (`favicon.svg`, `favicon.ico`, `favicon-16/32/48.png`, `apple-touch-icon.png`, `icon-192/512.png`, `maskable-512.png`, `site.webmanifest`); linked from `ui/index.html` |
| Word only | `wordmark-black.svg`, `wordmark-white.svg` (off-white, on dark) |
| Link previews (GitHub social preview, 1280×640) | `social-preview.png`, drawn from `social-preview.html` by `npm run art` |

## Colour
- **Amber** `#FFB23E` (RGB 255 178 62): the mark, and the app's one accent colour.
- **Booth black** `#070708`: the background the mark lives on.
- **Off-white** `#F2F2F0`: the wordmark on dark.
- Amber on white is only 1.9:1 contrast, so on light backgrounds use the black version.

## Rules
- **Clear space:** keep at least the height of the cut's step (1/8 of the symbol's height) clear on every side.
- **Minimum size:** symbol alone 16 px (use the small cut below 32 px); horizontal lockup 22 px tall (about 75 px wide), the size the app bar uses. In the lockup the mark keeps its regular cut.
- **Don't:**
  - rotate or mirror the mark (the drop always steps down to the right);
  - close the cut, or change the size of its step;
  - add outlines, shadows or gradients;
  - set the wordmark in another font;
  - put amber on a busy photo.

## Type
The wordmark is Inter Bold 3.18 (SIL Open Font License 1.1: free for logo use), outlined to paths. No font is needed to display it.

## Before a public launch
Get a professional trademark search. This kit is not a clearance.
