"""Song sections on the phrase grid: every section is a run of whole phrases of its song.

Dance music changes every 8 or 16 bars. `phrase_sections` cuts each song where its stems change, on
those lines, and names each piece from what plays in it. Pure, and worked out from the stored bar
features (boothsync.analysis.features), so a set analysed before this existed gets it when it is read,
with no new analysis.

1. Fixed lines: every song start and every shown drop (visible or promoted). A drop is the surest
   phrase line there is.
2. `change_strength`: how much changes at each bar line -- kick, bass, the other stems, the vocal, the
   loudness and the tone, the 4 bars after against the 4 before (medians, so a one-bar fill moves
   nothing) -- plus a fill: the kick or bass out for the last bar or two before the line and back on it.
3. `_cut`: between two fixed lines, the cuts that gain the most (dynamic programming): the change at
   each cut, less CUT for making one and less what its length costs (`length_cost`: 8 and 16 bars are
   free, 32 and 24 cheap, 4 and 12 dearer, a length that is not whole 4-bar phrases only when the
   music leaves no other way). No phrase is longer than MAX_BARS.
4. `_name`: from the stems of the piece, song by song --
   - drop: from a shown drop on, while kick and bass both play, at most DROP_MAX_BARS
   - build: the last piece before a shown drop, or all of the build heard there (4 to BUILD_MAX bars)
   - breakdown: no kick
   - intro / outro: the kick without the bass before a song's first build / after its last drop (the set's
     own first and last songs: whatever plays there)
   - verse / hook: a groove that is sung (its own file's vocals when known, else the vocals stem); a hook
     when it sounds like another sung piece of its song and is at least as loud
   - mix: a tempo glide between two tracks (structure.mix_spans); groove: the rest
   A stretch rekordbox has phrases for (`given`: boothsync.rekordbox, when the user turned it on) keeps
   rekordbox's lines instead of ours, and its names (`_given_kind`) where they agree with what every
   section is held to: a drop section starts at a shown drop, and a build leads into one.
5. `_as_heard`: no quiet name over lows in full (LOWS_IN). The names above come from the kick and from where the
   drops are, and both can be wrong about it: a deep or broken kick is in the bass stem, so a groove can look
   kickless, and the phrase before a shown drop is a build only if something builds there. Such a breakdown is
   a groove (or the drop, still going), and so is such a build where none was heard.
6. Neighbours with one name join up to MAX_BARS, except two grooves with a clear change between them
   (KEEP_SPLIT) or a line of rekordbox's. Renaming (5) never takes a line away: the user's section edits hang on them.

`energy_level`: how hard a stretch plays, "high" / "mid" / "low", from its kick, bass and loudness.
"""
from __future__ import annotations

from typing import NamedTuple

import numpy as np

from boothsync.analysis.features import BarFeatures

MAX_BARS = 32
DROP_MAX_BARS = 32
BUILD_MAX = 16
EDGE_BARS = 32  # an intro / outro lies within this many bars of its song's start / end
WIN = 4  # bars either side of a line compared
TONE_WIN = 8
WEIGHTS = {"kick": 1.0, "bass": 1.0, "other": 0.6, "vocal": 0.8, "loudness": 0.6}
TONE_W = 0.4
FILL_W = 0.3
CUT = 0.45  # what a cut must gain
OFF_PHRASE = 2.6  # a length that is not whole 4-bar phrases: more than a full stop of kick and bass gains
KEEP_SPLIT = 1.0  # two grooves with this much change between them stay two sections
HEARD_BUILD = 2.0  # the line where a build is heard to start (boothsync.analysis.builds) gains this
LONG_BUILD = 0.05  # nothing to tell a 16-bar build from an 8-bar one: the longer
MIX_EDGE = 1.0  # a tempo glide starts or ends here
PLAYS_KICK = 0.55
PLAYS_BASS = 0.45
NO_KICK = 0.35
LOWS_IN = 0.8  # the low band within 4 dB of the level the music around it plays at (as structure.FULL_LEVEL)
SUNG_SHARE = 0.5
HIGH, LOW = 0.75, 0.45


def length_cost(n: int) -> float:
    if n % 4:
        return OFF_PHRASE
    return {8: 0.0, 16: 0.0, 32: 0.1, 24: 0.15, 12: 0.4, 4: 0.5}.get(n, 0.5)


def _col(features: list[BarFeatures], k: str) -> np.ndarray:
    return np.array([getattr(f, k) for f in features], dtype=float)


def _medians(x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(the median of the WIN bars before each bar, of the WIN from it on); fewer at the set's two ends."""
    n = len(x)
    before, after = np.zeros(n + 1), np.zeros(n + 1)
    if n >= WIN:
        whole = np.median(np.lib.stride_tricks.sliding_window_view(x, WIN), axis=1)
        after[: n - WIN + 1] = whole
        before[WIN:] = whole
    for i in range(max(0, n - WIN + 1), n):
        after[i] = np.median(x[i:])
    for i in range(1, min(WIN, n)):
        before[i] = np.median(x[:i])
    return before, after


def change_strength(features: list[BarFeatures], tone=None) -> np.ndarray:
    """How much changes at each bar line, about 0 (nothing) to 3 (kick, bass and the rest at once).
    `tone`: the set's tone similarity (structure._tone), None without one."""
    n = len(features)
    out = np.zeros(n)
    cols = {k: _col(features, k) for k in WEIGHTS}
    mids = {k: _medians(x) for k, x in cols.items()}
    steps = np.stack([w * np.abs(mids[k][1] - mids[k][0]) for k, w in WEIGHTS.items()], axis=1).tolist()
    for i in range(1, n):
        s = sum(steps[i])
        if tone is not None and TONE_WIN <= i <= n - TONE_WIN:
            p, q = i - TONE_WIN, i + TONE_WIN
            apart = 0.5 * (tone.mean(p, i, p, i) + tone.mean(i, q, i, q)) - tone.mean(p, i, i, q)
            s += TONE_W * min(1.0, max(0.0, float(apart)))
        if i >= WIN + 1:
            fill = 0.0
            for k in ("kick", "bass"):
                x, (before, after) = cols[k], mids[k]
                level = min(before[i - 2], after[i])
                # out in the bar before the line, back on it: a fill ends here (never where it starts)
                fill = max(fill, min(level - x[i - 1], x[i] - x[i - 1]))
            s += FILL_W * max(0.0, fill)
        out[i] = s
    return out


def _cut(gain: np.ndarray, lo: int, hi: int, *, from_drop: bool, to_drop: bool, hold: int) -> list[int]:
    """The cuts strictly inside bars [lo, hi) (module docstring, 3)."""
    n = hi - lo
    if n < 2 * hold:
        return []
    # (into a drop, the last piece is its build: at most BUILD_MAX; out of one, the first is the drop: at
    # least `hold` bars. Between two drops there is room for both)
    both = from_drop and to_drop
    best = np.full((n + 1, 2), -np.inf)  # [bars used][whether a cut has been made]
    best[0, 0] = 0.0
    arg = np.zeros((n + 1, 2, 2), int)
    for z in range(1, n + 1):
        for a in range(max(0, z - MAX_BARS), z):
            size = z - a
            if size < hold:
                continue
            if to_drop and z == n and size > BUILD_MAX and n > BUILD_MAX and not (from_drop and a == 0):
                continue
            step = -length_cost(size) + (gain[lo + z] - CUT if z < n else 0.0)
            for c in (0, 1):
                if (a > 0) != bool(c) or best[a, c] == -np.inf:
                    continue
                if both and z == n and a == 0:
                    continue
                if best[a, c] + step > best[z, 1 if z < n else c]:
                    best[z, 1 if z < n else c] = best[a, c] + step
                    arg[z, 1 if z < n else c] = (a, c)
    c = int(np.argmax(best[n]))
    if best[n, c] == -np.inf:
        return []
    cuts, z = [], n
    while z > 0:
        a, c = arg[z, c]
        if a > 0:
            cuts.append(lo + int(a))
        z = int(a)
    return sorted(cuts)


class _Song(NamedTuple):
    a: int  # its first bar, and the bar after its last
    z: int
    first: bool  # the set's own first / last song
    last: bool


def _body(a: int, z: int) -> slice:
    """The bars of a piece its level is read from: not the fill it ends on."""
    n = z - a
    return slice(a, z - (2 if n >= 8 else 1 if n >= 4 else 0))


def _name(pieces: list[tuple[int, int]], song: _Song, cols: dict, energy: np.ndarray, mixed: np.ndarray,
          vocal: np.ndarray | None, tone, drop_at: set[int], heard: dict[int, int]) -> list[str]:
    kinds: list[str | None] = [None] * len(pieces)
    level = [{k: float(np.median(cols[k][_body(a, z)])) for k in ("kick", "bass")} for a, z in pieces]
    full = [v["kick"] >= PLAYS_KICK and v["bass"] >= PLAYS_BASS for v in level]
    since = None  # the bar of the drop still playing
    for j, (a, z) in enumerate(pieces):
        if a in drop_at:
            since = a
            kinds[j] = "drop"
        elif since is not None and full[j] and z - since <= DROP_MAX_BARS and not mixed[a:z].mean() > 0.5:
            kinds[j] = "drop"
        else:
            since = None
        if z in drop_at and a not in drop_at:
            kinds[j], since = "build", None
            i = j - 1  # the whole of a build that is heard, not only its last phrase
            while i >= 0 and pieces[i][0] >= z - heard.get(z, 0) and pieces[i][0] not in drop_at:
                kinds[i], i = "build", i - 1
    peaks = [j for j, k in enumerate(kinds) if k in ("drop", "build")]
    drops = [j for j, k in enumerate(kinds) if k == "drop"]
    no_kick = [float(np.mean(cols["kick"][_body(a, z)] < NO_KICK)) > 0.5 for a, z in pieces]
    for j, (a, z) in enumerate(pieces):
        if kinds[j] is None and mixed[a:z].mean() > 0.5:
            kinds[j] = "mix"
    n = len(pieces)
    # an intro runs from the song's first bar on, an outro up to its last: a breakdown ends either
    for j in range(peaks[0] if peaks else int(no_kick[0])):
        if kinds[j] is not None or pieces[j][1] - song.a > EDGE_BARS or not (song.first or not (full[j] or no_kick[j])):
            break
        kinds[j] = "intro"
    for j in range(n - 1, (drops or peaks)[-1] if peaks else n - 1 - int(no_kick[-1]), -1):
        if kinds[j] is not None or song.z - pieces[j][0] > EDGE_BARS or not (song.last or not (full[j] or no_kick[j])):
            break
        kinds[j] = "outro"
    for j, (a, z) in enumerate(pieces):
        if kinds[j] is None and (no_kick[j] or float(energy[a:z].mean()) < LOW):
            kinds[j] = "breakdown"
    for j in range(n):
        if kinds[j] is None:  # the kick alone, the bass still out after a breakdown: it is not over yet
            kinds[j] = "breakdown" if j and kinds[j - 1] == "breakdown" and level[j]["bass"] < PLAYS_BASS else "groove"
    if vocal is not None:
        sung = [j for j, (a, z) in enumerate(pieces) if kinds[j] == "groove" and vocal[a:z].mean() >= SUNG_SHARE]
        grooves = np.concatenate([energy[a:z] for j, (a, z) in enumerate(pieces) if kinds[j] == "groove"] or [np.zeros(1)])
        usual = float(np.median(grooves))
        from boothsync.analysis.structure import HOOK_SIM

        for j in sung:
            a, z = pieces[j]
            alike = tone is not None and any(tone.mean(a, z, *pieces[i]) >= HOOK_SIM for i in sung if abs(i - j) > 1)
            kinds[j] = "hook" if alike and float(energy[a:z].mean()) >= usual else "verse"
    return kinds  # type: ignore[return-value]


def _as_heard(named: list[tuple[int, int, str]], low: np.ndarray, mixed: np.ndarray, vocal: np.ndarray | None,
              keep: set[int], heard: dict[int, int]) -> list[tuple[int, int, str]]:
    """The pieces with no breakdown, and no build nobody heard, where the lows play in full (module docstring, 5).
    `keep`: the first bars of the pieces rekordbox calls a breakdown; `heard`: the drops with a build heard before them."""
    out: list[tuple[int, int, str]] = []
    since = None  # the bar of the drop still playing
    build = {z for _, z, k in named if k == "build" and z in heard}  # pieces of a heard build, last to first
    for a, z, k in reversed(named):
        if k == "build" and z in build:
            build.add(a)
    for a, z, k in named:
        if k in ("breakdown", "build") and a not in keep and z not in build and float(np.median(low[_body(a, z)])) >= LOWS_IN:
            blend = mixed[a:z].mean() > 0.5
            if k == "breakdown" and since is not None and z - since <= DROP_MAX_BARS and not blend:
                k = "drop"
            else:
                k = "mix" if blend else "verse" if vocal is not None and vocal[a:z].mean() >= SUNG_SHARE else "groove"
        since = (a if since is None else since) if k == "drop" else None
        out.append((a, z, k))
    return out


def _given_kind(word: str, kind: str, no_kick: bool, bass: float, sung: bool) -> str:
    """BoothSync's name for a phrase rekordbox calls `word`; `kind` is what we would have called it. Our
    "drop", "build" (they belong to the drops) and "mix" stand, and a chorus no shown drop starts is a
    groove or a hook: only drops make drop sections."""
    if kind in ("drop", "build", "mix"):
        return kind
    if word in ("intro", "outro"):
        return word
    if word == "down" or no_kick:
        return "breakdown"
    if word == "chorus":
        return "hook" if sung else "groove"
    if word == "bridge" and bass < PLAYS_BASS:
        return "breakdown"
    return "verse" if sung else "groove"


def _join(pieces: list[tuple[int, int, str]], gain: np.ndarray, fixed: set[int],
          clear: set[int], first: list[str]) -> list[tuple[int, int, str]]:
    """`first`: each piece's name before `_as_heard`; two that had different ones stay two."""
    out: list[tuple[int, int, str]] = []
    for j, (a, z, k) in enumerate(pieces):
        if out and out[-1][2] == k and first[j] == first[j - 1] and a not in fixed and z - out[-1][0] <= MAX_BARS and not (
                first[j] in ("groove", "verse", "hook") and (gain[a] >= KEEP_SPLIT or a in clear)):
            out[-1] = (out[-1][0], z, k)
        else:
            out.append((a, z, k))
    return out


def phrase_sections(features: list[BarFeatures], drops: list[tuple[int, int | None]], song_starts: list[int],
                    energy: np.ndarray, mixed: np.ndarray, vocal: np.ndarray | None = None, tone=None,
                    hold: int = 4, given: list[tuple[int, int, str]] | None = None) -> list[tuple[int, int, str]]:
    """(first bar, bar after the last, kind) of every section, covering all bars. `drops`: (bar index,
    the length of the build heard before it or None) of each shown drop; `song_starts`: bar indices, 0
    included; `energy`, `mixed`, `vocal` (is it sung): per bar; `given`: (first bar, bar after the last,
    rekordbox's word) of the phrases rekordbox knows, in order."""
    n = len(features)
    if not n:
        return []
    gain = change_strength(features, tone)
    at = sorted({i for i, _ in drops})
    for i, b in drops:
        if b and 0 < i - b < n:
            gain[i - b] += HEARD_BUILD
        if i >= BUILD_MAX:
            gain[i - BUILD_MAX] += LONG_BUILD
    gain[1:] += MIX_EDGE * (mixed[1:] != mixed[:-1])
    heard = {i: min(b, BUILD_MAX) for i, b in drops if b}
    songs = sorted({0, *(s for s in song_starts if 0 <= s < n)})
    fixed = sorted({*songs, *at, n})
    if fixed[0] != 0:
        fixed.insert(0, 0)
    drop_at, cuts = set(at), set(fixed)
    for lo, hi in zip(fixed, fixed[1:]):
        cuts.update(_cut(gain, lo, hi, from_drop=lo in drop_at, to_drop=hi in drop_at, hold=hold))
    cols = {k: _col(features, k) for k in ("kick", "bass")}
    low = _col(features, "low")
    word: list[str | None] = [None] * n
    lines = set()
    for a, z, w in given or []:
        word[a:z] = [w] * (z - a)
        lines.update((a, z))
    if lines:
        # inside a stretch rekordbox knows, only its lines; one a bar or two from a song start or a shown
        # drop is that line, a little off
        lines = {x for x in lines if 0 < x < n and all(abs(x - f) > 2 or x == f for f in fixed)}
        cuts = {x for x in cuts if x in fixed or word[x] is None or word[x - 1] is None} | lines
        for d in at:  # a build is at most BUILD_MAX bars
            before = max((x for x in cuts if x < d), default=0)
            if d - before > BUILD_MAX and word[d - 1] is not None:
                cuts.add(d - BUILD_MAX)
    for d in at:  # a phrase that runs on past the drop's last bar is cut there
        t = d + DROP_MAX_BARS
        a, z = max((x for x in cuts if x <= t), default=0), min((x for x in cuts if x > t), default=n)
        if a > d and t - a >= hold and z - t >= hold:
            cuts.add(t)
    edges = sorted(cuts)
    out: list[tuple[int, int, str]] = []
    for j, a in enumerate(songs):
        z = songs[j + 1] if j + 1 < len(songs) else n
        mine = [(p, q) for p, q in zip(edges, edges[1:]) if a <= p < z]
        song = _Song(a, z, j == 0, j == len(songs) - 1)
        named, down = [], set()
        for (p, q), k in zip(mine, _name(mine, song, cols, energy, mixed, vocal, tone, drop_at, heard)):
            words = [w for w in word[p:q] if w]
            if 2 * len(words) > q - p:
                word_ = max(set(words), key=words.count)
                if word_ == "down":
                    down.add(p)
                k = _given_kind(word_, k,
                                float(np.mean(cols["kick"][_body(p, q)] < NO_KICK)) > 0.5,
                                float(np.median(cols["bass"][_body(p, q)])),
                                vocal is not None and vocal[p:q].mean() >= SUNG_SHARE)
            named.append((p, q, k))
        out += _join(_as_heard(named, low, mixed, vocal, down, heard), gain, drop_at, lines, [k for _, _, k in named])
    return out


def phrase_lines(features: list[BarFeatures], drops: list[int], tone=None, hold: int = 4) -> list[int]:
    """The set's phrase lines (bar indices) heard without knowing its songs: the shown drops and the cuts
    between them. Song starts found by ear or by file are put on these (effective._on_phrase_lines)."""
    n = len(features)
    if not n:
        return []
    gain = change_strength(features, tone)
    at = sorted({i for i in drops if 0 < i < n})
    fixed, cuts = [0, *at, n], set(at)
    for lo, hi in zip(fixed, fixed[1:]):
        cuts.update(_cut(gain, lo, hi, from_drop=lo in cuts, to_drop=hi < n, hold=hold))
    return sorted(cuts)


def energy_level(features: list[BarFeatures]) -> str:
    """"high", "mid" or "low": how hard these bars play (kick, bass and loudness, medians)."""
    if not features:
        return "mid"
    v = float(0.3 * np.median(_col(features, "kick")) + 0.3 * np.median(_col(features, "bass"))
              + 0.4 * np.median(_col(features, "loudness")))
    return "high" if v >= HIGH else "low" if v < LOW else "mid"
