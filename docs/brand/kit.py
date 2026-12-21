"""BoothSync logo kit: the "lanes in sync" mark, the booth/sync wordmark, lockups and every icon size.

The mark: three camera lanes, offset before the slash and lined up after it. That's what BoothSync does.
Black and white only, like Synced Up Media's brand ("the footage is the colour").

Writes the files in place: docs/brand/*.svg, ui/public/brand/*, site/{favicon.svg,icon.svg,icon.png},
desktop/build/{icon.icns,icon.png}. Run from the repo root:
    python3 docs/brand/kit.py        (needs: pip install fonttools cairosvg pillow)
Wordmark: Geist Medium, Geist Mono for "BY SYNCED/UP" (SIL OFL 1.1, fonts/), outlined to paths here: no font
is needed to show the logo.
"""
import io
import math
import os

import cairosvg
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, "..", ".."))
INK, WHITE, GRAY = "#111111", "#FFFFFF", "#5E5E5E"  # Synced Up's black, white and mid grey

# ---- the mark, in units of the icon's body (0..1) -------------------------------------------------------
M = 0.17                       # side margin, both sides
LANE_H, GAP = 0.092, 0.078     # lane thickness and the space between lanes
STARTS = (0.24, 0.17, 0.26)    # where each lane starts before the slash: out of sync
SLANT = 0.11                   # how far the slash leans (x across its height)
OVER = 0.065                   # slash past the lanes, above and below
SW, CLEAR = 0.052, 0.05        # slash width, and the gap each side of it
BLOCK = 3 * LANE_H + 2 * GAP
TOP = (1 - BLOCK) / 2          # centred
SY0, SY1 = TOP - OVER, TOP + BLOCK + OVER
SX0, SX1 = 0.5 + SLANT / 2, 0.5 - SLANT / 2


def f(v):
    return f"{v:.2f}".rstrip("0").rstrip(".")


def capsule(x0, y0, x1, y1, r):
    """A rounded bar from (x0,y0) to (x1,y1), radius r, as one path."""
    a = math.atan2(y1 - y0, x1 - x0)
    nx, ny = -math.sin(a) * r, math.cos(a) * r
    return (f"M{f(x0+nx)},{f(y0+ny)} L{f(x1+nx)},{f(y1+ny)} A{f(r)},{f(r)} 0 0 0 {f(x1-nx)},{f(y1-ny)} "
            f"L{f(x0-nx)},{f(y0-ny)} A{f(r)},{f(r)} 0 0 0 {f(x0+nx)},{f(y0+ny)} Z")


def mark_paths(ox, oy, b):
    """The mark's paths, its body `b` units wide at (ox, oy)."""
    def slash_x(yy):
        return SX0 + (SX1 - SX0) * (yy - SY0) / (SY1 - SY0)
    out = []
    for i, st in enumerate(STARTS):
        ly = TOP + i * (LANE_H + GAP)
        sx = slash_x(ly + LANE_H / 2)
        cy = oy + b * (ly + LANE_H / 2)
        r = b * LANE_H / 2
        out.append(capsule(ox + b * st + r, cy, ox + b * (sx - SW / 2 - CLEAR) - r, cy, r))
        out.append(capsule(ox + b * (sx + SW / 2 + CLEAR) + r, cy, ox + b * (1 - M) - r, cy, r))
    out.append(capsule(ox + b * SX0, oy + b * SY0, ox + b * SX1, oy + b * SY1, b * SW / 2))
    return out


# the mark's own box, in body units: x M..1-M, y SY0-SW/2..SY1+SW/2
MX0, MX1 = M, 1 - M
MY0, MY1 = SY0 - SW / 2, SY1 + SW / 2


def svg(w, h, body, view=None, title="BoothSync"):
    vb = view or f"0 0 {f(w)} {f(h)}"
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{f(w)}" height="{f(h)}" viewBox="{vb}" role="img" '
            f'aria-label="{title}"><title>{title}</title>{body}</svg>\n')


def group(paths, fill):
    return f'<g fill="{fill}">' + "".join(f'<path d="{d}"/>' for d in paths) + "</g>"


def app_icon(size=1024, bg=INK, fg=WHITE, full_bleed=False):
    """The Mac app icon: on the 1024 grid the tile is 824 with 100 around it and a 185 corner."""
    if full_bleed:  # maskable / apple-touch: the platform rounds it; the mark stays in the safe zone
        b = size * 0.8
        o = (size - b) / 2
        tile = f'<rect width="{size}" height="{size}" fill="{bg}"/>'
        return svg(size, size, tile + group(mark_paths(o, o, b), fg))
    m = size * 100 / 1024
    b = size - 2 * m
    tile = f'<rect x="{f(m)}" y="{f(m)}" width="{f(b)}" height="{f(b)}" rx="{f(b*0.225)}" fill="{bg}"/>'
    return svg(size, size, tile + group(mark_paths(m, m, b), fg))


def symbol(fill):
    """The mark alone, cropped to itself plus clear space of one lane's height."""
    b = 256
    pad = b * LANE_H
    x, y = b * MX0 - pad, b * MY0 - pad
    w, h = b * (MX1 - MX0) + 2 * pad, b * (MY1 - MY0) + 2 * pad
    return svg(w, h, group(mark_paths(0, 0, b), fill), view=f"{f(x)} {f(y)} {f(w)} {f(h)}")


# ---- the wordmark ------------------------------------------------------------------------------------
def outline(text, font_file, size, tracking=0.0):
    """`text` as paths at `size` (cap-free baseline at 0), and its advance width."""
    font = TTFont(os.path.join(HERE, "fonts", font_file))
    gs, cmap, hmtx = font.getGlyphSet(), font.getBestCmap(), font["hmtx"]
    scale = size / font["head"].unitsPerEm
    x, paths = 0.0, []
    for ch in text:
        name = cmap[ord(ch)]
        pen = SVGPathPen(gs)
        gs[name].draw(TransformPen(pen, (scale, 0, 0, -scale, x, 0)))
        if pen.getCommands():
            paths.append(pen.getCommands())
        x += hmtx[name][0] * scale + tracking * size
    return paths, x - tracking * size


WORD, WORD_W = outline("booth/sync", "Geist-Medium.ttf", 100, tracking=-0.03)
SUB, SUB_W = outline("BY SYNCED/UP", "GeistMono-Regular.ttf", 17, tracking=0.36)
ASC = 74  # Geist's lowercase ascender at 100 (b, h, t): the wordmark's top above its baseline
DESC = 22  # y's descender


def place(paths, dx, dy):
    return f'<g transform="translate({f(dx)},{f(dy)})">' + "".join(f'<path d="{d}"/>' for d in paths) + "</g>"


def wordmark(fill, sub=False, sub_fill=None):
    pad = 8
    h = ASC + DESC + (28 if sub else 0) + 2 * pad
    body = f'<g fill="{fill}">{place(WORD, pad, pad + ASC)}</g>'
    if sub:
        body += f'<g fill="{sub_fill or fill}">{place(SUB, pad + (WORD_W - SUB_W) / 2, pad + ASC + DESC + 20)}</g>'
    return svg(WORD_W + 2 * pad, h, body)


def lockup_horizontal(mark_fill, word_fill, bg=None):
    """Mark, then booth/sync, on the word's x-height line. The app bar uses this at 22 px tall."""
    b = 256
    mh = b * (MY1 - MY0)                 # the mark's height
    k = ASC / mh                         # mark as tall as the word's ascender: top of b to the baseline
    mark = group(mark_paths(0, 0, b), mark_fill)
    gap = 30
    mw = b * (MX1 - MX0) * k
    w = mw + gap + WORD_W
    h = ASC + DESC
    body = (f'<g transform="translate({f(-b*MX0*k)},{f(-b*MY0*k)}) scale({f(k)})">{mark}</g>'
            f'<g fill="{word_fill}">{place(WORD, mw + gap, ASC)}</g>')
    pad = 12
    if bg:
        body = f'<rect x="{-pad}" y="{-pad}" width="{f(w+2*pad)}" height="{f(h+2*pad)}" rx="16" fill="{bg}"/>' + body
    return svg(w + 2 * pad, h + 2 * pad, body, view=f"{-pad} {-pad} {f(w+2*pad)} {f(h+2*pad)}")


def lockup_stacked(fg, sub_fill, bg=None):
    """Square: the mark over booth/sync and BY SYNCED/UP, the group centred. Splash, social."""
    size = 512
    b = 260                                   # the mark's body
    mh = b * (MY1 - MY0)
    k = 0.70                                  # the word's scale
    gap1, gap2 = 44, 22                       # mark to word, word to the line under it
    sk = 1.25 * k                             # BY SYNCED/UP a touch bigger than the word's scale
    total = mh + gap1 + (ASC + DESC) * k + gap2 + 12 * sk
    top = (size - total) / 2
    mark = group(mark_paths((size - b) / 2, top - b * MY0, b), fg)
    wy = top + mh + gap1 + ASC * k
    word = (f'<g fill="{fg}" transform="translate({f((size-WORD_W*k)/2)},{f(wy)}) scale({k})">'
            + "".join(f'<path d="{d}"/>' for d in WORD) + "</g>")
    sy = wy + DESC * k + gap2 + 12 * sk
    sub = (f'<g fill="{sub_fill}" transform="translate({f((size-SUB_W*sk)/2)},{f(sy)}) scale({f(sk)})">'
           + "".join(f'<path d="{d}"/>' for d in SUB) + "</g>")
    back = f'<rect width="{size}" height="{size}" rx="56" fill="{bg}"/>' if bg else ""
    return svg(size, size, back + mark + word + sub)


# ---- writing ---------------------------------------------------------------------------------------
def write(rel, text):
    p = os.path.join(ROOT, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w") as fh:
        fh.write(text)
    return p


def png(svg_text, size):
    return Image.open(io.BytesIO(cairosvg.svg2png(bytestring=svg_text.encode(), output_width=size, output_height=size)))


def save_png(rel, svg_text, size):
    p = os.path.join(ROOT, rel)
    png(svg_text, size).save(p)


ICON = app_icon()
FULL = app_icon(full_bleed=True)

BRAND = "docs/brand/"
write(BRAND + "app-icon.svg", ICON)
write(BRAND + "symbol-black.svg", symbol(INK))
write(BRAND + "symbol-white.svg", symbol(WHITE))
write(BRAND + "wordmark-black.svg", wordmark(INK))
write(BRAND + "wordmark-white.svg", wordmark(WHITE))
write(BRAND + "wordmark-by-synced-up-black.svg", wordmark(INK, sub=True, sub_fill=GRAY))
write(BRAND + "wordmark-by-synced-up-white.svg", wordmark(WHITE, sub=True, sub_fill="#BDBDBD"))
write(BRAND + "lockup-horizontal-black.svg", lockup_horizontal(INK, INK))
write(BRAND + "lockup-horizontal-white.svg", lockup_horizontal(WHITE, WHITE))
write(BRAND + "lockup-horizontal-on-black.svg", lockup_horizontal(WHITE, WHITE, bg=INK))
write(BRAND + "lockup-stacked-black.svg", lockup_stacked(INK, GRAY))
write(BRAND + "lockup-stacked-on-black.svg", lockup_stacked(WHITE, "#BDBDBD", bg=INK))
write(BRAND + "favicon.svg", ICON)

UI = "ui/public/brand/"
write(UI + "favicon.svg", ICON)
write(UI + "lockup-horizontal-on-black.svg", lockup_horizontal(WHITE, WHITE, bg=INK))
for n in (16, 32, 48):
    save_png(UI + f"favicon-{n}.png", ICON, n)
png(ICON, 256).save(os.path.join(ROOT, UI + "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48)])
save_png(UI + "apple-touch-icon.png", FULL, 180)
save_png(UI + "icon-192.png", ICON, 192)
save_png(UI + "icon-512.png", ICON, 512)
save_png(UI + "maskable-512.png", FULL, 512)

write("site/favicon.svg", ICON)
write("site/icon.svg", ICON)
save_png("site/icon.png", ICON, 512)

# the Mac app icon
icns = os.path.join(ROOT, "desktop/build/icon.icns")
big = png(ICON, 1024)
big.save(icns, sizes=[(16, 16), (32, 32), (64, 64), (128, 128), (256, 256), (512, 512), (1024, 1024)])
big.save(os.path.join(ROOT, "desktop/build/icon.png"))
print("wrote docs/brand, ui/public/brand, site and desktop/build icons")

# the small-size icon file the art script reads for 16 and 32 px: the same mark holds up at those sizes
write(BRAND + "app-icon-small.svg", ICON)


def inline_symbol(height, fill, extra=""):
    """The mark for an inline <svg> in a page header: `height` px tall, width to match."""
    b = 256
    pad = b * LANE_H * 0.5
    x, y = b * MX0 - pad, b * MY0 - pad
    w, h = b * (MX1 - MX0) + 2 * pad, b * (MY1 - MY0) + 2 * pad
    width = height * w / h
    return (f'<svg width="{f(width)}" height="{height}" viewBox="{f(x)} {f(y)} {f(w)} {f(h)}" aria-hidden="true"{extra}>'
            + group(mark_paths(0, 0, b), fill) + "</svg>")


def inline_icon(size):
    """The app icon for an inline <svg> (About, the starting window)."""
    return ICON.replace('width="1024" height="1024"', f'width="{size}" height="{size}"')


# the GitHub link preview, 1280×640: the icon, then booth/sync over BY SYNCED/UP
def social_preview():
    W, H = 1280, 640
    icon = 300
    k = 1.9
    ww = WORD_W * k
    gap = 64
    x0 = (W - (icon + gap + ww)) / 2
    icon_svg = ICON.split(">", 1)[1].rsplit("</svg>", 1)[0].replace("<title>BoothSync</title>", "")
    body = (f'<rect width="{W}" height="{H}" fill="#0A0A0A"/>'
            f'<g transform="translate({f(x0)},{f((H-icon)/2)}) scale({f(icon/1024)})">{icon_svg}</g>'
            f'<g fill="{WHITE}" transform="translate({f(x0+icon+gap)},{f(H/2 + 12)}) scale({k})">'
            + "".join(f'<path d="{d}"/>' for d in WORD) + "</g>"
            f'<g fill="#9A9A9A" transform="translate({f(x0+icon+gap+(ww-SUB_W*k*1.2)/2)},{f(H/2 + 12 + DESC*k + 58)}) scale({f(k*1.2)})">'
            + "".join(f'<path d="{d}"/>' for d in SUB) + "</g>")
    return svg(W, H, body)


SOCIAL = social_preview()
Image.open(io.BytesIO(cairosvg.svg2png(bytestring=SOCIAL.encode(), output_width=1280, output_height=640))).save(
    os.path.join(ROOT, BRAND + "social-preview.png"))


# the app's <Logo>: the mark and the word as paths (ui/src/ui/logoPaths.ts, written here: don't edit it)
def logo_paths_ts():
    b = 256
    pad = 0
    mark = mark_paths(0, 0, b)
    k = ASC / (b * (MY1 - MY0))                 # mark as tall as the word's ascender, as in the lockup
    mw = b * (MX1 - MX0) * k
    gap = 30
    lines = [
        "// Written by docs/brand/kit.py: the BoothSync mark and the booth/sync wordmark as paths. Don't edit by hand.",
        f"/** The mark, drawn in a 256 box; this is the part of the box it fills. */",
        f'export const MARK_BOX = {{ x: {f(b*MX0)}, y: {f(b*MY0)}, w: {f(b*(MX1-MX0))}, h: {f(b*(MY1-MY0))} }};',
        "export const MARK = [",
        *[f'  "{d}",' for d in mark],
        "];",
        f"/** The word, baseline at 0, ascender {ASC}, descender {DESC}, {f(WORD_W)} wide. */",
        f"export const WORD_W = {f(WORD_W)};",
        f"export const WORD_ASC = {ASC};",
        f"export const WORD_DESC = {DESC};",
        "export const WORD = [",
        *[f'  "{d}",' for d in WORD],
        "];",
        f"/** In the lockup the mark is scaled by MARK_SCALE (as tall as the word's ascender) and followed by GAP. */",
        f"export const MARK_SCALE = {k:.6f};",
        f"export const GAP = {gap};",
        "",
    ]
    return "\n".join(lines)


write("ui/src/ui/logoPaths.ts", logo_paths_ts())
