"""Regressions for overlapping work, immutable metrics and lineage."""
from concurrent.futures import ProcessPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys

from harness_tracer.checker import check_trace
from harness_tracer.exporters import format_summary
from harness_tracer.graph import build_dag
from harness_tracer.guard import register_active_run, unregister_active_run
from harness_tracer.store import TraceStore


def trace(tmp_path):
    store = TraceStore(base_dir=tmp_path, workspace_root=tmp_path)
    store.init_trace("test", primary_metric="latency_ms")
    return store


def test_primary_update_survives_later_subbenchmark(tmp_path):
    store = trace(tmp_path)
    for value in (2.7222, 2.615):
        aid = store.add_attempt("kernel", capture_git=False)["attempt_id"]
        store.update_attempt(aid, status="passed", metrics={"latency_ms": value})
    store.add_result("subcase", "passed", attempt_id="A1", metrics={"latency_ms": 2.488295})
    dag = build_dag(store)
    assert dag["best_attempt_id"] == "A2"
    assert dag["attempts"][0]["metrics"]["latency_ms"] == 2.7222
    assert dag["attempts"][0]["items"][-1]["metrics"]["latency_ms"] == 2.488295
    store.update_attempt("A1", metrics={"latency_ms": 2.5})
    assert build_dag(store)["best_attempt_id"] == "A1"


def test_explicit_lineage_and_ambiguous_dirty_head(tmp_path):
    store = trace(tmp_path)
    for aid, commit, parent, dirty in [("A1", "parent", "", False), ("A2", "other", "", False),
                                       ("A3", "head", "parent", False), ("A4", "head", "parent", True)]:
        store.append_event("attempt_created", {"attempt_id": aid, "title": aid,
                           "git": {"commit": commit, "parent_commit": parent, "dirty": dirty}})
    store.add_edge("A2", "A3", "code_from")
    assert [(e["source"], e["target"]) for e in build_dag(store)["edges"]] == [("A2", "A3")]


def test_interval_union_across_attempts_and_phases(tmp_path):
    store = trace(tmp_path)
    def ts(sec):
        return f"2026-12-01T00:00:{sec:02d}Z"
    for aid in ("A1", "A2"):
        store.add_attempt(aid, attempt_id=aid, capture_git=False, ts=ts(0))
    for aid, phase, start, end in [("A1", "eval", 0, 12), ("A1", "eval", 5, 15),
                                    ("A2", "compile", 10, 20)]:
        store.add_result(phase, "passed", attempt_id=aid, phase=phase, started_at=ts(start),
                         ended_at=ts(end), ts=ts(end))
    dag = build_dag(store)
    assert dag["attempts"][0]["stats"]["measured_duration_s"] == 15
    assert dag["global_profiling"]["measured_total_s"] == dag["global_profiling"]["wall_coverage_s"] == 20
    assert dag["global_profiling"]["total_s"] == 20


def test_active_run_show_status_and_checker(tmp_path):
    store = trace(tmp_path)
    store.add_attempt("kernel", capture_git=False)
    store.add_result("accuracy", "passed", attempt_id="A1", primitive="eval_accuracy")
    assert build_dag(store)["attempts"][0]["status"] == "running"
    store.update_attempt("A1", status="improved")
    rid = register_active_run(store, attempt_id="A1", primitive="eval_perf", cmd_label="bench --case long")
    dag = build_dag(store)
    assert dag["attempts"][0]["status"] == "running"
    assert "Active run: A1 eval_perf bench --case long" in format_summary(dag)
    assert not any(f["rule"] == "missing_primary_metric" for f in check_trace(store)["findings"])
    unregister_active_run(store, rid)
    assert build_dag(store)["attempts"][0]["status"] == "improved"
    assert any(f["rule"] == "missing_primary_metric" for f in check_trace(store)["findings"])
    store.update_attempt("A1", status="failed")
    assert "compiles=uncollected" in format_summary(build_dag(store))


def _add_attempt(base):
    store = TraceStore(base_dir=base, trace_id="test", workspace_root=base)
    return store.add_attempt("worker", capture_git=False)["attempt_id"]


def test_concurrent_processes_allocate_only_created_ids(tmp_path):
    store = trace(tmp_path)
    store.add_result("early receipt", "passed", attempt_id="A3")
    with ProcessPoolExecutor(max_workers=4) as pool:
        ids = list(pool.map(_add_attempt, [tmp_path] * 24))
    expected = [f"A{i}" for i in range(1, 25)]
    assert set(ids) == set(expected)
    assert [e["attempt_id"] for e in store.load_events() if e["type"] == "attempt_created"] == expected


def test_run_exposes_job_to_show_until_command_finishes(tmp_path):
    store = trace(tmp_path)
    store.add_attempt("kernel", capture_git=False)
    cli = [sys.executable, "-m", "harness_tracer", "--dir", str(tmp_path), "--trace", "test"]
    # Have the benchmark itself query the live trace while its parent waits.
    output = tmp_path / "during.json"
    child = tmp_path / "benchmark.py"
    child.write_text(
        "import subprocess, sys\n"
        "from pathlib import Path\n"
        "Path(sys.argv[1]).write_bytes(subprocess.check_output(sys.argv[2:]))\n"
    )
    env = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parents[1])}
    subprocess.run([*cli, "run", "--attempt", "A1", "--primitive", "eval_perf", "--",
                    sys.executable, str(child), str(output), *cli, "--json", "show"],
                   env=env, check=True, capture_output=True, timeout=15)
    job, = json.loads(output.read_text())["active_runs"]
    assert (job["attempt_id"], job["primitive"]) == ("A1", "eval_perf")
    assert "benchmark" in job["cmd"]
    assert build_dag(store)["active_runs"] == []
