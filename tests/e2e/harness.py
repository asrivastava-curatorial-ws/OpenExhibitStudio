"""Starts an OpenExhibit core headless and opens pages in Chrome (Playwright)."""
import os, re, subprocess, sys, time, json, urllib.request, urllib.error, tempfile, shutil, queue, threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BIN = Path(os.environ.get("OPENEXHIBIT_BIN", ROOT / "src-tauri/target/debug/openexhibit"))
CHROME = os.environ.get("CHROME") or shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("chromium-browser") or "/usr/bin/google-chrome"
CHROME_ARGS = ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist",
               "--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream"]


class Core:
    def __init__(self, exhibit=None, mode="serve", port=8790, monitors="", env=None, data=None, binary=None):
        self.data = data or tempfile.mkdtemp(prefix="oex-data-")
        e = dict(os.environ, OPENEXHIBIT_DATA=self.data)
        if monitors:
            e["OPENEXHIBIT_FAKE_MONITORS"] = monitors
        e.update(env or {})
        args = [str(binary or BIN), mode] + ([str(exhibit)] if exhibit else []) + ["--port", str(port)]
        self.log = open(Path(self.data) / "core.log", "w")
        self.proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=self.log, text=True, env=e)
        self.base = None
        self.token = None
        # The core's first lines, read on a thread so a core that hangs fails the flow in 30 s.
        lines = queue.Queue()
        threading.Thread(target=lambda: [lines.put(l) for l in iter(self.proc.stdout.readline, "")], daemon=True).start()
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                line = lines.get(timeout=0.5)
            except queue.Empty:
                if self.proc.poll() is not None:
                    break
                continue
            m = re.search(r"on port (\d+)", line)
            if m:
                self.base = f"http://127.0.0.1:{m.group(1)}"
            m = re.search(r"auth\?t=([0-9a-f]+)", line)
            if m:
                self.token = m.group(1)
                break
        if not self.token:
            self.proc.kill()
            raise RuntimeError("core did not start; see " + str(Path(self.data) / "core.log"))

    def url(self, page):
        from urllib.parse import quote
        return f"{self.base}/auth?t={self.token}&next={quote(page, safe='')}"

    def api(self, path, body=None, method=None):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base + path, data=data, method=method or ("POST" if body is not None else "GET"),
                                     headers={"content-type": "application/json", "x-oex-token": self.token})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            # Say what the core said, not just the status.
            raise RuntimeError(f"{path}: HTTP {e.code}: {e.read().decode(errors='replace')[:500]}") from None

    def stop(self):
        self.proc.terminate()
        try:
            self.proc.wait(5)
        except Exception:
            self.proc.kill()
        self.log.close()


def browser(p, **kw):
    return p.chromium.launch(executable_path=CHROME, args=CHROME_ARGS + kw.pop("args", []), **kw)


def watch_console(page, sink):
    # Driver performance notes of the software renderer are not problems of the page.
    noise = ("GPU stall due to ReadPixels", "GL Driver Message")
    page.on("console", lambda m: sink.append(f"{m.type}: {m.text}") if m.type in ("error", "warning") and not any(n in m.text for n in noise) else None)
    page.on("pageerror", lambda e: sink.append(f"pageerror: {e}"))
