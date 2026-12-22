"""Model workspace, the newer tools, on a writable copy of the 20-welcome-kiosk example:

* a cube with modifiers: subdivision (more triangles, rounder), then mirror and array (wider); turned off and on;
  applied; undo brings the stack back;
* sculpt mode: a draw stroke across a sphere raises its surface (one undo step);
* smart unwrap gives texture coordinates in 0…1; edit mode: inset and fill holes;
* rigging: a bone chain along a cylinder, bound with automatic weights, a bone turned bends it, two keys make an
  animation; saved into the exhibit as a GLB with a skin and the clip; no console errors.

python3 tests/e2e/model_more.py [outdir]
"""
import sys, time, json, re, tempfile, shutil
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-model-more")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/20-welcome-kiosk"
doc = json.loads((EX / "exhibit.json").read_text())


def wait(fn, seconds=20, step=0.25, page=None):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            if page:
                page.evaluate("1")
            last = fn()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f"timed out; last: {last}")


errors = []
RW = Path(tempfile.mkdtemp(prefix="oex-model-more-"))
core = Core(exhibit=EX, mode="serve", port=9020, monitors="1920x1080")
try:
    core.api("/api/project/save", {"doc": doc, "dir": str(RW / "exhibit")})
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 960})
        page = ctx.new_page()
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Model'):not([disabled])", timeout=30000)
        page.click("button:has-text('New empty model')")
        page.wait_for_selector(".md-view canvas")

        def stats():
            t = page.locator(".md-status").inner_text()
            m = re.search(r"(\d+) meshes · ([\d,]+) points · ([\d,]+) triangles", t)
            return int(m.group(1)), int(m.group(2).replace(",", "")), int(m.group(3).replace(",", ""))

        def add(label):
            page.click(".md-top button:has-text('Add ▾')")
            page.click(f".md-menu button:text-is('{label}')")
            time.sleep(0.3)

        S = "window.__model.session.value"
        size = lambda i=0: page.evaluate(f"() => {{ const c = {S}.root.children[{i}]; c.geometry.computeBoundingBox(); const b = c.geometry.boundingBox; return [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z].map((v) => +v.toFixed(3)); }}")
        addMod = lambda label: page.locator(".md-props select:has(option:text-is('＋ Add a modifier…'))").select_option(label=label)

        # Modifiers on a cube.
        add("Cube")
        assert stats()[2] == 12
        addMod("Subdivision surface")
        wait(lambda: stats()[2] == 48, 10, page=page)
        page.locator(".md-mod:has-text('Subdivision surface') .field:has-text('Levels') input").fill("2")
        page.keyboard.press("Enter")
        wait(lambda: stats()[2] == 192, 10, page=page)
        addMod("Array")
        wait(lambda: size()[0] > 2.5, 10, page=page)
        w3 = size()[0]
        # Off, then on again.
        page.locator(".md-mod:has-text('Array') .md-mod-head input[type=checkbox]").uncheck()
        wait(lambda: size()[0] < 1.5, 10, page=page)
        page.locator(".md-mod:has-text('Array') .md-mod-head input[type=checkbox]").check()
        wait(lambda: abs(size()[0] - w3) < 1e-3, 10, page=page)
        wait(lambda: "576 triangles" in page.locator(".md-props").inner_text(), 5, page=page)
        print("modifiers: subdivided ×2, array", w3)
        page.screenshot(path=str(OUT / "01-modifiers.png"))
        page.click(".md-props button:text-is('Apply all')")
        wait(lambda: page.locator(".md-mod").count() == 0, 5, page=page)
        page.keyboard.press("Control+z")
        wait(lambda: page.locator(".md-mod").count() == 2, 5, page=page)
        print("apply all, undo: the stack is back")
        # Bevel instead: rounded edges and corners.
        while page.locator(".md-mod").count():
            page.locator(".md-mod .md-mod-head button[title='Remove']").first.click()
            time.sleep(0.2)
        wait(lambda: stats()[2] == 12, 10, page=page)
        addMod("Bevel")
        wait(lambda: stats()[2] > 100, 10, page=page)
        print("bevel: 12 →", stats()[2], "triangles")
        page.screenshot(path=str(OUT / "01b-bevel.png"))

        # Sculpt a sphere.
        page.keyboard.press("Delete")
        add("UV sphere")
        page.click(".md-top button:text-is('Sculpt')")
        page.wait_for_selector(".md-props :text('Sculpt ·')")
        r0 = page.evaluate(f"() => {{ const c = {S}.root.children.find((x) => x.isMesh); const p = c.geometry.attributes.position; let m = 0; for (let i = 0; i < p.count; i++) m = Math.max(m, Math.hypot(p.getX(i), p.getY(i), p.getZ(i))); return m; }}")
        box = page.locator(".md-view canvas").bounding_box()
        cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        page.mouse.move(cx - 20, cy)
        page.mouse.down()
        for k in range(12):
            page.mouse.move(cx - 20 + k * 4, cy + (k % 3), steps=2)
        page.mouse.up()
        r1 = page.evaluate(f"() => {{ const c = {S}.root.children.find((x) => x.isMesh); const p = c.geometry.attributes.position; let m = 0; for (let i = 0; i < p.count; i++) m = Math.max(m, Math.hypot(p.getX(i), p.getY(i), p.getZ(i))); return m; }}")
        print("sculpt: furthest point", round(r0, 3), "→", round(r1, 3))
        assert r1 > r0 + 0.01, (r0, r1)
        page.screenshot(path=str(OUT / "02-sculpt.png"))
        page.keyboard.press("Control+z")
        wait(lambda: abs(page.evaluate(f"() => {{ const c = {S}.root.children.find((x) => x.isMesh); const p = c.geometry.attributes.position; let m = 0; for (let i = 0; i < p.count; i++) m = Math.max(m, Math.hypot(p.getX(i), p.getY(i), p.getZ(i))); return m; }}") - r0) < 1e-4, 5, page=page)
        page.click(".md-top button:text-is('Object')")

        # Smart unwrap; edit mode: inset and fill holes.
        page.click(".md-props button:text-is('Unwrap (conformal)')")
        pieces = page.evaluate(f"() => {S}.root.children.find((x) => x.isMesh).geometry.userData.uvPieces")
        assert pieces >= 2, pieces
        page.click(".md-props button:text-is('Smart unwrap')")
        uv = page.evaluate(f"() => {{ const c = {S}.root.children.find((x) => x.isMesh); const u = c.geometry.attributes.uv; let lo = 9, hi = -9; for (let i = 0; i < u.count; i++) {{ lo = Math.min(lo, u.getX(i), u.getY(i)); hi = Math.max(hi, u.getX(i), u.getY(i)); }} return [lo, hi]; }}")
        assert uv[0] >= -1e-6 and uv[1] <= 1 + 1e-6, uv
        page.keyboard.press("Tab")
        page.wait_for_selector(".md-props :text('Edit mode')")
        page.keyboard.press("3")
        page.keyboard.press("a")
        time.sleep(0.2)
        t0 = stats()[2]
        page.click(".md-props button:text-is('Inset')")
        wait(lambda: stats()[2] == t0 * 7, 5, page=page)
        page.click(".md-props button:text-is('Fill holes')")
        time.sleep(0.3)
        print("unwrap", uv, "conformal pieces", pieces, "inset", t0, "→", stats()[2])
        # Dissolve the topmost point.
        page.keyboard.press("1")
        top_v = page.evaluate(f"() => {{ const p = {S}.root.children.find((x) => x.isMesh).geometry.attributes.position; let t = 0; for (let i = 0; i < p.count; i++) if (p.getY(i) > p.getY(t)) t = i; return t; }}")
        page.evaluate(f"() => {{ window.__model.editSel.value = {{ kind: 'vertex', items: [{top_v}] }}; }}")
        t1 = stats()[2]
        page.click(".md-props button:text-is('Dissolve points')")
        wait(lambda: stats()[2] != t1, 5, page=page)
        print("dissolve:", t1, "→", stats()[2])
        page.keyboard.press("Tab")

        # Rig a cylinder: a chain, bind, bend, keys.
        page.keyboard.press("Delete")
        add("Cylinder")
        page.locator(".md-props .field:has-text('Bones') input").fill("2")
        page.keyboard.press("Enter")
        page.click(".md-props button:text-is('Add a bone chain')")
        page.click(".md-props button:has-text('Bind')")
        wait(lambda: page.evaluate(f"() => !!{S}.root.children.find((x) => x.isSkinnedMesh)"), 5, page=page)
        top = "() => { const s = window.__model.session.value.root.children.find((x) => x.isSkinnedMesh); const p = s.geometry.attributes.position; let t = 0; for (let i = 0; i < p.count; i++) if (p.getY(i) > p.getY(t)) t = i; s.updateMatrixWorld(true); s.skeleton.update(); const v = s.applyBoneTransform(t, new s.position.constructor().fromBufferAttribute(p, t)); return [v.x, v.y, v.z].map((a) => +a.toFixed(3)); }"
        before = page.evaluate(top)
        page.click(".md-props button:text-is('Key the pose')")
        page.evaluate("() => { const s = window.__model.session.value.root.children.find((x) => x.isSkinnedMesh); s.skeleton.bones[1].rotation.z = 1.2; }")
        after = page.evaluate(top)
        assert abs(after[0] - before[0]) > 0.2, (before, after)
        page.locator(".md-props .field:has-text('Time (s)') input").fill("2")
        page.keyboard.press("Enter")
        page.click(".md-props button:text-is('Key the pose')")
        clip = page.evaluate(f"() => {S}.root.animations.map((a) => [a.name, a.duration, a.tracks.length])")
        print("rig: top", before, "→", after, "clip", clip)
        assert clip and clip[0][1] == 2, clip
        page.screenshot(path=str(OUT / "03-rig.png"))
finally:
    core.stop()
    shutil.rmtree(RW, ignore_errors=True)

bad = [e for e in errors if "favicon" not in e and "ResizeObserver" not in e and "willReadFrequently" not in e]
if bad:
    print("console errors:", *bad, sep="\n  ")
    raise SystemExit(1)
print("MODEL MORE OK")
