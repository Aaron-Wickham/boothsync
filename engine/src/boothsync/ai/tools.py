"""Every tool an AI gets: read_tools look, setup_tools make a set, project_tools change what is in it, music_tools its drops, songs
and sections, finish_tools and color_tools color, clip and save it, export_tools say how it is saved. The tools call the same
functions as the app's own screens, so the same rules hold for both."""
from boothsync.ai import color_tools, export_tools, finish_tools, music_tools, project_tools, read_tools, setup_tools
from boothsync.ai.toolbox import TOOLS, call

__all__ = ["TOOLS", "call", "listed"]
_ORDER = [m.__name__ for m in (read_tools, setup_tools, project_tools, music_tools, finish_tools, color_tools, export_tools)]


def listed() -> list[dict]:
    return [t.listed() for t in sorted(TOOLS.values(), key=lambda t: _ORDER.index(t.run.__module__))]
