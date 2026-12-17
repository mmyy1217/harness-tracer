# harness-tracer 0.3.0

- Render portable TileLang Harness whitebox@1 snapshots from a file or stdin.
- Follow snapshot revisions on a loopback server with a compact Roofline,
  latency and version history view. Offline HTML retains trial-level analysis.
- Inspect viewer support with `harness-tracer capabilities --json`.
- Continue using existing trace storage and the agent-trace CLI alias.

See [INSTALL.md](INSTALL.md) for isolated installation and upgrades.
Snapshots can include source code and commands. Review reports before sharing.
Only measurements included in the snapshot are available to the viewer.

## Maintainer verification

Run the suite from a clean checkout with Python, pytest, Node.js and Chrome.
Build the wheel from the source distribution and test it outside the source path.

```sh
python3 -m pytest -q
python3 -m build
python3 -m venv .venv/release
.venv/release/bin/python -m pip install --no-index --no-deps dist/harness_tracer-0.3.0-py3-none-any.whl
.venv/release/bin/python -I tests/test_viewer_release.py
(cd dist && shasum -a 256 harness_tracer-0.3.0* > SHA256SUMS)
```
