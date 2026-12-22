"""Mapping gaps: two simulated cameras that each see part of a three-projector panorama are
stitched into one picture; the alignment check finds a projector that moved and a camera that
moved, and re-aligns without measuring again; the calibration goes out as an MPCDI file and comes
back in.

python3 tests/e2e/mapping_gaps_flow.py [outdir]
"""
import io, json, struct, sys, tempfile, time, zipfile
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-mapping-gaps")
OUT.mkdir(parents=True, exist_ok=True)
errors = []
core = Core(mode="serve", port=8915)
work = Path(tempfile.mkdtemp(prefix="oex-mpcdi-"))
answer = {"path": ""}
page = None


def wait(cond, t=30, what=""):
    end = time.time() + t
    while time.time() < end:
        v = cond()
        if v:
            return v
        page.wait_for_timeout(200)
    raise AssertionError(f"timed out: {what}")


def check_rows():
    page.wait_for_selector(".proj-check-row", timeout=60000)
    return {r.locator(".grow").inner_text(): r.locator(".pill").inner_text() for r in page.locator(".proj-check-row").all()}


def run_check():
    page.click("button:has-text('Check alignment')")
    page.wait_for_selector("button:has-text('Check alignment')", timeout=90000)
    return check_rows()


try:
    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1600, "height": 1000})
        watch_console(page, errors)
        page.on("response", lambda r: errors.append(f"http {r.status}: {r.request.method} {r.url}") if r.status >= 400 and "/api/dialog" not in r.url else None)
        page.on("dialog", lambda d: d.accept(answer["path"]))
        page.goto(core.url("/studio.html"))
        page.wait_for_selector("text=OpenExhibit Studio")
        page.click("text=＋ New exhibit")
        page.fill(".modal input[type=text]", "Mapping gaps")
        page.click(".modal button.card:has-text('Linear panorama')")
        page.click(".modal button.primary:has-text('Create')")
        page.wait_for_selector(".rail button.active")
        page.click(".rail button:has-text('Mapping')")
        page.wait_for_selector(".proj-steps")

        # 1. Two cameras: the left and the right simulated camera.
        page.click(".proj-step:has-text('Calibrate')")
        page.select_option(".proj-side select >> nth=0", "sim-left")
        page.click("button:has-text('Add a camera')")
        page.select_option(".proj-side select >> nth=1", "sim-right")
        page.wait_for_function("document.querySelectorAll('.proj-cam.multi canvas.proj-cam-video').length === 2")
        page.screenshot(path=str(OUT / "01-two-cameras.png"))
        page.click("button:has-text('Measure 3 outputs')")
        page.wait_for_selector("button:has-text('Next: content area')", timeout=240000)
        page.screenshot(path=str(OUT / "02-stitched.png"))
        sess = core.api("/api/calib/session")
        assert len(sess["cameras"]) == 2 and all(c["H"] for c in sess["cameras"]), sess.get("cameras")
        assert sess["camera"]["w"] > 1200, sess["camera"]
        assert len(sess["captured"]) == 3, [c["id"] for c in sess["captured"]]
        cams_used = sorted({c["raws"][0]["camera"] for c in sess["captured"]})
        assert any(len(c["raws"]) == 2 for c in sess["captured"]), "the middle projector is seen by both cameras"
        assert cams_used == [0, 1], cams_used
        seen = page.locator(".proj-result .small").all_inner_texts()
        assert all(int(s.split()[0]) > 85 for s in seen), seen

        # 2. Content area and apply.
        page.click("button:has-text('Next: content area')")
        page.wait_for_selector(".proj-area .proj-handle.corner")
        page.click("button:has-text('Apply to the outputs')")
        page.wait_for_selector("text=every measured output now plays", timeout=30000)
        site = core.api("/api/site")
        outs = [o["id"] for o in site["installation"]["outputs"]]
        names = {o["id"]: o["name"] for o in site["installation"]["outputs"]}
        versions = {i: site["profile"]["outputs"][i]["calib"]["v"] for i in outs}

        # 3. Alignment check: everything in place.
        page.click(".proj-step:has-text('Check & export')")
        rows = run_check()
        page.screenshot(path=str(OUT / "03-check-ok.png"))
        assert all(v == "in place" for v in rows.values()), rows

        # 4. The middle projector moves; the check finds it and re-aligns it.
        page.evaluate(f"globalThis.__oexSim.nudge({json.dumps(outs[1])}, 3, -2)")
        rows = run_check()
        page.screenshot(path=str(OUT / "04-moved.png"))
        assert rows[names[outs[1]]].startswith("moved"), rows
        assert rows[names[outs[0]]] == "in place" and rows[names[outs[2]]] == "in place", rows
        page.click("button:has-text('Re-align 1 output')")
        page.wait_for_selector("text=Re-aligned 1 output", timeout=30000)
        site = core.api("/api/site")
        now = {i: site["profile"]["outputs"][i]["calib"]["v"] for i in outs}
        assert now[outs[1]] != versions[outs[1]], "the moved projector has a new map"
        rows = run_check()
        assert all(v == "in place" for v in rows.values()), rows

        # 5. The left camera moves: the check says so and takes its new position.
        page.evaluate("globalThis.__oexSim.moveCamera('left', 4, 3)")
        rows = run_check()
        page.screenshot(path=str(OUT / "05-camera-moved.png"))
        # Every projector is also seen by a camera that stayed put, so they all count as in place.
        assert all(v in ("in place", "camera moved") for v in rows.values()), rows
        assert page.locator("text=everything it sees shifted the same way").count() == 1, rows
        page.click("button:has-text('Use the camera’s new position')")
        page.wait_for_selector("text=new position is now the reference", timeout=30000)
        assert core.api("/api/site")["profile"]["outputs"][outs[0]]["calib"]["v"] == now[outs[0]], "maps unchanged"
        rows = run_check()
        assert all(v == "in place" for v in rows.values()), rows

        # 6. MPCDI out: three regions with warp, blend and black-level maps.
        mp = work / "wall.mpcdi"
        page.click("button:has-text('Export MPCDI')")
        page.select_option(".modal select >> nth=0", "2")
        answer["path"] = str(mp)
        page.click(".modal button.primary:has-text('Save')")
        page.wait_for_selector("text=Saved 3 regions", timeout=60000)
        z = zipfile.ZipFile(mp)
        xml = z.read("mpcdi.xml").decode()
        assert 'profile="2d"' in xml and xml.count("<region ") == 3 and xml.count("<fileset ") == 3, xml[:500]
        pfms = [n for n in z.namelist() if n.endswith(".pfm")]
        assert len(pfms) == 3, z.namelist()
        data = z.read(pfms[1])
        head = data.split(b"\n", 3)
        w, h = map(int, head[1].split())
        assert head[0] == b"PF" and (w, h) == (960, 540), head[:3]
        mid = struct.unpack_from("<3f", head[3], ((h // 2) * w + w // 2) * 12)
        assert 0.2 < mid[0] < 0.8 and 0.2 < mid[1] < 0.8, mid
        from PIL import Image
        alpha = Image.open(io.BytesIO(z.read([n for n in z.namelist() if n.startswith("AlphaMap~")][1])))
        assert alpha.size == (960, 540), alpha.size
        a = alpha.convert("I").getpixel((480, 270))
        assert a > 0.5 * (65535 if alpha.mode.startswith("I") else 255), (alpha.mode, a)

        # 7. MPCDI in: remove a map, import the file again; the region lands on its output by name.
        before = core.api(f"/api/calib/{outs[0]}")
        core.api(f"/api/calib/{outs[0]}", None, "DELETE")
        page.click("button:has-text('Import MPCDI')")
        page.wait_for_selector(".mpcdi-regions tbody tr")
        assert page.locator(".mpcdi-regions tbody tr").count() == 3
        page.screenshot(path=str(OUT / "06-import.png"))
        page.click(".modal button.primary:has-text('Import')")
        page.wait_for_selector("text=Imported 3 regions", timeout=60000)
        after = core.api(f"/api/calib/{outs[0]}")
        assert after["info"]["area"] == "mpcdi", after["info"]
        import base64
        def floats(m, k):
            raw = base64.b64decode(m["map"][k])
            return struct.unpack(f"<{len(raw) // 4}f", raw)
        bm, am = before["map"], after["map"]
        bu, au = floats(before, "uv"), floats(after, "uv")
        # Compare content positions at the middle of the picture (both maps sample the same raster).
        def at(m, uv, fx, fy):
            i, j = round(fx * (m["cols"] - 1)), round(fy * (m["rows"] - 1))
            k = (j * m["cols"] + i) * 2
            return uv[k], uv[k + 1]
        for fx, fy in [(0.5, 0.5), (0.25, 0.4), (0.75, 0.6)]:
            u0, v0 = at(bm, bu, fx, fy)
            u1, v1 = at(am, au, fx, fy)
            assert abs(u0 - u1) < 0.004 and abs(v0 - v1) < 0.004, (fx, fy, (u0, v0), (u1, v1))
        assert core.api("/api/site")["profile"]["outputs"][outs[0]]["calib"]["v"]
        page.screenshot(path=str(OUT / "07-imported.png"))
        page.evaluate("globalThis.__oexSim.reset()")
        errors[:] = [e for e in errors if "status of 400" not in e]
        print("errors:", errors)
        assert not errors, errors
        print("mapping gaps flow OK")
except Exception:
    if page:
        try:
            page.screenshot(path=str(OUT / "failed.png"))
        except Exception:
            pass
    raise
finally:
    core.stop()
