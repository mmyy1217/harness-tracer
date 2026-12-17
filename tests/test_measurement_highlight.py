import math

from harness_tracer.harness.performance import _highlight


BASE = dict(generation="g", evaluation_id="freeze", timings_ms={"a": 1, "b": 1})
CANDIDATES = {cid: dict(version_number=i, files={"source": cid})
              for i, cid in enumerate(("control", "C1", "C2"))}


def result(cid, **ratios):
    return dict(candidate_id=cid, candidate_files={"source": cid}, generation="g",
                baseline_evaluation_id="freeze", complete=True, ok=True, run=cid,
                evaluation_kind="probe" if len(ratios) == 1 else "bench",
                evaluation_id=cid + "-eval", case_status={k: "measured" for k in ratios},
                cases={k: dict(accuracy=True, ratio=v, candidate_ms=[v], baseline_ms=[1])
                       for k, v in ratios.items()})


def test_rank_complete_evaluations_by_geomean_only_until_promoted():
    rows = [result("control", a=.01, b=.01), result("C1", a=.2, b=1), result("C2", a=.5, b=.5)]
    rank = _highlight(rows, CANDIDATES, BASE)
    assert rank["kind"] == "diagnostic" and rank["candidate_count"] == 2
    assert rank["targets"][0]["candidate_id"] == "C1"
    rows[-1]["current_best"] = True
    rank = _highlight(rows, CANDIDATES, BASE)
    assert rank["kind"] == "official" and rank["targets"][0]["candidate_id"] == "C2"


def test_partial_results_do_not_combine_into_full_candidate():
    rows = [result("C1", a=.1), result("C1", b=.3), result("C2", b=.2)]
    rows[1]["evaluation_id"] = "repeat"
    rank = _highlight(rows, CANDIDATES, BASE)
    assert rank["kind"] == "local"
    assert [(t["candidate_id"], t["cases"]) for t in rank["targets"]] == [("C1", ["a"]), ("C2", ["b"])]
    rows.append(result("C2", a=.9, b=.9))
    assert _highlight(rows, CANDIDATES, BASE)["kind"] == "diagnostic"


def test_invalid_measurements_have_no_highlight():
    row = result("C1", a=.1)
    rows = [dict(row, **change) for change in (
        dict(complete=False), dict(ok=False), dict(generation="old"), dict(candidate_files={}),
        dict(baseline_evaluation_id="other"), dict(ineligible_reasons=["environment_mismatch"]),
        dict(run="torch-reference"), dict(run="aa"))]
    rows += [result("C2", a=float("nan")), result("C2", a=0)]
    row["cases"]["a"]["accuracy"] = False
    assert _highlight(rows + [row], CANDIDATES, BASE) is None


def test_geomean_of_case_medians_rejects_lucky_minimum_and_partial_rounds():
    rows = [dict(result("C1", a=a, b=b), evaluation_id=str(i))
            for i, (a, b) in enumerate(((.01, .01), (.25, 1), (.9, .9)))]
    rows += [dict(result("C1", a=.01), evaluation_id="partial"),
             dict(result("C1", a=.01, b=.01), evaluation_id="failed", ok=False)]
    winner, = _highlight(rows, CANDIDATES, BASE)["targets"]
    assert winner["sample_count"] == 3 and math.isclose(winner["score_ratio"], math.sqrt(.25 * .9))
    rows.append(result("C2", a=.4, b=.4))
    assert _highlight(rows, CANDIDATES, BASE)["targets"][0]["candidate_id"] == "C2"


def test_even_median_averages_ratios_and_records_both_sources():
    rows = [dict(result("C1", a=v, b=v), evaluation_id=str(i))
            for i, v in enumerate((.01, .9, .1, 1))]
    winner, = _highlight(rows, CANDIDATES, BASE)["targets"]
    assert winner["score_ratio"] == .5
    assert [s["evaluation_id"] for s in winner["case_medians"]["a"]["median_sources"]] == ["2", "1"]
    rows.append(result("C2", a=.4, b=.4))
    assert _highlight(rows, CANDIDATES, BASE)["targets"][0]["candidate_id"] == "C2"


def test_local_winner_uses_median_per_shape():
    rows = [dict(result("C1", a=v), evaluation_id=str(i)) for i, v in enumerate((.01, .8, .9))]
    rows.append(result("C2", a=.5))
    winner, = _highlight(rows, CANDIDATES, BASE)["targets"]
    assert winner["candidate_id"] == "C2" and winner["cases"] == ["a"]


def test_case_medians_reverse_round_first_ranking_and_exclude_full_probes():
    rows = [dict(result("C1", a=a, b=b), evaluation_id=str(i))
            for i, (a, b) in enumerate(((.25, 1), (1, .25), (1, 1)))]
    rows.extend([result("C2", a=.75, b=.75),
                 dict(result("C1", a=.01, b=.01), evaluation_id="probe", evaluation_kind="probe")])
    rank = _highlight(rows, CANDIDATES, BASE)
    first, second = rank["standings"]
    assert rank["targets"] == [first] and first["candidate_id"] == "C2"
    assert second["score_ratio"] == 1 and second["sample_count"] == 3
    assert "evaluation_id" not in second
    assert second["case_medians"]["a"]["median_sources"][0]["evaluation_id"] == "1"
    assert second["case_medians"]["b"]["median_sources"][0]["evaluation_id"] == "0"


def test_drawer_keeps_full_rounds_and_independent_medians_after_promotion():
    rows = [dict(result("C1", a=r, b=1), evaluation_id=str(i))
            for i, r in enumerate((.2, .4, .8))]
    rows[1]["current_best"] = True
    rows[1]["cases"]["a"].update(baseline_ms=[10], candidate_ms=[4])
    rows.append(dict(result("C1", a=.01, b=.01), evaluation_kind="probe"))
    rank = _highlight(rows, CANDIDATES, BASE)
    entry, = rank["summaries"]
    assert rank["kind"] == "official"
    assert [r["evaluation_id"] for r in entry["rounds"]] == ["0", "1", "2"]
    point = entry["case_medians"]["a"]
    assert (point["baseline_ms"], point["candidate_ms"], point["median_ratio"]) == (1, .8, .4)
