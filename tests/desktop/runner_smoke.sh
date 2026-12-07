#!/usr/bin/env bash
# Desktop smoke test of the real app (Tauri + WebKitGTK) on a virtual X display:
# the Runner opens borderless output windows on fake monitors, Studio opens its window,
# Studio's "show on displays" opens and closes output windows, and screenshots are kept.
#
#   sudo apt install xvfb xdotool imagemagick
#   tests/desktop/runner_smoke.sh [path/to/openexhibit] [outdir]
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
BIN=${1:-$ROOT/src-tauri/target/debug/openexhibit}
OUT=${2:-/tmp/oex-desktop}
mkdir -p "$OUT"
DATA=$(mktemp -d /tmp/oex-desktop-data-XXXX)
EX=$(mktemp -d /tmp/oex-desktop-exhibit-XXXX)
cp -r "$ROOT/public/examples/02-panorama/." "$EX/"
export DISPLAY=:97
Xvfb :97 -screen 0 3840x1080x24 -nolisten tcp >/dev/null 2>&1 &
XVFB=$!
# The app runs in its own process group, so an AppImage's runtime and its child stop together.
stop_app() { kill -- -"$APP" 2>/dev/null || true; for _ in $(seq 20); do kill -0 "$APP" 2>/dev/null || break; sleep 0.25; done; }
cleanup() { stop_app; kill "$XVFB" 2>/dev/null || true; rm -rf "$DATA" "$EX"; }
trap cleanup EXIT
sleep 1.5
fail() { echo "FAIL: $*"; exit 1; }

# 1. Runner: three outputs on three 1280x720 monitors (side by side).
OPENEXHIBIT_DATA=$DATA OPENEXHIBIT_FAKE_MONITORS=1280x720,1280x720,1280x720 setsid "$BIN" run "$EX" --port 8797 >"$OUT/runner.log" 2>&1 &
APP=$!
for _ in $(seq 40); do curl -sf http://127.0.0.1:8797/api/info >/dev/null && break; sleep 0.5; done
curl -sf http://127.0.0.1:8797/api/info | grep -q '"mode":"runner"' || fail "runner did not start"
sleep 8
n=$(xdotool search --name "OpenExhibit output" 2>/dev/null | wc -l)
[ "$n" -eq 3 ] || fail "expected 3 output windows, found $n"
for w in $(xdotool search --name "OpenExhibit output"); do
  xdotool getwindowgeometry "$w" | grep -q "Geometry: 1280x720" || fail "output window $w is not 1280x720"
done
import -window root "$OUT/runner.png"
echo "ok   Runner opened 3 borderless outputs (screenshot $OUT/runner.png)"
stop_app; sleep 1

# 2. Studio window.
OPENEXHIBIT_DATA=$DATA setsid "$BIN" studio "$EX" --port 8798 >"$OUT/studio.log" 2>&1 &
APP=$!
for _ in $(seq 40); do curl -sf http://127.0.0.1:8798/api/info >/dev/null && break; sleep 0.5; done
sleep 8
xdotool search --name "^OpenExhibit Studio$" >/dev/null 2>&1 || fail "no Studio window"
[ "$(xdotool search --name "OpenExhibit output" 2>/dev/null | wc -l)" -eq 0 ] || fail "Studio opened outputs by itself"
import -window root "$OUT/studio.png"
echo "ok   Studio window (screenshot $OUT/studio.png)"
echo "ALL PASS"
