import re
import sys
from collections import defaultdict
from functools import cache
from unicodedata import category, decomposition, normalize


def _base_text(value: str) -> str:
    letters = (char for char in normalize("NFD", value) if not category(char).startswith("M"))
    return normalize("NFC", "".join(letters))


@cache
def _accent_forms() -> dict[str, str]:
    # Build the reverse map once from the Unicode canonical decomposition table.
    forms: dict[str, set[str]] = defaultdict(set)
    for point in range(sys.maxunicode + 1):
        char = chr(point)
        rule = decomposition(char)
        if rule and not rule.startswith("<"):
            base = _base_text(char)
            if len(base) == 1 and base != char:
                forms[base.casefold()].add(char)
    return {base: "".join(sorted(chars)) for base, chars in forms.items()}


def _literal(char: str) -> str:
    return r"\x{0}" if char == "\0" else re.escape(char)


def substring_filter(term: str) -> dict[str, str]:
    """Build a bounded MongoDB PCRE2 substring predicate for a validated query term."""
    base = _base_text(term)
    forms = _accent_forms()
    parts = []
    for char in base:
        variants = forms.get(char.casefold(), "")
        if variants:
            parts.append("[" + _literal(char) + "".join(map(_literal, variants)) + "]")
        else:
            parts.append(_literal(char))
        # Also match stored combining marks. A possessive quantifier avoids retrying them.
        if char.isalnum() or variants:
            parts.append(r"\p{M}*+")

    # A query containing only marks still searches for those literal marks.
    return {"$regex": "".join(parts or map(_literal, term)), "$options": "i"}
