"""Bound Gemini attempts and avoid repeating a recent service failure."""

import os
from threading import Lock
from time import monotonic

_lock = Lock()
_cooldown = {}


def models(primary, *, pdf=False):
    other = os.getenv("GEMINI_FALLBACK_MODEL", "gemini-4-hydrogen" if primary == "gemini-3.8-flash" else "").strip()
    if pdf:
        other = os.getenv("GEMINI_PDF_FALLBACK", "").strip() or other
    if not other or other == primary:
        return [primary]
    with _lock:
        if _cooldown.get(primary, 0) > monotonic() and _cooldown.get(other, 0) <= monotonic():
            return [other, primary]
    return [primary, other]


def temporary_error(model, exc):
    code = getattr(exc, "code", None)
    if code not in (408, 500, 502, 503, 504) and not (
        code is None and ("timeout" in type(exc).__name__.lower() or isinstance(exc, ConnectionError))
    ):
        return False
    with _lock:
        _cooldown[model] = monotonic() + 90
    return True
