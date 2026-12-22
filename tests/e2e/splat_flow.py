"""Gaussian splats and OpenLift Studio's results, with a made-up OpenLift job (a planet with a ring as 3DGS PLY, a
three-frame 4D splat of the ring turning, a mesh, a half side-by-side stereo video, and a preview that must be left
out), whose folder was moved from another computer:

* the core imports the job: splats keep which way is up, the 4D sequence comes as a folder with its frames, the stereo
  video its layout; the preview is skipped; a .spz-less .ply with splat properties counts as a splat;
* the runner shows the splat (drawn by Spark: colour where the planet is), the 4D splat changes frames, and the
  stereo video shows one eye only;
* Studio's Media lists the splats with their details.

python3 tests/e2e/splat_flow.py [outdir]
"""
import sys, time, json, tempfile, struct, subprocess, shutil
from pathlib import Path
import numpy as np
from playwright.sync_api import sync_playwright
sys.path.insert(0, str(Path(__file__).parent))
from harness import Core, browser, watch_console

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/oex-splat")
OUT.mkdir(parents=True, exist_ok=True)
EX = Path(__file__).resolve().parents[2] / "public/examples/20-welcome-kiosk"
SH0 = 0.28209479177387814


def write_ply(path, xyz, rgb, scale, opacity=0.95):
    """A standard 3DGS PLY (INRIA layout, binary little endian), y pointing down as COLMAP's."""
    n = len(xyz)
    props = ["x", "y", "z", "nx", "ny", "nz", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"]
    head = "ply\nformat binary_little_endian 1.0\nelement vertex %d\n%send_header\n" % (n, "".join(f"property float {p}\n" for p in props))
    data = np.zeros((n, len(props)), dtype="<f4")
    data[:, 0:3] = xyz
    data[:, 6:9] = (np.asarray(rgb) - 0.5) / SH0
    data[:, 9] = np.log(opacity / (1 - opacity))
    data[:, 10:13] = np.log(scale)
    data[:, 13] = 1.0
    path.write_bytes(head.encode() + data.tobytes())


def planet(ring_turn=0.0, seed=3):
    rng = np.random.default_rng(seed)
    # A sphere of splats, banded colours; and a ring around it.
    u = rng.normal(size=(5000, 3))
    u /= np.linalg.norm(u, axis=1, keepdims=True)
    lat = u[:, 1]
    rgb = np.stack([0.85 + 0.1 * np.sin(lat * 9), 0.55 + 0.25 * np.sin(lat * 13 + 1), 0.25 + 0.15 * np.cos(lat * 7)], 1).clip(0, 1)
    a = rng.uniform(0, 2 * np.pi, 3000) + ring_turn
    r = rng.uniform(1.5, 2.2, 3000)
    ring = np.stack([np.cos(a) * r, rng.normal(0, 0.02, 3000), np.sin(a) * r], 1)
    ring_rgb = np.stack([0.7 + 0 * r, 0.8 + 0 * r, 0.95 + 0 * r], 1)
    # The ring marked at one side so a turn shows.
    ring_rgb[(np.cos(a - ring_turn) > 0.9)] = [0.1, 0.9, 0.3]
    xyz = np.concatenate([u, ring])
    xyz[:, 1] *= -1  # COLMAP: y down
    xyz[:, 1] -= 0.1
    return xyz, np.concatenate([rgb, ring_rgb]), 0.045


def glb_triangle(path):
    """The smallest glTF binary: one triangle."""
    pos = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0]], dtype="<f4").tobytes()
    gltf = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
            "buffers": [{"byteLength": len(pos)}], "bufferViews": [{"buffer": 0, "byteLength": len(pos)}],
            "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0, 0, 0], "max": [1, 1, 0]}]}
    js = json.dumps(gltf).encode()
    js += b" " * (-len(js) % 4)
    body = pos + b"\0" * (-len(pos) % 4)
    out = struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(body))
    out += struct.pack("<II", len(js), 0x4E4F534A) + js + struct.pack("<II", len(body), 0x004E4942) + body
    path.write_bytes(out)


# A made-up OpenLift job, made on another computer (its paths point there).
job = Path(tempfile.mkdtemp(prefix="oex-openlift-")) / "j-planet"
(job / "output" / "frames4d").mkdir(parents=True)
write_ply(job / "output" / "scene.ply", *planet())
write_ply(job / "output" / "preview.ply", *planet(seed=9))
for k in range(3):
    write_ply(job / "output" / "frames4d" / f"time_{k:05d}.ply", *planet(ring_turn=k * 2.1, seed=4 + k))
(job / "output" / "frames4d" / "sequence.json").write_text(json.dumps({"format": "openlift-4dgs-sequence/1", "frames": [f"time_{k:05d}.ply" for k in range(3)], "fps": 2, "up": "-Y"}))
glb_triangle(job / "output" / "mesh.glb")
subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=320x180:d=2", "-f", "lavfi", "-i", "color=c=blue:s=320x180:d=2",
                "-filter_complex", "[0][1]hstack", "-pix_fmt", "yuv420p", str(job / "output" / "ride_LRF_Half_SBS.mp4")], check=True)
OLD = "/home/someone/.local/share/openlift/jobs/j-planet"
art = lambda kind, rel, label, **m: {"kind": kind, "path": f"{OLD}/{rel}", "label": label, **m}
(job / "job.json").write_text(json.dumps({
    "id": "j-planet", "kind": "pipeline", "pipeline": "photos_to_splat", "title": "Ringed planet model", "status": "done", "job_dir": OLD,
    "artifacts": [art("splat", "output/preview.ply", "Preview at 300 steps", preview=True, up="+Y"), art("splat", "output/scene.ply", "Gaussian splat (8,000 splats)", up="COLMAP (-Y)"),
                  art("splat4d", "output/frames4d/sequence.json", "4D splat (3 frames)", frames=3, up="-Y"), art("mesh", "output/mesh.glb", "Mesh from splat", up="+Y"),
                  art("video", "output/ride_LRF_Half_SBS.mp4", "ride_LRF_Half_SBS.mp4", stereo="half_sbs"), art("cad", "output/part.step", "STEP")],
}))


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
doc = json.loads((EX / "exhibit.json").read_text())
core = Core(exhibit=EX, mode="serve", port=8984, monitors="1280x720")
try:
    rw = Path(tempfile.mkdtemp(prefix="oex-splat-rw-")) / "exhibit"
    core.api("/api/project/save", {"doc": doc, "dir": str(rw)})
    r = core.api("/api/project/openlift", {"path": str(job)})
    print("imported:", [(a["name"], a["kind"], a.get("up"), a.get("stereo"), a.get("frames")) for a in r["assets"]], "missing:", r["missing"])
    by = {a["name"]: a for a in r["assets"]}
    assert len(r["assets"]) == 4 and not r["missing"], r
    splat, seq, mesh, video = by["scene.ply"], by["4D splat (3 frames) (4D)"], by["mesh.glb"], by["ride_LRF_Half_SBS.mp4"]
    assert splat["kind"] == "splat" and splat["up"] == "-y" and splat["source"] == "OpenLift Studio: Ringed planet model"
    assert seq["kind"] == "splat" and seq["frames"] == 3 and seq["path"].endswith("/sequence.json") and (rw / seq["path"]).exists()
    assert mesh["kind"] == "model" and mesh["up"] == "+y" and video["stereo"] == "sbs-half"
    # A splat PLY added on its own is a splat too; a mesh PLY stays a model.
    one = core.api("/api/project/assets", {"paths": [str(job / "output" / "preview.ply")]})["assets"][0]
    assert one["kind"] == "splat", one

    # Into a scene: the splat, the 4D splat and the stereo video side by side.
    ids = {"A-splat": splat, "A-seq": seq, "A-mesh": mesh, "A-video": video}
    for k, a in ids.items():
        doc["assets"][k] = {"id": k, **{x: a[x] for x in a if x != "id"}}
    scene = next(s for s in doc["scenes"] if s["id"] == doc["screens"][0]["start"])
    W, H = doc["screens"][0]["width"], doc["screens"][0]["height"]
    def layer(lid, kind, x, props):
        return {"id": lid, "type": kind, "name": lid, "x": x, "y": 0, "w": W / 3, "h": H, "rotation": 0, "opacity": 1, "visible": True, "props": props}
    scene["layers"] = [
        layer("L-splat", "splat", 0, {"asset": "A-splat", "interactive": True, "autoRotate": 0, "up": "auto", "zoom": 1, "pitch": 15, "fov": 50, "background": "#101820", "play": True}),
        layer("L-seq", "splat", W / 3, {"asset": "A-seq", "interactive": True, "autoRotate": 0, "up": "auto", "zoom": 1, "pitch": 15, "fov": 50, "background": "#101820", "play": True}),
        layer("L-video", "video", 2 * W / 3, {"asset": "A-video", "fit": "contain", "loop": True, "autoplay": True, "volume": 0, "timeline": "", "offset": 0, "stereo": "auto"}),
    ]
    core.api("/api/project/save", {"doc": doc, "dir": str(rw)})

    with sync_playwright() as p:
        b = browser(p)
        ctx = b.new_context()
        k = ctx.new_page()
        k.set_viewport_size({"width": 1280, "height": 720})
        watch_console(k, errors)
        k.goto(core.url("/runner.html?w=out-0"))
        INFO = """(id) => { const e = window.__engine; if (!e) return null;
          for (const [sid, s] of e.screens) for (const [lid, v] of s.scene?.views ?? []) if (lid === id) return v.info ?? null;
          return null; }"""
        wait(lambda: (k.evaluate(INFO, "L-splat") or {}).get("ready") and (k.evaluate(INFO, "L-seq") or {}).get("frames") == 3, 60, page=k)
        print("splat:", k.evaluate(INFO, "L-splat"), "4D:", k.evaluate(INFO, "L-seq"))
        frames = set()
        end = time.time() + 6
        while time.time() < end and len(frames) < 2:
            k.evaluate("1")
            frames.add(k.evaluate(INFO, "L-seq")["frame"])
            time.sleep(0.2)
        assert len(frames) >= 2, frames
        time.sleep(1.5)
        k.screenshot(path=str(OUT / "01-runner.png"))
        from PIL import Image
        img = np.asarray(Image.open(OUT / "01-runner.png").convert("RGB")).astype(int)
        third = img.shape[1] // 3
        left = img[:, :third]
        bg = np.array([0x10, 0x18, 0x20])
        planet_px = (np.abs(left - bg).sum(2) > 60).mean()
        warm = ((left[..., 0] > 150) & (left[..., 2] < 120)).mean()
        print("splat: %.3f of the picture differs from the background, %.3f warm" % (planet_px, warm))
        assert planet_px > 0.04 and warm > 0.01, (planet_px, warm)
        vid = img[:, 2 * third:]
        red = ((vid[..., 0] > 180) & (vid[..., 2] < 80)).mean()
        blue = ((vid[..., 2] > 180) & (vid[..., 0] < 80)).mean()
        print("stereo video: red %.3f, blue %.3f" % (red, blue))
        assert red > 0.15 and blue < 0.005, (red, blue)

        page = ctx.new_page()
        page.set_viewport_size({"width": 1400, "height": 900})
        watch_console(page, errors)
        page.goto(core.url("/studio.html"))
        page.click(".rail button:has-text('Media'):not([disabled])", timeout=30000)
        page.click(".tabs button:has-text('Splats')")
        page.wait_for_selector(".card:has-text('scene.ply'):has-text('up -y')")
        page.wait_for_selector(".card:has-text('4D splat'):has-text('3 frames')")
        page.screenshot(path=str(OUT / "02-media.png"))
        b.close()
finally:
    core.stop()

errors = [e for e in errors if "favicon" not in e]
print("errors:", errors)
assert not errors, errors
print("splat flow OK")
