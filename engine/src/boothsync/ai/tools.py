"""Every tool an AI gets: read_tools look, setup_tools make a set, finish_tools color, clip and save it. The tools call the
same functions as the app's own screens, so the same rules hold for both."""
from boothsync.ai import finish_tools, read_tools, setup_tools
from boothsync.ai.toolbox import TOOLS, call

__all__ = ["TOOLS", "call", "listed"]
_ORDER = [m.__name__ for m in (read_tools, setup_tools, finish_tools)]


def listed() -> list[dict]:
    return [t.listed() for t in sorted(TOOLS.values(), key=lambda t: _ORDER.index(t.run.__module__))]
