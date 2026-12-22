"""Open media search against stand-ins for the libraries' APIs (their answers in the shapes the real ones give):
Openverse pictures and sounds, Wikimedia Commons, NASA (files listed per item), the Internet Archive (files in the
item's metadata), Poly Haven (a glTF model with its buffer and texture):

* searches return results with licences, terms and credit lines; "paid use is fine" leaves out NC licences;
* fetching brings files in with licence, maker, credit and source (NASA's largest picture, the Archive's video,
  Poly Haven's model in a folder with its files);
* Studio: Find open media → search → licence shown → add; the Media card shows its licence; Credits lists the
  lines and puts them on the screen.

python3 tests/e2e/openmedia_flow.py [outdir]
"""
import sys, time, json, tempfile, threading, io, struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright
from PIL import Image
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-openmedia")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/20-welcome-kiosk"


def png(color, size=(64, 48)):
    b = io.BytesIO()
    Image.new("RGB", size, color).save(b, "PNG")
    return b.getvalue()


def jpg(color, size=(320, 200)):
    b = io.BytesIO()
    Image.new("RGB", size, color).save(b, "JPEG")
    return b.getvalue()


def wav():
    n = 2205
    data = b"".join(struct.pack("<h", int(8000 * ((i // 20) % 2 - 0.5))) for i in range(n))
    return b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, 22050, 44100, 2, 16) + b"data" + struct.pack("<I", len(data)) + data


BASE = {"url": ""}
FILES = {
    "/files/moon.jpg": jpg((200, 200, 210)), "/files/moon-thumb.png": png((180, 180, 190)), "/files/tiger.jpg": jpg((220, 140, 40)),
    "/files/surf.wav": wav(), "/files/eng.jpg": jpg((90, 90, 90)), "/files/nasa-orig.jpg": jpg((10, 10, 40), (640, 400)), "/files/nasa-small.jpg": jpg((10, 10, 40), (160, 100)),
    "/archive/download/steam-1912/steam%20film.mp4": b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 64,
    "/files/lantern.gltf": json.dumps({"asset": {"version": "2.0"}, "buffers": [{"uri": "lantern.bin", "byteLength": 4}], "images": [{"uri": "textures/lantern_diff.png"}]}).encode(),
    "/files/lantern.bin": b"\x00\x00\x00\x00", "/files/lantern_diff.png": png((150, 90, 30)),
}


def answers(path, q):
    b = BASE["url"]
    if path == "/openverse/v1/images/":
        res = [
            {"id": "ov-1", "title": "Moon over the bay", "url": f"{b}/files/moon.jpg", "thumbnail": f"{b}/files/moon-thumb.png", "creator": "A. Photographer", "license": "by", "license_version": "4.0",
             "license_url": "https://creativecommons.org/licenses/by/4.0/", "foreign_landing_url": "https://example.org/moon", "width": 320, "height": 200, "filetype": "jpg", "provider": "flickr"},
            {"id": "ov-2", "title": "Tiger", "url": f"{b}/files/tiger.jpg", "thumbnail": f"{b}/files/moon-thumb.png", "creator": "B. Artist", "license": "by-nc-nd", "license_version": "2.0",
             "license_url": "https://creativecommons.org/licenses/by-nc-nd/2.0/", "foreign_landing_url": "https://example.org/tiger", "width": 320, "height": 200, "filetype": "jpg"},
        ]
        if "commercial" in q.get("license_type", [""])[0]:
            res = res[:1]
        return {"result_count": len(res), "page_count": 1, "results": res}
    if path == "/openverse/v1/audio/":
        return {"results": [{"id": "au-1", "title": "Surf", "url": f"{b}/files/surf.wav", "thumbnail": None, "creator": "C. Recordist", "license": "cc0", "license_version": "1.0",
                             "license_url": "https://creativecommons.org/publicdomain/zero/1.0/", "foreign_landing_url": "https://example.org/surf", "duration": 3200, "filetype": "wav"}]}
    if path == "/commons/w/api.php":
        return {"batchcomplete": "", "query": {"pages": {
            "101": {"pageid": 101, "ns": 6, "title": "File:Steam engine diagram.jpg", "index": 2, "imageinfo": [{"url": f"{b}/files/eng.jpg", "descriptionurl": "https://commons.example/wiki/File:Steam_engine_diagram.jpg",
                    "thumburl": f"{b}/files/moon-thumb.png", "width": 320, "height": 200, "mime": "image/jpeg", "extmetadata": {
                    "LicenseShortName": {"value": "CC BY-SA 4.0"}, "LicenseUrl": {"value": "https://creativecommons.org/licenses/by-sa/4.0"},
                    "Artist": {"value": "<a href=\"//commons.example/wiki/User:Eng\">Engineer &amp; Co</a>"}, "ImageDescription": {"value": "A <b>beam</b> engine"}}}]},
            "100": {"pageid": 100, "ns": 6, "title": "File:Old engine.jpg", "index": 1, "imageinfo": [{"url": f"{b}/files/eng.jpg", "descriptionurl": "https://commons.example/wiki/File:Old_engine.jpg",
                    "thumburl": f"{b}/files/moon-thumb.png", "width": 320, "height": 200, "mime": "image/jpeg", "extmetadata": {"LicenseShortName": {"value": "Public domain"}, "Artist": {"value": "Unknown"}}}]},
        }}}
    if path == "/nasa/search":
        return {"collection": {"items": [{"href": f"{b}/nasa/asset/as11-40-5903/collection.json", "data": [{"nasa_id": "as11-40-5903", "title": "Footprint on the Moon", "center": "JSC", "date_created": "1969-07-20T00:00:00Z", "description": "A bootprint."}],
                                          "links": [{"href": f"{b}/files/nasa-small.jpg", "rel": "preview", "render": "image"}]}]}}
    if path == "/nasa/asset/as11-40-5903/collection.json":
        return [f"{b}/files/nasa-orig.jpg".replace("nasa-orig", "as11-40-5903~orig"), f"{b}/files/nasa-small.jpg".replace("nasa-small", "as11-40-5903~small"), f"{b}/files/meta.json"]
    if path == "/archive/advancedsearch.php":
        return {"response": {"numFound": 1, "docs": [{"identifier": "steam-1912", "title": "Steam (1912)", "creator": ["Film Co"], "licenseurl": "http://creativecommons.org/publicdomain/mark/1.0/", "mediatype": "movies"}]}}
    if path == "/archive/metadata/steam-1912":
        return {"files": [{"name": "steam film.mp4", "source": "derivative", "size": "88"}, {"name": "steam-1912_meta.xml", "source": "metadata"}, {"name": "steam film.ogv", "source": "derivative", "size": "50"}]}
    if path == "/polyhaven/assets":
        return {"brass_lantern": {"name": "Brass Lantern", "tags": ["lamp", "light"], "categories": ["props"], "authors": {"Ann Modeller": "All"}, "download_count": 900},
                "wooden_chair": {"name": "Wooden Chair", "tags": ["seat"], "categories": ["furniture"], "authors": {"Ben": "All"}, "download_count": 500}}
    if path == "/polyhaven/files/brass_lantern":
        return {"gltf": {"1k": {"gltf": {"url": f"{b}/files/lantern.gltf", "size": 300, "include": {"lantern.bin": {"url": f"{b}/files/lantern.bin"}, "textures/lantern_diff.png": {"url": f"{b}/files/lantern_diff.png"}}}}}}
    return None


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        u = urlparse(self.path)
        name = u.path.replace("as11-40-5903~orig", "nasa-orig").replace("as11-40-5903~small", "nasa-small")
        if name in FILES or u.path in FILES:
            data = FILES.get(name) or FILES[u.path]
            self.send_response(200)
            self.send_header("content-length", str(len(data)))
            self.send_header("access-control-allow-origin", "*")
            self.end_headers()
            self.wfile.write(data)
            return
        a = answers(u.path, parse_qs(u.query))
        data = json.dumps(a).encode()
        self.send_response(200 if a is not None else 404)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
BASE["url"] = f"http://127.0.0.1:{server.server_address[1]}"

errors = []
doc = json.loads((EX / "exhibit.json").read_text())
core = Core(exhibit=EX, mode="serve", port=8988, env={"OPENEXHIBIT_OPENMEDIA_BASE": BASE["url"]})
try:
    rw = Path(tempfile.mkdtemp(prefix="oex-om-rw-")) / "exhibit"
    core.api("/api/project/save", {"doc": doc, "dir": str(rw)})
    search = lambda **k: core.api("/api/openmedia/search", {"query": "moon", "page": 1, **k})
    r = search(kind="image", sources=["openverse", "commons", "nasa", "smithsonian"])
    print("pictures:", [(x["sourceName"], x["title"], x["licence"]) for x in r["results"]], "problems:", r["problems"])
    titles = [x["title"] for x in r["results"]]
    assert titles == ["Moon over the bay", "Tiger", "Old engine", "Steam engine diagram", "Footprint on the Moon"], titles
    ov, tiger, old, eng, nasa = r["results"]
    assert ov["licence"] == "CC BY 4.0" and ov["credit"] == "“Moon over the bay” by A. Photographer, CC BY 4.0 (Openverse)" and ov["terms"] == {"modify": True, "commercial": True, "credit": True}
    assert tiger["terms"] == {"modify": False, "commercial": False, "credit": True}
    assert eng["creator"] == "Engineer & Co" and eng["licence"] == "CC BY-SA 4.0" and eng["description"] == "A beam engine" and old["terms"]["credit"] is False
    assert nasa["licence"] == "Public domain (NASA)" and nasa["creator"] == "JSC"
    assert r["problems"] and "api.data.gov" in r["problems"][0]["error"], r["problems"]
    paid = search(kind="image", sources=["openverse"], commercial=True)
    assert [x["title"] for x in paid["results"]] == ["Moon over the bay"], paid
    snd = search(kind="audio", sources=["openverse"])["results"]
    vid = search(kind="video", sources=["archive"])["results"]
    mdl = search(query="lantern", kind="model", sources=["polyhaven"])["results"]
    assert snd[0]["licence"] == "CC0 1.0" and abs(snd[0]["duration"] - 3.2) < 1e-6
    assert vid[0]["title"] == "Steam (1912)" and vid[0]["licence"] == "Public domain" and vid[0]["creator"] == "Film Co"
    assert [x["title"] for x in mdl] == ["Brass Lantern"] and mdl[0]["creator"] == "Ann Modeller"

    fetch = lambda res: core.api("/api/openmedia/fetch", {"result": res})
    a1 = fetch(ov)
    a2 = fetch(nasa)
    a3 = fetch(vid[0])
    a4 = fetch(mdl[0])
    for a in (a1, a2, a3, a4):
        print("fetched:", a["name"], a["kind"], a.get("licence"), a["path"])
        assert (rw / a["path"]).exists(), a
    assert a1["kind"] == "image" and a1["credit"] == ov["credit"] and a1["sourceUrl"] == "https://example.org/moon" and a1["source"] == "Openverse"
    assert a2["name"] == "as11-40-5903_orig.jpg" and Image.open(rw / a2["path"]).size == (640, 400)
    assert a3["kind"] == "video" and a3["name"] == "steam film.mp4"
    lantern_dir = (rw / a4["path"]).parent
    assert a4["kind"] == "model" and (lantern_dir / "lantern.bin").exists() and (lantern_dir / "textures" / "lantern_diff.png").exists()

    with sync_playwright() as p:
        b = browser(p)
        page = b.new_page(viewport={"width": 1500, "height": 950})
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Media'):not([disabled])", timeout=30000)
        page.click("button:has-text('Find open media')")
        page.fill(".om input[type=search]", "engine")
        page.click(".om button:has-text('Search')")
        page.wait_for_selector(".om-item:has-text('Steam engine diagram')", timeout=15000)
        page.click(".om-item:has-text('Steam engine diagram')")
        page.wait_for_selector(".om-detail .pill:has-text('CC BY-SA 4.0')")
        page.screenshot(path=str(OUT / "01-search.png"))
        page.click(".om-detail button:has-text('Add to the exhibit')")
        page.wait_for_selector(".om-detail button:has-text('In the exhibit')", timeout=15000)
        page.keyboard.press("Escape")
        page.wait_for_selector(".card:has-text('Steam engine diagram') .pill:has-text('CC BY-SA 4.0')", timeout=10000)
        page.click("button:has-text('Credits…')")
        page.wait_for_selector(".om-credits:has-text('“Steam engine diagram” by Engineer & Co, CC BY-SA 4.0 (Wikimedia Commons)')")
        page.screenshot(path=str(OUT / "02-credits.png"))
        page.click(".modal button:has-text('Put on the screen being edited')")
        page.keyboard.press("Control+s")
        time.sleep(0.8)
        d2 = core.api("/api/project")["doc"]
        assert any(l["name"] == "Credits" and "Engineer & Co" in json.dumps(l["props"]) for s in d2["scenes"] for l in s["layers"]), "credits layer"
        assert any(a.get("licence") == "CC BY-SA 4.0" and a.get("creator") == "Engineer & Co" for a in d2["assets"].values())
        b.close()
finally:
    core.stop()
    server.shutdown()

errors = [e for e in errors if "favicon" not in e]
print("errors:", errors)
assert not errors, errors
print("open media flow OK")
