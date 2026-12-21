"""BoothSync logo kit: final Offset Cut symbol, small-size cut, outlined Inter Bold wordmark, lockups, colourways.
How the masters in this folder were built. Writes to ./kit; copy what you need up a level.
Run from engine/: uv run --with fonttools --with brotli python ../docs/brand/kit.py
Wordmark: Inter Bold 3.18 (SIL OFL 1.1), outlined to paths here; no font is needed to display the logo.
"""
import os
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "kit")
os.makedirs(OUT, exist_ok=True)
FONT = os.path.join(HERE, "..", "..", "ui", "src", "assets", "fonts", "Inter-Bold.woff2")  # the app's own Inter Bold

AMBER, BLACK, WHITE, INK = "#FFB23E", "#070708", "#F2F2F0", "#111113"


def rrect(x0, y0, x1, y1, tl=0, tr=0, br=0, bl=0):
    return (f"M{x0+tl},{y0} H{x1-tr} " + (f"A{tr},{tr} 0 0 1 {x1},{y0+tr} " if tr else "")
            + f"V{y1-br} " + (f"A{br},{br} 0 0 1 {x1-br},{y1} " if br else "")
            + f"H{x0+bl} " + (f"A{bl},{bl} 0 0 1 {x0},{y1-bl} " if bl else "")
            + f"V{y0+tl} " + (f"A{tl},{tl} 0 0 1 {x0+tl},{y0} " if tl else "") + "Z")


def symbol(gap=12, step=24, r=44):
    # one rounded tile 176 wide, split at its centre by `gap`; right half drops by `step`. Centred in 256.
    w, h = 176, 176
    x0 = (256 - w) / 2
    y0 = (256 - (h + step)) / 2 - 2          # optical: sit 2 units above centre
    mid = x0 + w / 2
    left = rrect(x0, y0, mid - gap / 2, y0 + h, tl=r, bl=r)
    right = rrect(mid + gap / 2, y0 + step, x0 + w, y0 + step + h, tr=r, br=r)
    return [left, right]


SYM = symbol()
SYM_SMALL = symbol(gap=22, step=30, r=40)   # for 16-32 px: wider cut, bigger step so both survive


def wordmark(text="BoothSync", size=256, tracking=-0.02):
    f = TTFont(FONT)
    gs = f.getGlyphSet()
    cmap = f.getBestCmap()
    upm = f["head"].unitsPerEm
    s = size / upm
    x = 0.0
    paths = []
    for ch in text:
        g = cmap[ord(ch)]
        pen = SVGPathPen(gs)
        gs[g].draw(TransformPen(pen, (s, 0, 0, -s, x, 0)))
        paths.append(pen.getCommands())
        x += gs[g].width * s + tracking * size
    cap = f["OS/2"].sCapHeight * s
    return paths, x - tracking * size, cap


WM, WM_W, WM_CAP = wordmark()


def doc(w, h, body, bg=None, title="BoothSync logo"):
    bgr = f'<rect width="{w}" height="{h}" fill="{bg}"/>' if bg else ""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w:.0f} {h:.0f}" width="{w:.0f}" height="{h:.0f}">'
            f"<title>{title}</title>{bgr}{body}</svg>\n")


def g(paths, fill, tf=""):
    t = f' transform="{tf}"' if tf else ""
    return f'<g fill="{fill}"{t}>' + "".join(f'<path d="{d}"/>' for d in paths) + "</g>"


def save(name, s):
    open(os.path.join(OUT, name), "w").write(s)


# symbol files
for name, fill, bg in (("symbol-black", BLACK, None), ("symbol-white", WHITE, None), ("symbol-amber", AMBER, None)):
    save(f"{name}.svg", doc(256, 256, g(SYM, fill)))
save("symbol-small.svg", doc(256, 256, g(SYM_SMALL, BLACK)))
save("symbol-amber-on-black.svg", doc(256, 256, g(SYM, AMBER), bg=BLACK))

# horizontal lockup: symbol 256 tall; wordmark cap height = 40% of symbol, baseline on the right half's optical centre line
cap_target = 84                       # cap height = 42% of the symbol's 200-unit height
k = cap_target / WM_CAP
pad = 32                              # clear space = ~ the cut's step
gapx = 36                             # mark to word = 1.5 x the step
H = 256
base = 128 + cap_target / 2
Wh = pad + 176 + gapx + WM_W * k + pad
def horiz(sym_fill, wm_fill, bg=None):
    body = (g(SYM, sym_fill, f"translate({pad - 40},0)")
            + g(WM, wm_fill, f"translate({pad + 176 + gapx},{base}) scale({k})"))
    return doc(Wh, H, body, bg=bg)
save("lockup-horizontal-black.svg", horiz(BLACK, BLACK))
save("lockup-horizontal-white.svg", horiz(WHITE, WHITE))
save("lockup-horizontal-amber-on-black.svg", horiz(AMBER, WHITE, bg=BLACK))
save("lockup-horizontal-amber.svg", horiz(AMBER, WHITE))  # dark pages that set their own background (the README on GitHub)

# stacked lockup
ks = 300 / WM_W                       # word is 1.7 x the symbol's width
capS = WM_CAP * ks
Ws = 300 + 2 * 48
Hs = 24 + 232 + 28 + capS + 48
def stacked(sym_fill, wm_fill, bg=None):
    body = (g(SYM, sym_fill, f"translate({(Ws - 256) / 2},0)")
            + g(WM, wm_fill, f"translate({(Ws - 300) / 2},{256 + 28 + capS}) scale({ks})"))
    return doc(Ws, Hs, body, bg=bg)
save("lockup-stacked-black.svg", stacked(BLACK, BLACK))
save("lockup-stacked-amber-on-black.svg", stacked(AMBER, WHITE, bg=BLACK))

# wordmark only
save("wordmark-black.svg", doc(WM_W + 8, WM_CAP + 70, g(WM, BLACK, f"translate(4,{WM_CAP + 10})")))
save("wordmark-white.svg", doc(WM_W + 8, WM_CAP + 70, g(WM, WHITE, f"translate(4,{WM_CAP + 10})")))
print("kit written:", sorted(os.listdir(OUT)))
