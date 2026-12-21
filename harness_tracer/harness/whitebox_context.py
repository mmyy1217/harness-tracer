"""Read-only context for portable evaluations without a strategy ledger."""
from collections import Counter, defaultdict
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import re

from .contracts import MAX_CODE_SNAPSHOT_BYTES, parse_aware_iso_instant as instant
from .native_activity import native_activity


def _local(path):
    return path.is_file() and path.resolve() == path


def _source(root, digest):
    if not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest):
        return None
    # Neither a file name nor a relative path supplied by the snapshot is opened.
    path = root / "sources" / digest
    if _local(path) and (MAX_CODE_SNAPSHOT_BYTES is None or path.stat().st_size <= MAX_CODE_SNAPSHOT_BYTES):
        data = path.read_bytes()
        if sha256(data).hexdigest() == digest:
            try:
                return data.decode()
            except UnicodeError:
                pass
    return None


def _hydrate(root, generation, attempts, evaluations):
    baseline = root / "baseline.json"
    frozen = {}
    if _local(baseline):
        data = json.loads(baseline.read_bytes())
        if generation and data.get("generation") == generation:
            frozen = data.get("frozen_files", {})
    names = {Path(f["path"]).name for a in attempts for f in a["code_changes"]["files"]}
    for a in attempts:
        if not evaluations.get(a["id"]):
            continue
        files = a["code_changes"]["files"]
        if not files and any(r.get("evaluation_kind") == "freeze" for r in evaluations[a["id"]]):
            for path, digest in frozen.items():
                if path.startswith("src/original/") and Path(path).name in names and path.endswith(".py"):
                    content = _source(root, digest)
                    if content is not None:
                        files.append(dict(path=path, snapshot=digest, content=content, content_truncated=False))
        for f in files:
            if f["path"].endswith(".py") and f.get("content") is None:
                f["content"] = _source(root, f.get("snapshot"))


def comparison_edges(doc, attempts, rows, root=None, *, compare=True):
    """Nearest earlier verified snapshot. Never populate ancestry or strategy fields."""
    evaluations = defaultdict(list)
    for row in rows:
        if row.get("generation", doc["generation"]) == doc["generation"]:
            evaluations[row.get("candidate_id")].append(row)
    if root:
        _hydrate(root, doc["generation"], attempts, evaluations)

    if not compare:
        return []

    snapshots = []
    for a in attempts:
        records = evaluations.get(a["id"], [])
        times = [instant(r.get("started_at") or r.get("recorded_at")) for r in records]
        files = a["code_changes"]["files"]
        if not files or not any(t is not None for t in times):
            continue
        # Match relocated frozen files only when basenames are unambiguous.
        content = {}
        for f in files:
            text = f.get("content")
            if not isinstance(text, str) or sha256(text.encode()).hexdigest() != f.get("snapshot"):
                break
            content[Path(f["path"]).name] = text
        if len(content) != len(files):
            continue
        control = all(r.get("experiment_role") == "aa" for r in records)
        snapshots.append((min(t for t in times if t is not None), a["id"], content, control))

    edges, prior = [], []
    for at, cid, content, control in sorted(snapshots):
        # Line multiplicities tolerate insertions and do not imply edit provenance.
        lines = Counter((name, line) for name, text in content.items() for line in text.splitlines() if line.strip())
        size = sum(lines.values())
        best = None
        for when, other, files, counts, length in reversed(prior):
            if when >= at or content.keys() != files.keys():
                continue
            same = content == files
            delta = 0 if same else size + length - 2 * sum((lines & counts).values())
            if not same and (control or not size or delta > (size + length) * .25):
                continue
            score = (not same, delta)
            if best is None or score < best[0]:
                best = score, other
            if same:
                break
        if best:
            (different, delta), other = best
            edges.append(dict(type="snapshot_compare", source=other, target=cid,
                              match="similar" if different else "identical", changed_lines=delta))
        if not control:
            prior.append((at, cid, content, lines, size))
            # Bound the cost of comparisons for long-running projects.
            if len(prior) > 32:
                prior.pop(1)
    return edges


def add_project_events(root, timeline, rows):
    """Only include public project events, never open external agent sessions."""
    native = timeline["native_activity"]
    local = native_activity(root)
    known = {r.get("run") for r in rows}
    ids = {r["evaluation_id"] for r in rows}
    # Project journals may also contain older runs. Do not import commands,
    # transcripts or message text into a portable report.
    keys = ("run", "span_id", "started_at", "ended_at", "clock_domain", "activity",
            "tool", "status", "phase", "evaluation_id", "duration_s", "source")
    seen = {(s.get("run"), s.get("span_id")) for s in native["spans"]}
    for span in local["spans"]:
        key = span.get("run"), span.get("span_id")
        if span.get("evaluation_id") and span["evaluation_id"] not in ids:
            continue
        if key[0] in known and key not in seen and instant(span.get("started_at")) is not None:
            native["spans"].append({k: span[k] for k in keys if k in span})
            seen.add(key)

    for row in rows:
        for entry in row.pop("promotion_events", []):
            timeline["lifecycle_events"].append(dict(
                **entry, operation="promote", run=row.get("run"), evaluation_id=row["evaluation_id"],
                candidate_id=row.get("candidate_id"), clock_domain="legacy-utc"))

    # File times are point observations, not device timings or agent actions.
    times = [instant(r.get("started_at") or r.get("recorded_at")) for r in rows]
    times += [instant(r.get("recorded_at")) for r in rows]
    times = [t for t in times if t is not None]
    if not times:
        return
    low, high = min(times), max(times)
    patterns = ("*/PipeUtilization.csv", "*/*summary.json", "standalone/acceptance.jsonl",
                "standalone/benchmark.jsonl")
    for run in sorted(x for x in known if isinstance(x, str) and re.fullmatch(r"[\w-][\w.-]*", x)):
        folder = root / "runs" / run
        if folder.resolve() != folder:
            continue
        for pattern in patterns:
            for path in sorted(folder.glob(pattern)):
                if not _local(path):
                    continue
                stamp = path.stat().st_mtime
                if low <= stamp <= high:
                    timeline["lifecycle_events"].append(dict(
                        operation="artifact", run=run, label=str(path.relative_to(folder)),
                        at=datetime.fromtimestamp(stamp, timezone.utc).isoformat(),
                        time_basis="local_file_mtime", clock_domain="legacy-utc"))
