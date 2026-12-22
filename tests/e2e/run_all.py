"""Runs every end-to-end flow one after another and prints a summary (each flow's result and time).

python3 tests/e2e/run_all.py [outdir] [names…]

Each flow runs in its own process with its screenshots in outdir/<flow>; its output goes to
outdir/<flow>.log. A flow passes when it exits with 0. Names choose some flows (without `.py`).
Build the pages (`npm run build`) and the app (`cargo build` in src-tauri) first.
"""
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
SKIP = {"harness.py", "camera_align_util.py", "run_all.py"}
LIMIT = 30 * 60  # seconds a flow may take

out = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-e2e")
out.mkdir(parents=True, exist_ok=True)
names = set(sys.argv[2:])
flows = [p for p in sorted(HERE.glob("*.py")) if p.name not in SKIP and (not names or p.stem in names)]
results = []
for flow in flows:
    start = time.time()
    log = out / f"{flow.stem}.log"
    with log.open("w") as f:
        try:
            code = subprocess.run([sys.executable, str(flow), str(out / flow.stem)], stdout=f, stderr=subprocess.STDOUT,
                                  timeout=LIMIT, cwd=HERE.parents[1]).returncode
        except subprocess.TimeoutExpired:
            code = "timeout"
    took = time.time() - start
    results.append((flow.stem, code, took))
    print(f"{'PASS' if code == 0 else 'FAIL'}  {flow.stem:28} {took:6.0f} s" + ("" if code == 0 else f"  ({code}; see {log})"), flush=True)

failed = [r for r in results if r[1] != 0]
print(f"\n{len(results) - len(failed)} of {len(results)} flows pass in {sum(r[2] for r in results) / 60:.0f} min")
sys.exit(1 if failed else 0)
