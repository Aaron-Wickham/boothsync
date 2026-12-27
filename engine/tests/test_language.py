"""The words the engine sends to the screen, or writes into files people open, are American: "color", "analyzing"."""
import ast
import re
from pathlib import Path

import boothsync

WORD = re.compile(r"(?<![\w\-/.#$`])[Cc]olour(s|ed|ing|less)?(?![\w\-/=(\[`]|\.\w)")


def test_the_engines_sentences_say_color():
    found = []
    for path in Path(boothsync.__file__).parent.rglob("*.py"):
        tree = ast.parse(path.read_text())
        notes = {id(n.value) for n in ast.walk(tree) if isinstance(n, ast.Expr)}  # docstrings
        for n in ast.walk(tree):
            # a word by itself is a key ("colour"); with others round it, or a capital, it is read
            if isinstance(n, ast.Constant) and isinstance(n.value, str) and id(n) not in notes:
                if WORD.search(n.value) and (" " in n.value.strip() or n.value[:1] == "C"):
                    found.append(f"{path.name}:{n.lineno} {n.value[:80]}")
    assert found == []


BRITISH = re.compile(r"(?<![\w\-/.#$`])(re-)?(analys(e[ds]?|ing)|cancell(ed|ing)|licences?|grey(s|ed)?|centre[sd]?|"
                     r"(max|min)imis\w+|stabilis\w+|towards|favourites?|neighbours?|labell\w+|recognis\w+|organis\w+|"
                     r"normalis\w+|synchronis\w+)(?![\w\-/=(\[`]|\.\w)", re.I)


def test_the_engines_sentences_are_american():
    found = []
    for path in Path(boothsync.__file__).parent.rglob("*.py"):
        tree = ast.parse(path.read_text())
        notes = {id(n.value) for n in ast.walk(tree) if isinstance(n, ast.Expr)}  # docstrings
        for n in ast.walk(tree):
            if isinstance(n, ast.Constant) and isinstance(n.value, str) and id(n) not in notes:
                if BRITISH.search(n.value) and (" " in n.value.strip() or n.value[:1].isupper()):
                    found.append(f"{path.name}:{n.lineno} {n.value[:80]}")
    assert found == []
