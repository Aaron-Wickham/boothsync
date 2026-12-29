"""Names a person typed (or a camera's file has), as the files an export writes can hold them."""
from __future__ import annotations

import html
import os
import re
from urllib.parse import quote

# what XML 1.0 has no way to write, not even escaped: a clip or song name carrying one makes a file no editor opens
_NOT_XML = re.compile("[^\t\n\r\x20-\ud7ff\ue000-\ufffd\U00010000-\U0010ffff]")


def for_xml(text: str) -> str:
    return _NOT_XML.sub("", text)


def one_line(text: str) -> str:
    """`text` on one line, for a list or a caption where a line break starts something else."""
    return " ".join(_NOT_XML.sub("", text).split())


def for_srt(text: str) -> str:
    return one_line(text).replace("-->", "→")


def for_vtt(text: str) -> str:
    """A WebVTT caption: <, > and & have a meaning of their own in it."""
    return html.escape(one_line(text), quote=False)


def url_path(path: str) -> str:
    """A file's path in a file:// address, whatever is in its name."""
    return quote(os.fsencode(path), safe="/")
