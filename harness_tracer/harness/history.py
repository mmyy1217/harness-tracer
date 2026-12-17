"""One consistent read per history file per projection. Never cache across live refreshes."""
from contextlib import contextmanager
from contextvars import ContextVar
import json

_cache = ContextVar("history_projection", default=None)


@contextmanager
def history_projection():
    token = _cache.set({})
    try:
        yield
    finally:
        _cache.reset(token)


def _read(path):
    with path.open("rb") as stream:
        for line, raw in enumerate(stream, 1):
            if not raw.endswith(b"\n"):
                break
            try:
                record = json.loads(raw)
            except (ValueError, RecursionError):
                record = None
            yield line, raw, record


def history_rows(path):
    """Treat returned records as immutable. Keep line numbers and bytes for evidence identities."""
    cache = _cache.get()
    if cache is None:
        return _read(path)
    if path not in cache:
        cache[path] = list(_read(path))
    return cache[path]


def host_receipts(path):
    if path.resolve() != path or not path.is_file():
        return {}
    out = {}
    for _, _, record in history_rows(path):
        data = record.get("response") if isinstance(record, dict) else None
        if (isinstance(data, dict) and data.get("run", path.parent.name) == path.parent.name
                and isinstance(data.get("evaluation_id"), str) and isinstance(data.get("host_capture"), str)):
            eid, state = data["evaluation_id"], data["host_capture"]
            out[eid] = state if out.get(eid, state) == state else "pending"
    return out
