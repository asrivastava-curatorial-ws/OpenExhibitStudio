"""Mapping workspace: camera calibration of a three-projector panorama with the simulator camera —
measure, draw the content area (move a corner, bend an edge), apply, see blend weights, export the
maps (PFM + calibration.json) and import them again.

python3 tests/e2e/projection_flow.py [outdir]
"""
import json, struct, sys, tempfile, time
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-projection-shots")
OUT.mkdir(parents=True, exist_ok=True)
errors = []
core = Core(mode="serve", port=8849)
export_dir = tempfile.mkdtemp(prefix="oex-calib-export-")


def wait(cond, t=20, what=""):
    end = time.time() + t
    while time.time() < end:
        v = cond()
        if v:
            return v
        # Waiting inside Playwright lets it answer the page's prompts meanwhile.
        if page:
            page.wait_for_timeout(200)
        else:
            time.sleep(0.2)
    raise AssertionError(f"timed out: {what}")


page = None
try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 and "/api/calib/" not in r.url and "/api/dialog" not in r.url else None)
        page.on("dialog", lambda d: d.accept(export_dir))
        page.goto(core.url("/studio.html"))
        page.wait_for_selector("text=OpenExhibit Studio")
        page.click("text=＋ New exhibit")
        page.fill(".modal input[type=text]", "Projection test")
        page.click(".modal button.card:has-text('Linear panorama')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".rail button.active")
        page.click(".rail button:has-text('Mapping')")
        page.wait_for_selector(".proj-steps")
        page.screenshot(path=str(OUT / "01-arrange.png"))

        # 1. Measure the three projectors with the simulator camera.
        page.click(".proj-step:has-text('Calibrate')")
        page.select_option(".proj-side select >> nth=0", "sim")
        assert page.locator(".proj-check input:checked").count() == 3
        page.wait_for_selector(".proj-cam canvas.proj-cam-video")
        page.click("button:has-text('Measure 3 outputs')")
        page.wait_for_selector(".proj-progress")
        page.screenshot(path=str(OUT / "02-measuring.png"))
        page.wait_for_selector("button:has-text('Next: content area')", timeout=120000)
        seen = page.locator(".proj-result .small").all_inner_texts()
        assert len(seen) == 3 and all(int(s.split()[0]) > 60 for s in seen), seen
        page.screenshot(path=str(OUT / "03-measured.png"))
        sess = core.api("/api/calib/session")
        assert len(sess["captured"]) == 3 and sess["area"]["kind"] == "outline", sess.keys()

        # 2. The content area: move a corner, bend the top edge, apply.
        page.click("button:has-text('Next: content area')")
        page.wait_for_selector(".proj-area .proj-handle.corner")
        tl = page.locator(".proj-handle.corner").first.bounding_box()
        page.mouse.move(tl["x"] + tl["width"] / 2, tl["y"] + tl["height"] / 2)
        page.mouse.down()
        page.mouse.move(tl["x"] + 14, tl["y"] + 10, steps=4)
        page.mouse.up()
        top = page.locator(".proj-edge-hit").first.bounding_box()
        page.mouse.move(top["x"] + top["width"] / 2, top["y"] + top["height"] / 2)
        page.mouse.down()
        page.mouse.move(top["x"] + top["width"] / 2, top["y"] + top["height"] / 2 - 12, steps=4)
        page.mouse.up()
        assert page.locator(".proj-handle.edge").count() == 1, "a point on the top edge"
        page.screenshot(path=str(OUT / "04-content.png"))
        page.click("button:has-text('Apply to the outputs')")
        page.wait_for_selector("text=every measured output now plays", timeout=30000)
        site = core.api("/api/site")
        outs = [o["id"] for o in site["installation"]["outputs"]]
        assert all(site["profile"]["outputs"][i]["calib"]["v"] for i in outs), site["profile"]["outputs"]
        m = core.api(f"/api/calib/{outs[1]}")
        assert m["map"]["cols"] > 10 and m["info"]["area"] == "outline", m.keys()
        sess = core.api("/api/calib/session")
        assert len(sess["area"]["edges"][0]) == 1

        # 3. Blend & colour: the outputs play their maps; blend weights fade towards the overlaps.
        page.click(".proj-step:has-text('Blend & colour')")
        page.wait_for_selector(".proj-center canvas")
        time.sleep(1.5)
        page.screenshot(path=str(OUT / "05-blend.png"))
        page.click("label:has-text('Blend weights')")
        time.sleep(1.5)
        canvas = page.locator(".proj-center canvas").first
        canvas.screenshot(path=str(OUT / "06-weights.png"))
        from PIL import Image
        img = Image.open(OUT / "06-weights.png").convert("L")
        w, h = img.size
        row = [img.getpixel((x, h // 4)) for x in range(w)]
        assert max(row) > 200, "full weight in the middle of outputs"
        assert any(40 < v < 200 for v in row), "partial weights where projectors overlap"

        # 4. Check & export: PFM maps and calibration.json; import puts a removed map back.
        page.click(".proj-step:has-text('Check & export')")
        assert page.locator(".proj-side.right .proj-result").count() == 3
        page.click("button:has-text('Export calibration')")
        try:
            wait(lambda: (Path(export_dir) / "calibration.json").exists(), what="the export")
        except AssertionError:
            page.screenshot(path=str(OUT / "failed.png"))
            print("errors:", errors)
            raise
        pfms = sorted(Path(export_dir).glob("*.pfm"))
        assert len(pfms) == 3, pfms
        data = pfms[0].read_bytes()
        head = data.split(b"\n", 3)
        assert head[0] == b"PF" and head[2] == b"-1.0", head[:3]
        wpx, hpx = map(int, head[1].split())
        assert len(head[3]) == wpx * hpx * 12
        mid = struct.unpack_from("<3f", head[3], ((hpx // 2) * wpx + wpx // 2) * 12)
        assert 0 <= mid[1] <= 1 and mid[2] > 0.5, mid
        core.api(f"/api/calib/{outs[0]}", None, "DELETE")
        assert "calib" not in core.api("/api/site")["profile"]["outputs"].get(outs[0], {})
        r = core.api("/api/calib/import", {"file": str(Path(export_dir) / "calibration.json")})
        assert r["count"] == 3, r
        assert core.api("/api/site")["profile"]["outputs"][outs[0]]["calib"]["v"]
        page.screenshot(path=str(OUT / "07-check.png"))
        # Outside the desktop app the file dialog answers 400 and Studio asks for a typed path instead.
        errors[:] = [e for e in errors if "status of 400" not in e]
        print("errors:", errors)
        assert not errors, errors
        print("projection flow OK")
except Exception:
    if page:
        try:
            page.screenshot(path=str(OUT / "failed.png"))
        except Exception:
            pass
    raise
finally:
    core.stop()
