"""Services the desktop app relies on, tested on a headless core: firmware shipped with the app,
sketches from the block editor, printable pages, CSV exports to a chosen file, built-in file
caching, rejected window/browser requests, and external apps that start once and stop with the
core.

python3 tests/e2e/app_services.py
"""
import json, os, shutil, signal, sys, tempfile, time, urllib.error, urllib.request
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, ROOT

ok = True


def check(cond, msg):
    global ok
    print(("ok   " if cond else "FAIL ") + msg)
    ok = ok and bool(cond)


def raw(core, path, headers=None, token=True):
    h = dict(headers or {})
    if token:
        h["x-oex-token"] = core.token
    req = urllib.request.Request(core.base + path, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, dict(r.headers), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


def api_error(core, path, body):
    try:
        core.api(path, body)
        return None
    except urllib.error.HTTPError as e:
        return json.loads(e.read() or b"{}").get("error", str(e.code))
    except RuntimeError as e:
        # The harness reports "path: HTTP code: {json}".
        text = str(e)
        try:
            return json.loads(text[text.index("{"):]).get("error", text)
        except ValueError:
            return text


work = Path(tempfile.mkdtemp(prefix="oex-services-"))
exhibit = work / "quiz"
shutil.copytree(ROOT / "public/examples/14-live-quiz", exhibit)
# An external app: records each start, then waits (like a game would).
app = work / "app.sh"
app.write_text("#!/bin/sh\necho \"$OPENEXHIBIT_URL $1\" >> \"%s\"\nexec sleep 300\n" % (work / "starts.txt"))
app.chmod(0o755)
doc = json.loads((exhibit / "exhibit.json").read_text())
doc["plugins"].append({"id": "Papp", "name": "Test app", "kind": "app", "command": str(app), "args": ["{port}"], "config": {}})
(exhibit / "exhibit.json").write_text(json.dumps(doc))

core = Core(exhibit, port=8811)
try:
    # Built-in firmware and block editor.
    st, h, body = raw(core, "/firmware/blockly/index.html", token=False)
    check(st == 200 and b"Save sketch" in body, "block editor page is served")
    etag = h.get("ETag") or h.get("etag")
    check(etag and "no-cache" in (h.get("Cache-Control") or h.get("cache-control") or ""), "unhashed files are revalidated (ETag, no-cache)")
    st, _, _ = raw(core, "/firmware/blockly/index.html", {"If-None-Match": etag}, token=False)
    check(st == 304, "unchanged file answers 304 Not Modified")
    st, _, page = raw(core, "/studio.html", token=False)
    script = page.decode().split('src="/app/')[1].split('"')[0]
    st, h, _ = raw(core, "/app/" + script, token=False)
    check(st == 200 and "immutable" in (h.get("Cache-Control") or h.get("cache-control") or ""), "hashed app scripts are cached for good")

    r = core.api("/api/hw/firmware", {"action": "prepare", "board": "esp32"})
    fw = Path(r["dir"])
    for rel in ["ExhibitUno/ExhibitUno.ino", "ExhibitESP32/ExhibitESP32.ino", "ExhibitESP32/settings.h", "libraries/OpenExhibitProtocol/src/OpenExhibitProtocol.h"]:
        check((fw / rel).is_file(), f"firmware written: {rel}")
    check(not (fw / "blockly").exists(), "block editor stays inside the app")
    check(r["sketch"].endswith("ExhibitESP32") and r["settings"].endswith("settings.h"), "ESP32 sketch and settings.h reported")
    (fw / "ExhibitESP32/settings.h").write_text("// site settings\n")
    (fw / "ExhibitUno/ExhibitUno.ino").write_text("// broken\n")
    core.api("/api/hw/firmware", {"action": "prepare", "board": "uno"})
    check((fw / "ExhibitESP32/settings.h").read_text() == "// site settings\n", "settings.h of the site is kept")
    check("OpenExhibitProtocol" in (fw / "ExhibitUno/ExhibitUno.ino").read_text(), "changed firmware files are restored")
    err = api_error(core, "/api/hw/firmware", {"action": "compile", "board": "uno"})
    r = None if err else core.api("/api/hw/firmware", {"action": "compile", "board": "uno"})
    if shutil.which("arduino-cli"):
        check(r and "--libraries" in r["command"], "compile passes the firmware library")
    else:
        check(err and "Arduino CLI is not installed" in err, "without Arduino CLI the error says so")

    out = work / "sketches"
    out.mkdir()
    r = core.api("/api/hw/sketch", {"folder": str(out), "name": "Exhibit Inputs!", "code": "void setup(){}\nvoid loop(){}\n"})
    check((out / "ExhibitInputs/ExhibitInputs.ino").read_text().startswith("void setup"), "block editor sketch saved in Arduino's folder layout")
    check(api_error(core, "/api/hw/sketch", {"folder": str(work / "missing"), "code": ""}) is not None, "sketch into a missing folder is refused")

    # Printable pages.
    r = core.api("/api/print", {"html": "<!doctype html><p>markers</p>"})
    st, _, body = raw(core, r["url"])
    check(st == 200 and b"markers" in body, "printable page kept and served")
    st, _, _ = raw(core, r["url"], token=False)
    check(st == 401, "printable pages need the key")
    st, _, _ = raw(core, "/print/..%2f..%2fnode.json")
    check(st in (400, 404), "print paths cannot leave their folder")

    # CSV export to a chosen file.
    core.api("/api/aud/start", {"deck": doc["audience"]["decks"][0], "address": "127.0.0.1"})
    target = work / "answers.csv"
    core.api("/api/aud/export-file", {"kind": "answers", "path": str(target)})
    check(target.read_text(encoding="utf-8-sig").startswith("Participant,Team,Slide"), "answers exported to the chosen file")
    core.api("/api/aud/export-file", {"kind": "summary", "path": str(work / "summary.csv")})
    check((work / "summary.csv").read_text(encoding="utf-8-sig").startswith("Slide,Question"), "summary exported to the chosen file")

    # What only the desktop app can do is refused clearly on a headless core.
    err = api_error(core, "/api/windows/open", {"url": "/board"})
    check(err and "only available in the OpenExhibit app" in err, "app windows refused on a headless core")
    check(api_error(core, "/api/windows/open", {"url": "https://example.org"}) is not None, "only local pages open in app windows")
    for bad in ["file:///etc/passwd", "javascript:alert(1)", "https://example.org/a b"]:
        check(api_error(core, "/api/open", {"url": bad}) is not None, f"browser refuses {bad.split(':')[0]}: address")

    # External apps: one instance however often the action runs; stopped with the core.
    core.api("/api/session/actions", {"actions": [{"type": "launch", "app": "Papp"}]})
    core.api("/api/session/actions", {"actions": [{"type": "launch", "app": "Papp"}]})
    time.sleep(1.5)
    starts = (work / "starts.txt").read_text().splitlines() if (work / "starts.txt").exists() else []
    check(len(starts) == 1, f"app started once for two launches ({len(starts)})")
    check(starts and starts[0].endswith(core.base.rsplit(":", 1)[1]) and starts[0].startswith(core.base), "app got OPENEXHIBIT_URL and {port}")
finally:
    core.proc.send_signal(signal.SIGTERM)
    try:
        core.proc.wait(10)
    except Exception:
        core.proc.kill()
    time.sleep(0.5)

alive = os.popen("pgrep -f '^sleep 300$'").read().split()
check(not alive, "app stopped when the core was stopped (SIGTERM)")
for pid in alive:
    os.kill(int(pid), signal.SIGKILL)
shutil.rmtree(work, ignore_errors=True)
print("ALL PASS" if ok else "SOME CHECKS FAILED")
sys.exit(0 if ok else 1)
