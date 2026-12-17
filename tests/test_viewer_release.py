"""Exercise the public CLI from a checkout or an isolated wheel installation."""
import json
from pathlib import Path
import queue
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.request


def snapshot(revision):
    result = dict(device="demo", engine="cube", arithmetic_intensity=5,
                  achieved_gflops=10, peak_gflops=80, memory_bandwidth_gbps=2)
    return dict(schema="tilelang-harness/whitebox@1", project="sample", generation="g",
                revision=revision, lineage=[], timeline=[], knowledge=[], evidence=[],
                performance=[dict(kind="roofline", id="p", run="test",
                                  arguments={"case": f"shape-{revision}"},
                                  response=dict(ok=True, result=result))])


def check_viewer(command, root):
    def invoke(*args, data=None):
        return subprocess.check_output([*command, *args], cwd=root, input=data, text=True)

    report = json.loads(invoke("capabilities", "--json"))
    assert report["version"] in invoke("--version")
    assert report["whitebox"] == dict(schemas=[snapshot(1)["schema"]], offline=True, live=True)
    assert all(report["assets"][key] for key in ("live", "offline"))
    assert not list(root.iterdir())
    invoke("whitebox", "-", "--output", "report.html", data=json.dumps(snapshot(1)))
    assert "shape-1" in (root / "report.html").read_text(encoding="utf-8")

    def publish(revision):
        pending = root / "pending"
        pending.write_text(json.dumps(snapshot(revision)))
        pending.replace(root / "snapshot.json")

    publish(1)
    proc = subprocess.Popen([*command, "whitebox", "snapshot.json", "--live", "--port", "0"],
                            cwd=root, stdout=subprocess.PIPE, text=True)
    try:
        lines = queue.Queue()
        threading.Thread(target=lambda: lines.put(proc.stdout.readline()), daemon=True).start()
        line = lines.get(timeout=10)
        assert line.startswith("Whitebox http://127.0.0.1:")
        url = line.split()[1]
        client = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def get(path):
            with client.open(url + path, timeout=5) as response:
                return response.read().decode()

        assert "renderLiveMeasurements" in get("")
        assert "shape-1" in get("api/dag")
        publish(2)
        assert "shape-2" in get("api/dag")
        publish(1)
        assert "shape-2" in get("api/dag")
        try:
            get("api/unknown")
        except urllib.error.HTTPError as error:
            assert error.code == 404
        else:
            raise AssertionError("Unknown endpoints must return 404")
    finally:
        proc.terminate()
        proc.wait(timeout=5)
        proc.stdout.close()


def test_viewer(tmp_path):
    source = str(Path(__file__).resolve().parents[1])
    entry = f"import sys; sys.path.insert(0, {source!r}); from harness_tracer.cli import main; sys.exit(main())"
    check_viewer([sys.executable, "-I", "-c", entry], tmp_path)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as workspace:
        check_viewer([sys.executable, "-I", "-m", "harness_tracer"], Path(workspace))
