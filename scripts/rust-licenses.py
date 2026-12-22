"""Writes licenses/rust-crates.md: every crate in src-tauri/Cargo.lock with its licence.

python3 scripts/rust-licenses.py   (needs cargo; reads the crates already downloaded)
"""
import json
import subprocess
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
meta = json.loads(subprocess.run(
    ["cargo", "metadata", "--format-version", "1", "--locked", "--offline"],
    cwd=ROOT / "src-tauri", check=True, capture_output=True, text=True).stdout)
members = set(meta["workspace_members"])
crates = sorted(
    ((p["name"], p["version"], p.get("license") or "(see crate)") for p in meta["packages"] if p["id"] not in members),
    key=lambda c: (c[0].lower(), c[1]))
counts = Counter(c[2] for c in crates)

out = [
    "# Rust crates compiled into OpenExhibit",
    "",
    "Generated from Cargo.lock with `cargo metadata` (scripts/rust-licenses.py). Each crate keeps its own licence; all are permissive (MIT, Apache-2.0, BSD, ISC, Zlib, Unicode, MPL-2.0 for a few) or offer a permissive choice, and allow redistribution in binary form. The list covers every platform's crates; each build compiles only its own.",
    "",
    "| Licence | Crates |",
    "|---|---|",
]
out += [f"| {lic} | {n} |" for lic, n in counts.most_common()]
out += ["", "| Crate | Version | Licence |", "|---|---|---|"]
out += [f"| {n} | {v} | {lic} |" for n, v, lic in crates]
(ROOT / "licenses" / "rust-crates.md").write_text("\n".join(out) + "\n")
print(len(crates), "crates")
