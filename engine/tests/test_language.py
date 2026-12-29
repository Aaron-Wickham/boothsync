"""The words the engine sends to the screen, or writes into files people open, are American: "color", "analyzing"."""
import ast
import re
from pathlib import Path

import pytest

import boothsync

COLOUR = re.compile(r"(?<![\w\-/.#$`])[Cc]olour(s|ed|ing|less)?(?![\w\-/=(\[`]|\.\w)")
BRITISH = re.compile(r"(?<![\w\-/.#$`])(re-)?(analys(e[ds]?|ing)|cancell(ed|ing)|licences?|grey(s|ed)?|centre[sd]?|"
                     r"(max|min)imis\w+|stabilis\w+|towards|favourites?|neighbours?|labell\w+|recognis\w+|organis\w+|"
                     r"normalis\w+|synchronis\w+)(?![\w\-/=(\[`]|\.\w)", re.I)


def read(code: str) -> list[tuple[int, str]]:
    """(line, text) of what may be read: every string but docstrings, and an f-string as one text with 0 for what is
    filled in, so the word after a number is seen among others. A word by itself is a key ("colour"); with others
    round it, or a capital, it is read."""
    tree = ast.parse(code)
    inside = {id(n.value) for n in ast.walk(tree) if isinstance(n, ast.Expr)}  # docstrings
    out = []
    for n in ast.walk(tree):  # an f-string comes before its parts
        if id(n) in inside:
            continue
        if isinstance(n, ast.JoinedStr):
            inside.update(map(id, n.values))
            text = "".join(str(v.value) if isinstance(v, ast.Constant) else "0" for v in n.values)
        elif isinstance(n, ast.Constant) and isinstance(n.value, str):
            text = n.value
        else:
            continue
        if " " in text.strip() or text[:1].isupper():
            out.append((n.lineno, text))
    return out


@pytest.mark.parametrize("word", [COLOUR, BRITISH])
def test_the_engines_sentences_are_american(word):
    found = [f"{path.name}:{line} {text[:80]}" for path in Path(boothsync.__file__).parent.rglob("*.py")
             for line, text in read(path.read_text()) if word.search(text)]
    assert found == []


@pytest.mark.parametrize("code, seen", [
    ('x = "Its colour is on"', True), ('x = "Colour"', True), ('x = f"{n} colours"', True), ('x = f"{n:.1f} s of colour"', True),
    ('x = f"Grading {a}, {b} colour"', True), ('x = "colour"', False), ('x = d[f"{n}/colour/{m}"]', False),
    ('def f():\n    "What a colour does."', False), ('x = f"{d[\'colour\']} on"', False)])
def test_what_is_read_and_what_is_a_key(code, seen):
    assert any(COLOUR.search(text) for _, text in read(code)) is seen
