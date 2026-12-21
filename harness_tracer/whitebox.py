"""Render a portable whitebox@1 document. Never resolve paths supplied by the document."""
from collections import defaultdict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock
import json
import hashlib
from .harness.hardware import ProfileStore, attach_profiles
from pathlib import Path

from .harness.tilelang_history import _paired_rows
from .harness.evaluation_timing import attach_history
from .harness.whitebox_context import add_project_events, comparison_edges
from .harness.whitebox import localize_registered_strategies, _groups
from .harness.transcript import safe_span
from .renderer import render_html, write_html_atomic


SCHEMA = "tilelang-harness/whitebox@1"


def _index(doc):
    if (not isinstance(doc, dict) or doc.get("schema") != SCHEMA or not isinstance(doc.get("project"), str)
            or type(doc.get("revision")) is not int or doc["revision"] < 0 or "generation" not in doc
            or not isinstance(doc.get("evidence"), list)):
        raise ValueError("Expected a tilelang-harness/whitebox@1 snapshot")
    groups = defaultdict(dict)
    ids = set()
    for family in ("lineage", "timeline", "performance", "knowledge"):
        if not isinstance(doc.get(family), list):
            raise ValueError("Missing whitebox family: " + family)
        for row in doc[family]:
            key = row.get("id")
            if not isinstance(key, str) or not key or key in ids or not isinstance(row.get("kind"), str):
                raise ValueError(f"Invalid or duplicate whitebox ID: {key}")
            ids.add(key)
            groups[row["kind"]][key] = safe_span(row) if family in ("timeline", "knowledge") else dict(row)
    # Reject dangling references and links to phases masquerading as tools.
    for family in ("knowledge", "performance"):
        for item in doc[family]:
            if "parent_tool_id" not in item:
                continue
            parent = item["parent_tool_id"]
            tool = groups["span"].get(parent) if isinstance(parent, str) else None
            if not tool or tool.get("side") != "agent" or tool.get("source") == "bench":
                raise ValueError("Invalid parent tool: " + item["id"])
    # Explicit edges are authoritative. Older snapshots may only have inline parents.
    incoming = defaultdict(list)
    for edge in groups["edge"].values():
        if edge["relation"] == "strategy_from":
            parent, child = edge["parent_id"], edge["child_id"]
            if parent not in groups["strategy"] or child not in groups["strategy"]:
                raise ValueError("Unknown strategy edge endpoint")
            incoming[child].append(edge)
    for child, edges in incoming.items():
        if sum(bool(e.get("primary")) for e in edges) > 1:
            raise ValueError("Multiple primary strategy parents")
        edges.sort(key=lambda edge: not edge.get("primary"))
        parents = list(dict.fromkeys(edge["parent_id"] for edge in edges))
        groups["strategy"][child].update(parents=parents, parent=parents[0] if edges[0].get("primary") else None)
    from graphlib import TopologicalSorter
    list(TopologicalSorter({key: row.get("parents", []) for key, row in groups["strategy"].items()}).static_order())
    return groups


def _measurements(groups, candidates):
    rows = groups["evaluation"]
    for key, row in rows.items():
        row.update(evaluation_id=key, cases={}, case_status={}, complete=row.get("terminal",
                   row.get("evaluation_terminal") == "completed"))
    for item in groups["result"].values():
        row = rows.get(item["evaluation_id"])
        if row:
            name = item.get("case_name", item["case_id"])
            row["case_status"][name] = item.get("case_status", "unknown")
            row.setdefault("case_keys", {})[name] = item["case_id"]
            shape = groups["case"].get(item["case_id"], {}).get("shape")
            if isinstance(shape, dict):
                row.setdefault("case_settings", {})[name] = shape
            if item.get("metrics"):
                row["cases"][name] = dict(item["metrics"])
    names = {item["case_id"]: item.get("case_name", item["case_id"]) for item in groups["result"].values()}
    for item in groups["route"].values():
        row = rows.get(item.get("evaluation_id"))
        if not row or item.get("candidate_id", row.get("candidate_id")) != row.get("candidate_id"):
            continue
        name = names.get(item["case_id"], item["case_id"])
        candidate = candidates.get(row.get("candidate_id"))
        if candidate and item.get("declared_route") is not None:
            candidate["assignments"]["cases"].setdefault(name, {}).setdefault("route", item["declared_route"])
        if item.get("observed_route") is not None:
            row["cases"].setdefault(name, {}).setdefault("observed_routes", item["observed_route"])
    for item in groups["search_feedback"].values():
        if item["evaluation_id"] in rows:
            rows[item["evaluation_id"]]["search_feedback"] = item
    for item in groups["search_decision"].values():
        previous = rows.get(item.get("after"))
        if previous:
            previous.setdefault("search_responses", []).append(dict(run=item["run"], targets=item.get("targets", []),
                strategy_id=item.get("strategy_id"), decision=item))
    for row in rows.values():
        decision = groups["search_decision"].get(row.get("decision_id"))
        if decision and decision.get("after") in rows:
            row["responds_to"] = dict(source=rows[decision["after"]].get("candidate_id"), decision=decision)
        candidate = candidates.get(row.get("candidate_id"))
        if not candidate:
            continue
        pairs = _paired_rows(row["cases"])
        row["observed_routes"] = {name: metrics["observed_routes"] for name, metrics in row["cases"].items()
                                  if isinstance(metrics.get("observed_routes"), list)} or row.get("observed_routes", {})
        candidate["bench_results"].append(dict(row, cases=pairs, case_results=row["cases"],
                                               observed_at=row.get("recorded_at") or row.get("started_at")))
    return dict(rows=list(rows.values()), rooflines=list(groups["roofline"].values()), warnings=[],
                highlight=next((r["summary"] for r in groups["ranking"].values()), None))


def _activity(groups, nodes, gaps):
    agents = dict(markers=list(groups["message"].values()), spans=[], gaps=gaps,
                  alignments=list(groups["alignment"].values()))
    runs = {}
    for span in groups["span"].values():
        if span.get("source") != "bench":
            agents["spans"].append(span)
            continue
        run = span.get("run")
        row = groups["evaluation"].get(span.get("evaluation_id"), {})
        batch = runs.setdefault(run, dict(run_id=run, phase_spans=[], receipt_spans=[], jobs=[],
                                          lifecycle_status="recorded", open=False))
        if row.get("candidate_id"):
            batch["evaluated_candidate_id"] = row["candidate_id"]
        batch["open"] |= row.get("evaluation_terminal") == "unknown"
        batch["phase_spans"].append(dict(span, source="tilelang_bench", case_id=span.get("case"),
            candidate_id=row.get("candidate_id") or span.get("candidate_id"), aligned=False))
    reads = groups["read"]
    for read in reads.values():
        read.update(body=read.get("content"), citations=[])
    for item in groups["citation"].values():
        read = reads.get(item.get("read_id"))
        if not read:
            continue
        link = dict(contribution=item.get("contribution"))
        if item.get("strategy_id") in nodes:
            link.update(node=item["strategy_id"], hypothesis=nodes[item["strategy_id"]].get("hypothesis"))
        elif item.get("candidate_id"):
            link.update(candidate=item["candidate_id"], evaluation_id=item.get("evaluation_id"))
        else:
            continue
        read["citations"].append(link)
    knowledge = [*groups["query"].values(), *reads.values()]
    for item in groups["distillation"].values():
        context = item.get("context") or {}
        card = item.get("card") or {}
        conflict = any(str(g).startswith("conflicting_") for g in item.get("gaps", []))
        parts = [item.get(k) for k in ("summary", "body", "scope", "limitations")]
        body = "\n\n".join(dict.fromkeys(v.strip() for v in parts if isinstance(v, str) and v.strip()))
        knowledge.append(dict(item, kind="created", body=body, context_conflict=conflict,
                              producer=None if conflict else context.get("candidate_id"),
                              producer_node=None if conflict else context.get("search_node_id"),
                              reason=context.get("reason"),
                              card=card.get("id") if isinstance(card, dict) else card))
    return dict(schema="agent-tracing/harness-timeline@1", runs=list(runs.values()),
                native_activity=agents, knowledge_activity=knowledge, summary={}, lifecycle_events=[])


def build(doc, report=None, *, history_dir=None):
    groups = _index(doc)
    nodes, codes = groups["strategy"], groups["candidate"]
    attempts, edges = [], []
    for key, code in codes.items():
        files = code.get("files") or {}
        code.update(candidate_id=key, search_node_id=code.get("strategy_id"), source=list(files),
                    source_identity=files, bench_results=[], assignments=dict(cases={k: dict(v) for k, v in (code.get("case_rows") or {}).items()}))
        sources = code.pop("sources", {})
        changes = [dict(path=name, snapshot=digest, content=sources.get(name), content_truncated=False)
                   for name, digest in files.items()]
        attempts.append(dict(id=key, title=code.get("title") or code.get("origin_run") or key,
                             items=[], timeline=[], metrics={}, status="awaiting_validation",
                             code_changes=dict(files=changes, base_attempt_id=code.get("diff_base_id"))))
    for edge in groups["edge"].values():
        if edge["relation"] == "code_from":
            edges.append(dict(id=edge["id"], source=edge["parent_id"], target=edge["child_id"],
                              type="code_from", label="code_from", kind="code", color="#3b82f6", style="solid"))
    for node in nodes.values():
        node.setdefault("title", node.get("hypothesis") or node["id"])
        node.setdefault("parent", next(iter(node.get("parents", [])), None))
        node["candidate_ids"] = sorted(node.get("candidate_ids", []),
            key=lambda cid: codes.get(cid, {}).get("version_number") or float("inf"))
    matrix = _measurements(groups, codes)
    if history_dir is not None:
        attach_history(doc, matrix["rows"], history_dir)
    gaps = [dict(gap, message=gap.get("message") or gap.get("reason") or gap.get("kind") or str(gap))
            if isinstance(gap, dict) else dict(message=str(gap)) for gap in doc.get("gaps") or []]
    matrix["warnings"] = [g["message"] for g in gaps]
    if report:
        if report.get("node_translations") is not None:
            localize_registered_strategies(list(nodes.values()), report)
        elif not nodes:
            for group in _groups(codes, report):
                nodes[group["id"]] = group
                for key in group["candidate_ids"]:
                    codes[key]["search_node_id"] = group["id"]
    project = doc["project"]
    promoted = next((r.get("candidate_id") for r in matrix["rows"] if r.get("current_best")), None)
    view = dict(schema="agent-tracing/operator-harness-view@1", live_candidates=True,
                project=dict(project_id=project, title=project, tree_schema=doc["schema"],
                             promoted_candidate_id=promoted, upstream_event_count=len(matrix["rows"])),
                strategy_nodes=list(nodes.values()), candidates=codes, tilelang_measurements=matrix,
                knowledge=dict(hot=[], cooled=[], warnings=gaps), materials=[], comparison_groups=[],
                deliveries=[], standalone_runs=[], strategy_labels=doc.get("strategy_labels", {}),
                execution_timeline=_activity(groups, nodes, gaps))
    view["baseline_view"] = doc.get("baseline_view", {})
    view["evidence"] = doc["evidence"]
    root = history_dir.resolve() if history_dir is not None else None
    if root:
        add_project_events(root, view["execution_timeline"], matrix["rows"])
    # Presentation-only comparisons cannot establish lineage, adoption or ranking.
    links = comparison_edges(doc, attempts, matrix["rows"], root, compare=not edges and not nodes)
    if links:
        view["comparison_edges"] = links
    return dict(schema="agent-tracing/dag@1", meta=dict(title=project, trace_id=project, language="zh-CN",
                operator_harness_sig=json.dumps([doc["generation"], doc["revision"]])),
                operator_harness=view, attempts=attempts, edges=edges, event_count=len(matrix["rows"]),
                promoted_attempt_id=promoted, active_runs=[], best_path=[], global_items=[], categories=[],
                primitives=[], global_profiling={}, global_usage={}, preview_health=dict(state="current"))


def serve(path, port, history_dir=None, *, profile_dir=None):
    cached = {}
    profiles = ProfileStore(profile_dir)

    def refresh():
        stat = path.stat()
        signature = stat.st_ino, stat.st_mtime_ns, stat.st_size
        records = profiles.scan()
        same_profiles = records == cached.get("profiles")
        if cached.get("signature") == signature and same_profiles:
            return
        doc = json.loads(path.read_bytes())
        if cached and doc["project"] != cached["project"]:
            raise ValueError("The live project changed")
        if cached and doc["generation"] == cached["generation"] and doc["revision"] <= cached["revision"]:
            if same_profiles:
                cached["signature"] = signature
                return
            # A late profile can arrive after the final evaluation. Never roll
            # back the accepted snapshot when refreshing the diagnostic data.
            doc = cached["doc"]
        dag = build(doc, history_dir=history_dir)
        # Some exporters replace the start receipt with the terminal in the
        # next revision. Retain only starts actually seen in this generation.
        if history_dir is None and cached and cached["generation"] == doc["generation"]:
            old = cached["dag"]["operator_harness"]["tilelang_measurements"]["rows"]
            starts = {(r.get("run"), r["evaluation_id"]): r.get("started_at") or r.get("recorded_at")
                      for r in old if r.get("started_at") or r.get("evaluation_kind") == "evaluation_start"}
            for row in dag["operator_harness"]["tilelang_measurements"]["rows"]:
                start = starts.get((row.get("run"), row["evaluation_id"]))
                if start:
                    row.setdefault("started_at", start)
        attach_profiles(dag, records, doc["generation"])
        body = json.dumps(dag, allow_nan=False).encode()
        cached.update(project=doc["project"], generation=doc["generation"], revision=doc["revision"],
                      signature=signature, dag=dag, body=body, profiles=records, doc=doc,
                      etag='"' + hashlib.sha256(body).hexdigest() + '"')

    snapshot_lock = Lock()

    class Handler(BaseHTTPRequestHandler):
        timeout = 10

        def log_request(self, code="-", size="-"):
            if code not in (200, 304):
                super().log_request(code, size)

        def do_GET(self):
            if self.path not in ("/", "/index.html", "/api/dag"):
                return self.send_error(404)
            try:
                with snapshot_lock:
                    refresh()
                    snapshot = cached.copy()
            except (AttributeError, ValueError, KeyError, TypeError, OSError):
                return self.send_error(503, "Invalid whitebox update")
            if self.headers.get("If-None-Match") == snapshot["etag"]:
                self.send_response(304)
                self.end_headers()
                return
            api = self.path == "/api/dag"
            body = snapshot["body"] if api else render_html(snapshot["dag"], live_api="/api/dag").encode()
            self.send_response(200)
            self.send_header("Content-Type", ("application/json" if api else "text/html") + "; charset=utf-8")
            self.send_header("ETag", snapshot["etag"])
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    refresh()
    with ThreadingHTTPServer(("127.0.0.1", port), Handler) as server:
        print(f"Whitebox http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


def run(args):
    if args.live:
        if args.input == "-" or args.strategy_report:
            raise ValueError("Live mode requires a JSON file with embedded annotations")
        serve(Path(args.input), args.port, args.history_dir, profile_dir=args.profile_dir)
        return 0
    import sys
    doc = json.load(sys.stdin) if args.input == "-" else json.loads(Path(args.input).read_bytes())
    report = json.loads(args.strategy_report.read_bytes()) if args.strategy_report else None
    dag = build(doc, report, history_dir=args.history_dir)
    attach_profiles(dag, ProfileStore(args.profile_dir).scan(), doc["generation"])
    output = args.output.resolve()
    write_html_atomic(output, render_html(dag))
    if args.meta:
        write_html_atomic(args.meta, json.dumps(dict(dag["meta"], operator_harness=dag["operator_harness"]),
                                               ensure_ascii=False, allow_nan=False))
    print(json.dumps(dict(viewer_path=str(output), revision=doc["revision"])) if args.json else str(output))
    return 0
