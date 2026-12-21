"""Read-only device diagnostics. Only the explicit local directory is scanned."""
import csv
import gzip
import hashlib
import io
import json
import math
import re
import statistics
import tarfile
import zlib
from collections import defaultdict
from pathlib import Path

_TABLES = {"PipeUtilization.csv", "OpBasicInfo.csv", "L2Cache.csv", "Memory.csv"}
_INPUTS = _TABLES | {"summary.json", "probe.json", "profile.tar.gz"}
_PIPES = ("aic_cube", "aic_mte1", "aic_mte2", "aic_mte3", "aic_fixpipe", "aic_scalar",
          "aiv_vec", "aiv_mte2", "aiv_mte3", "aiv_scalar")
_LIMIT = 4 << 20


def _read(path, limit=_LIMIT):
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError("size limit")
    return data


def _tables(files, metadata):
    if "profile.tar.gz" not in files:
        return {k: _read(files[k]) for k in files.keys() & _TABLES}
    raw = _read(files["profile.tar.gz"], 64 << 20)
    if metadata.get("raw_sha256") and hashlib.sha256(raw).hexdigest() != metadata["raw_sha256"]:
        raise ValueError("stale summary")
    # Never unpack to disk. Limit decompression and reject ambiguous multi-kernel archives.
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as gz:
        content = gz.read((64 << 20) + 1)
    if len(content) > 64 << 20:
        raise ValueError("archive too large")
    tables = {}
    with tarfile.open(fileobj=io.BytesIO(content), mode="r:") as archive:
        for member in archive:
            name = Path(member.name).name
            if name not in _TABLES or not member.isfile():
                continue
            if name in tables or member.size > _LIMIT:
                raise ValueError("ambiguous or oversized CSV")
            tables[name] = archive.extractfile(member).read()
    return tables


def _csv(tables, name):
    content = tables.get(name + ".csv", b"").decode("utf-8-sig")
    return list(csv.DictReader(io.StringIO(content)))


def _values(rows, field, count, scale=1, maximum=None):
    values = [float(r[field]) * scale for r in rows if r.get(field) not in (None, "", "NA", "N/A", "-")]
    if not values or (count and len(values) != count):
        return []
    if any(not math.isfinite(v) or v < 0 or (maximum is not None and v > maximum) for v in values):
        return []
    return values


def _capture(folder, files):
    meta = {}
    for name in ("probe.json", "summary.json"):
        if name in files:
            doc = json.loads(_read(files[name]))
            if not isinstance(doc, dict):
                raise ValueError("invalid summary")
            if meta.get("source_sha256") and doc.get("source_sha256", meta["source_sha256"]) != meta["source_sha256"]:
                raise ValueError("mixed captures")
            meta.update(doc)
    if not (files.keys() & {"PipeUtilization.csv", "profile.tar.gz"} or "active_pct" in meta or meta.get("metrics")):
        return None
    tables = _tables(files, meta)
    info = _csv(tables, "OpBasicInfo")
    if len(info) > 1:
        raise ValueError("multiple kernels")
    info = info[0] if info else {}
    counts = {"aic": int(info.get("Block Dim") or meta.get("cube_blocks") or 0),
              "aiv": int(info.get("Mix Block Dim") or meta.get("vector_blocks") or 0)}
    pipes, cache, memory = (_csv(tables, name) for name in ("PipeUtilization", "L2Cache", "Memory"))
    ratios, extras = {}, {}
    for key in _PIPES:
        count = counts[key[:3]]
        values = _values(pipes, key + "_ratio", count, 100, 100)
        if values:
            ratios[key] = dict(avg=round(statistics.mean(values), 4), low=round(min(values), 4),
                               high=round(max(values), 4), count=len(values))
        elif not pipes and isinstance(meta.get("active_pct"), dict):
            v = meta["active_pct"].get(key)
            if type(v) in (float, int) and 0 <= v <= 100:
                ratios[key] = dict(avg=v)
    for engine, count in counts.items():
        for op in ("read", "write"):
            key = engine + "_" + op
            hits = _values(cache, key + "_hit_rate(%)", count, maximum=100)
            if hits:
                extras[key + "_l2"] = round(statistics.mean(hits), 3)
            if counts["aic"] and counts["aic"] <= int(meta.get("cores") or 0):
                rates = _values(memory, engine + "_main_mem_" + op + "_bw(GB/s)", count)
                if rates:
                    extras[key + "_gbps"] = round(sum(rates), 3)
    # Export only the fields used by the viewer, never commands, logs or raw traces.
    desc = {k: meta[k] for k in ("case", "device", "stage", "route", "mark_group", "source_sha256",
            "generated_sha256", "evaluation_id", "generation", "project", "kernel") if isinstance(meta.get(k), str)}
    lengths = meta.get("lengths")
    if isinstance(lengths, list) and all(type(n) is int and n > 0 for n in lengths):
        desc["lengths"] = lengths
    source = "PipeUtilization.csv" if pipes else "summary.json" if ratios else "InstrTimeline" if meta.get("metrics") == "InstrTimeline" else "—"
    return dict(desc, id=folder, kernel=info.get("Op Name") or desc.get("kernel") or desc.get("stage") or "—",
                counts=counts, source=source, archive="profile.tar.gz" in files, ratios=ratios, extras=extras,
                instrumented=bool(meta.get("stamps") or meta.get("mark_group")), debug=bool(meta.get("debug_info")),
                timeline_loss=bool(meta.get("timeline_loss_channels")))


class ProfileStore:
    """Reparse only modified folders. Never follow a path provided by a snapshot."""

    def __init__(self, root):
        self.root = Path(root).resolve(strict=True) if root else None
        if self.root and not self.root.is_dir():
            raise ValueError("--profile-dir must be a directory")
        self.cache = {}

    def scan(self):
        if self.root is None:
            return None
        folders = defaultdict(dict)
        for path in self.root.rglob("*"):
            if path.name in _INPUTS and path.is_file() and path.resolve() == path:
                folders[path.parent][path.name] = path
        fresh = {}
        for folder, files in sorted(folders.items()):
            name = folder.relative_to(self.root).as_posix()
            try:
                sig = [(key, stat.st_ino, stat.st_size, stat.st_mtime_ns)
                       for key, path in sorted(files.items()) for stat in [path.stat()]]
                previous = self.cache.get(name)
                record = previous[1] if previous and previous[0] == sig else _capture(name, files)
                fresh[name] = sig, record
            except (ValueError, TypeError, OSError, EOFError, OverflowError, tarfile.TarError, csv.Error, zlib.error):
                fresh[name] = None, {"id": name, "error": True}
        self.cache = fresh
        return [record for _, record in fresh.values() if record]


def attach_profiles(dag, records, generation):
    if records is None:
        return
    oh = dag["operator_harness"]
    candidates = defaultdict(set)
    for cid, c in oh["candidates"].items():
        for sha in (c.get("source_identity") or {}).values():
            if isinstance(sha, str) and re.fullmatch("[a-f0-9]{64}", sha):
                candidates[sha].add(cid)
    profiles = []
    for record in records:
        if record.get("project", oh["project"]["project_id"]) != oh["project"]["project_id"]:
            continue
        if record.get("generation", generation) != generation:
            continue
        entry = dict(record)
        matches = candidates.get(record.get("source_sha256"), set())
        if len(matches) == 1:
            entry["candidate_id"] = next(iter(matches))
        profiles.append(entry)
    oh["hardware_profiles"] = profiles
    stamp = hashlib.sha256(json.dumps(profiles, sort_keys=True).encode()).hexdigest()
    dag["meta"]["operator_harness_sig"] = json.dumps([generation, dag["meta"]["operator_harness_sig"], stamp])
