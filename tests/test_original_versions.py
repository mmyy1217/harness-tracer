from harness_tracer.harness.original import original_versions


def project(wrapper, *, baseline="freeze", aa_name="aa", generation="g", same=True):
    def attempt(cid, path, content):
        return dict(id=cid, code_changes=dict(files=[dict(path=path, content=content)]))

    attempts = [attempt("freeze-one", "baseline.py", "def gemm(): return 1\ndef decode(): return 2"),
                attempt("control", "candidate.py", wrapper),
                attempt("candidate", "candidate.py", "def gemm(): return 2")]
    candidates = {"freeze-one": {}, "control": dict(origin_run=aa_name, source_identity={"candidate.py": "sha"}),
                  "candidate": dict(version_number=1)}
    symbol = dict(source="baseline.py", symbol="gemm", line=1)
    rows = [dict(baseline_entry=symbol, candidate_id="freeze-one", generation="g", evaluation_kind="freeze", evaluation_id="freeze",
                 ok=True, complete=True),
            dict(candidate_id="control", same_callable=same, baseline_entry=symbol, run=aa_name, baseline_evaluation_id=baseline, generation=generation),
            dict(candidate_id="candidate", run="new", baseline_evaluation_id="freeze", generation="g")]
    return original_versions(dict(candidates=candidates, tilelang_measurements=dict(rows=rows)), attempts)


def test_original_is_a_presentation_group_not_a_parent():
    result = project('"starter"\nfrom baseline import gemm')
    assert result["originals"]["freeze-one"]["entry"] == dict(source="baseline.py", path="candidate.py", symbol="gemm")
    assert result["aliases"] == {"control": "freeze-one"}
    assert result["paired"] == {"candidate": "freeze-one"}


def test_run_name_alone_never_proves_a_control():
    for wrapper in ["from baseline import decode", "from baseline import gemm\ngemm = other", "from baseline import missing",
                    "def gemm(): return 2", "from other import gemm", "bad code"]:
        assert not project(wrapper)["aliases"]
    for mismatch in [dict(same=False), dict(same=None), dict(baseline="old"), dict(aa_name="lookup"), dict(generation="other")]:
        assert not project("from baseline import gemm", **mismatch)["aliases"]


def test_unplanned_identical_probe_keeps_reserved_control_number():
    from harness_tracer.harness.tilelang_history import number_versions
    aa = dict(run="aa", same_callable=True, evaluation_kind="bench")
    smoke = dict(aa, run="smoke", evaluation_kind="probe")
    candidates = {"start": dict(bench_results=[aa, smoke]), "next": dict(bench_results=[dict(run="next")])}
    versions = {"start": dict(run="smoke", number=1), "next": dict(number=2)}
    number_versions(candidates, versions)
    assert candidates["start"]["version_number"] is None
    assert candidates["next"]["version_number"] == 2
    assert versions["start"]["number"] == 1


def test_unmarked_control_names_receive_unique_stable_numbers():
    from harness_tracer.harness.tilelang_history import number_versions

    candidates, versions = {}, {}
    for number, run in enumerate(["aa", "torch-reference", "first"], 1):
        versions[run] = {}
        candidates[run] = dict(bench_results=[dict(run=run, observed_at=str(number))])
        number_versions(candidates, versions)
        assert candidates[run]["version_number"] == number
    assert [c["version_number"] for c in candidates.values()] == [1, 2, 3]
    # A pre-fix cache may contain a run label without a number. Don't steal C1.
    versions["aa"] = {"run": "aa"}
    versions["first"]["number"] = 1
    number_versions(candidates, versions)
    assert candidates["aa"]["version_number"] == 3
