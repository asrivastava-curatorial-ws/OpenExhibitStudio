"""Story worlds on the 29-island-of-makers example (a made-up island of lens-makers):

* Studio's Story workspace: the 38 entries by kind and by search; an entry's page, a link in its text and back;
  text with a link to an entry not yet made, made from its link; its kind and a relation set in the inspector; a
  marker added on the map and linked to it; dated entries added to the timeline; the family tree, the relations
  graph and the board; all saved;
* the kiosk: tapping the lantern on the map opens its page (a rule hears its name); a link in its text, back, a
  related entry, close; the map moves and zooms; the timeline, the family tree and the graph open their entries;
  the encyclopedia shows one kind; media actions open an entry by name and go back to the start.

python3 tests/e2e/story_flow.py [outdir]
"""
import sys, time, json, tempfile, zipfile
from pathlib import Path
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-story-e2e")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/29-island-of-makers"
doc = json.loads((EX / "exhibit.json").read_text())


def wait(fn, seconds=15, step=0.25, page=None):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            for p in (page if isinstance(page, list) else [page] if page else []):
                p.evaluate("1")
            last = fn()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f"timed out; last: {last}")


# A rule hears which entry the map's explorer opens.
scene_of = {s["name"]: s for s in doc["scenes"]}
layer_of = {name: next(l for l in s["layers"] if l["type"] == "story") for name, s in scene_of.items()}
doc["variables"].append({"name": "opened", "value": ""})
doc["rules"].append({"id": "R-opened", "name": "Remember what was opened", "enabled": True, "when": {"type": "change", "layer": layer_of["Map"]["id"]},
                     "if": [], "do": [{"type": "set", "var": "opened", "value": {"event": True}}]})

VIEW = """() => { const e = window.__engine; if (!e) return null;
  for (const [sid, s] of e.screens) for (const [id, v] of s.scene?.views ?? []) if (v.layer.type === 'story' && v.object.visible)
    return { id, mode: v.layer.props.mode, stack: v.stack, view: v.view, focus: v.focus, kind: v.kind,
             spots: v.spots.map((q) => [q.key ?? '', q.at ? q.at.map(Math.round) : null]) };
  return null; }"""

errors = []
core = Core(exhibit=EX, mode="serve", port=8976, monitors="1920x1080")
try:
    core.api("/api/project/save", {"doc": doc, "dir": str(Path(tempfile.mkdtemp(prefix="oex-story-rw-")) / "exhibit")})
    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context(viewport={"width": 1600, "height": 900})
        page = ctx.new_page()
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Story'):not([disabled])", timeout=30000)
        page.wait_for_selector(".sy-ws", timeout=20000)
        cards = page.locator(".sy-grid .sy-card")
        assert cards.count() == 38, cards.count()
        page.click(".sy-kinds button:has-text('Person')")
        assert cards.count() == 10, cards.count()
        page.click(".sy-kinds button:has-text('All')")
        page.fill(".sy-entries input[type=search]", "lantern")
        found = page.locator(".sy-grid .sy-card-name").all_inner_texts()
        print("search 'lantern':", found)
        assert "Great Lantern" in found and len(found) < 38
        page.screenshot(path=str(OUT / "01-entries.png"))

        # An entry's page, a link in its text, back.
        page.click(".sy-grid .sy-card:has(.sy-card-name:text-is('Great Lantern'))")
        page.wait_for_selector(".sy-page h1:text-is('Great Lantern')")
        links = page.locator(".sy-body .sy-link").all_inner_texts()
        print("links:", links)
        assert "Tamsin Valen" in links and "Ring lens" in links
        page.click(".sy-body .sy-link:text-is('Tamsin Valen')")
        page.wait_for_selector(".sy-page h1:text-is('Tamsin Valen')")
        page.click(".sy-page .sy-bar button:has-text('Back')")
        page.wait_for_selector(".sy-page h1:text-is('Great Lantern')")
        page.screenshot(path=str(OUT / "02-entry.png"))

        # Text with a link to an entry not made yet; the link makes it.
        page.click(".sy-page button:has-text('Edit text')")
        ed = page.locator(".sy-editor")
        ed.fill(ed.input_value() + "\n\nIts first keepers wrote the [[Keepers Log]].")
        page.click(".sy-page button:has-text('Done')")
        page.click(".sy-link.missing:text-is('Keepers Log')")
        page.wait_for_selector(".sy-page h1:text-is('Keepers Log')")
        # Its kind and a relation, in the inspector.
        page.locator(".sy-side label.field:has(> span:text-is('Kind')) select").select_option("object")
        page.fill(".sy-side .sy-relrow input[list='sy-rel-labels']", "kept at")
        page.locator(".sy-side .sy-relrow:has(input[list='sy-rel-labels']) select").select_option("SE-lantern")
        page.wait_for_selector(".sy-side .sy-relrow i:text-is('kept at')")
        page.wait_for_selector(".sy-page .sy-rel:has-text('kept at')")
        page.screenshot(path=str(OUT / "03-new-entry.png"))

        # The map: a marker added and linked to the new entry.
        page.click(".sy-nav:has-text('Sereth and the Grey Expanse')")
        page.wait_for_selector(".sy-map .sy-mapimg")
        items = page.locator(".sy-mapsvg [data-item]")
        assert items.count() == 18, items.count()
        page.click(".sy-bar button:has-text('Marker')")
        mb = page.locator(".sy-map").bounding_box()
        page.mouse.click(mb["x"] + mb["width"] * 0.45, mb["y"] + mb["height"] * 0.6)
        wait(lambda: items.count() == 19, 5, page=page)
        page.locator(".sy-mapside label.field:has(> span:text-is('Entry')) select").select_option(label="⚙ Keepers Log")
        page.wait_for_selector(".sy-mapsvg text:text-is('Keepers Log')")
        page.screenshot(path=str(OUT / "04-map.png"))

        # The timeline gains the dated entries not on it yet.
        page.click(".sy-nav:has-text('Sereth, years 90–245')")
        page.wait_for_selector(".sy-tl svg")
        before = page.locator(".sy-tlitem").count()
        page.click(".sy-bar button:has-text('Dated entries')")
        wait(lambda: page.locator(".sy-tlitem").count() > before, 5, page=page)
        print("timeline items:", before, "→", page.locator(".sy-tlitem").count())
        assert before == 23
        page.screenshot(path=str(OUT / "05-timeline.png"))

        page.click(".sy-nav:has-text('The Valen family')")
        page.wait_for_selector(".sy-tree svg")
        assert page.locator(".sy-node").count() == 7, page.locator(".sy-node").count()
        page.screenshot(path=str(OUT / "06-tree.png"))
        page.click(".sy-nav:has-text('Makers and their works')")
        page.wait_for_selector(".sy-graph svg")
        assert page.locator(".sy-gnode").count() == 21, page.locator(".sy-gnode").count()
        page.screenshot(path=str(OUT / "07-graph.png"))
        page.click(".sy-nav:has-text('Gallery plan')")
        page.wait_for_selector(".sy-board")
        assert page.locator(".sy-bcard").count() == 11
        page.screenshot(path=str(OUT / "08-board.png"))

        page.keyboard.press("Control+s")
        time.sleep(0.8)
        saved = core.api("/api/project")["doc"]["stories"][0]
        new = next(e for e in saved["entries"] if e["name"] == "Keepers Log")
        assert new["kind"] == "object"
        assert any(r["from"] == new["id"] and r["to"] == "SE-lantern" and r["label"] == "kept at" for r in saved["relations"])
        assert any(i.get("entry") == new["id"] for i in saved["maps"][0]["items"])
        assert "[[Keepers Log]]" in next(e for e in saved["entries"] if e["id"] == "SE-lantern")["body"]
        print("saved: entries", len(saved["entries"]), "relations", len(saved["relations"]), "timeline", len(saved["timelines"][0]["items"]))

        # The kiosk.
        k = ctx.new_page()
        watch_console(k, errors)
        k.set_viewport_size({"width": 1920, "height": 1080})
        k.goto(core.url("/runner.html?w=out-0"))

        def view():
            return k.evaluate(VIEW)

        def spot(key):
            v = view()
            return next((at for kk, at in (v or {}).get("spots", []) if kk == key), None)

        def tap(key):
            at = wait(lambda: spot(key), 10, page=k)
            k.mouse.click(at[0], at[1])

        def top():
            v = view()
            return v["stack"][-1] if v and v["stack"] else None

        wait(lambda: (view() or {}).get("mode") == "map" and spot("entry:SE-lantern"), 40, page=k)
        k.screenshot(path=str(OUT / "10-kiosk-map.png"))
        tap("entry:SE-lantern")
        wait(lambda: top() == "SE-lantern", 5, page=k)
        wait(lambda: core.api("/api/session")["vars"].get("opened") == "Great Lantern", 5, page=k)
        time.sleep(0.3)
        k.screenshot(path=str(OUT / "11-kiosk-lantern.png"))
        tap("link:SE-tamsin")
        wait(lambda: top() == "SE-tamsin", 5, page=k)
        tap("back")
        wait(lambda: top() == "SE-lantern", 5, page=k)
        tap("chip:SE-ringlens")
        wait(lambda: top() == "SE-ringlens", 5, page=k)
        tap("close")
        wait(lambda: view()["stack"] == [], 5, page=k)

        # Drag the map, zoom in, fit again.
        v0 = view()["view"]
        k.mouse.move(700, 500)
        k.mouse.down()
        for i in range(1, 11):
            k.mouse.move(700 - 20 * i, 500)
            k.evaluate("1")
        k.mouse.up()
        v1 = wait(lambda: view()["view"] if abs(view()["view"]["x"] - (v0["x"] - 200)) < 6 else None, 5, page=k)
        tap("zoom-in")
        v2 = wait(lambda: view()["view"] if abs(view()["view"]["z"] / v1["z"] - 1.5) < 0.01 else None, 5, page=k)
        tap("fit")
        wait(lambda: abs(view()["view"]["z"] - v0["z"]) < 1e-6, 5, page=k)
        print("map moved:", round(v0["x"]), "→", round(v1["x"]), "zoom", round(v1["z"], 3), "→", round(v2["z"], 3))

        bw = (1920 - 80 - 4 * 18) / 5

        def tab(i, mode):
            k.mouse.click(40 + i * (bw + 18) + bw / 2, 1080 - 90 + 38)
            wait(lambda: (view() or {}).get("mode") == mode, 10, page=k)

        tab(1, "timeline")
        tap("entry:SE-orin")
        wait(lambda: top() == "SE-orin", 5, page=k)
        tap("close")
        time.sleep(0.3)
        k.screenshot(path=str(OUT / "12-kiosk-timeline.png"))
        tab(2, "tree")
        tap("entry:SE-lio")
        wait(lambda: top() == "SE-lio", 5, page=k)
        tap("close")
        tab(3, "graph")
        tap("entry:SE-kestrel")
        wait(lambda: top() == "SE-kestrel", 5, page=k)
        tap("close")
        wait(lambda: view()["focus"] == "SE-kestrel", 5, page=k)
        time.sleep(0.3)
        k.screenshot(path=str(OUT / "13-kiosk-graph-focus.png"))
        tab(4, "wiki")
        tap("kind:place")
        wait(lambda: view()["kind"] == "place", 5, page=k)
        places = {e["id"] for e in saved["entries"] if e["kind"] == "place"}
        shown = [kk[6:] for kk, _ in view()["spots"] if kk.startswith("entry:")]
        print("places shown:", len(shown))
        assert shown and all(x in places for x in shown), shown
        k.screenshot(path=str(OUT / "14-kiosk-places.png"))
        # Media actions: open an entry by its name; back to the start.
        wiki = layer_of["Encyclopedia"]["id"]
        core.api("/api/session/actions", {"actions": [{"type": "media", "layer": wiki, "command": "gotoStop", "frame": "Kestrel"}]})
        wait(lambda: top() == "SE-kestrel", 5, page=k)
        core.api("/api/session/actions", {"actions": [{"type": "media", "layer": wiki, "command": "restart"}]})
        wait(lambda: view()["stack"] == [] and view()["kind"] == "", 5, page=k)
        k.close()

        # Studio again: a kind of entry of our own; a timeline explorer put on a screen.
        page.bring_to_front()
        page.click(".sy-navfoot button:has-text('Kinds of entries')")
        page.click(".modal button:has-text('＋ Kind')")
        rows = page.locator(".modal .sy-kindrow")
        assert rows.count() == 7, rows.count()
        page.keyboard.press("Escape")
        page.click(".sy-nav:has-text('Entries and wiki')")
        page.wait_for_selector(".sy-kinds button:has-text('New kind')")
        page.click(".sy-navfoot button:has-text('Put on a screen')")
        page.locator(".modal select").first.select_option("timeline")
        page.click(".modal button.primary:has-text('Add')")
        page.wait_for_selector(".rail button.active:has-text('Screens')", timeout=10000)
        page.keyboard.press("Control+s")
        time.sleep(0.8)
        d2 = core.api("/api/project")["doc"]
        added = [l for sc in d2["scenes"] for l in sc["layers"] if l["type"] == "story" and l["props"].get("mode") == "timeline"]
        assert len(added) == 2, [l["name"] for l in added]
        assert any(k2["name"] == "New kind" for k2 in d2["stories"][0]["kinds"])
        page.screenshot(path=str(OUT / "09-on-a-screen.png"))

        # Export the story with its media, import it again; save it as a web page.
        downloads = []
        page.on("download", lambda dl: downloads.append(dl))
        page.click(".rail button:has-text('Story'):not([disabled])")
        page.wait_for_selector(".sy-ws")
        page.click(".sy-navfoot button:has-text('Export')")
        wait(lambda: len(downloads) >= 1, 20, page=page)
        zpath = OUT / "story.zip"
        downloads[0].save_as(str(zpath))
        with zipfile.ZipFile(zpath) as z:
            names = z.namelist()
            meta = json.loads(z.read("story.json"))
        print("story.zip:", names)
        assert "media/sereth-map.jpg" in names and meta["format"] == "openexhibit-story" and len(meta["story"]["entries"]) == 39
        with page.expect_file_chooser() as fc:
            page.click(".sy-navfoot button:has-text('Import')")
        fc.value.set_files(str(zpath))
        wait(lambda: page.locator(".sy-storybar select option").count() == 2, 10, page=page)
        assert page.locator(".sy-grid .sy-card").count() == 39
        page.click(".sy-navfoot button:has-text('web page')")
        wait(lambda: len(downloads) >= 2, 20, page=page)
        site = OUT / "site"
        downloads[1].save_as(str(OUT / "site.zip"))
        with zipfile.ZipFile(OUT / "site.zip") as z:
            z.extractall(site)
        html = (site / "index.html").read_text()
        assert html.count("<article") == 39 and 'href="#e-SE-lantern"' in html and "<svg viewBox" in html, html[:300]
        wp = ctx.new_page()
        wp.goto((site / "index.html").as_uri())
        wp.screenshot(path=str(OUT / "15-web-page.png"))
        wp.goto((site / "index.html").as_uri() + "#e-SE-lantern")
        wp.screenshot(path=str(OUT / "16-web-entry.png"))
        page.keyboard.press("Control+s")
        time.sleep(0.8)
        d3 = core.api("/api/project")["doc"]
        assert len(d3["stories"]) == 2 and d3["stories"][1]["maps"][0]["image"] in d3["assets"]
        print("imported:", d3["stories"][1]["name"], len(d3["stories"][1]["entries"]), "entries")
        b.close()
finally:
    core.stop()

errors = [e for e in errors if "favicon" not in e]
print("errors:", errors)
assert not errors, errors
print("story flow OK")
