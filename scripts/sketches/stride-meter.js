// Stride meter: point the camera across a walkway so that walkers cross the picture from one side to the
// other. Two bands near the edges notice movement; they are a known distance apart along the floor (the
// variable "walkway_m", 3 metres when it is not set). The time between the two gives the walking
// speed; the bumps in movement near the floor between them count the steps, and so the stride.
// Compare with a stroll, a brisk walk and a run.

let cam, prev = null;
const W = 160, H = 120;                 // the picture is looked at this small
let state = 'wait', from = '', t0 = 0, result = null, showUntil = 0;
let steps = 0, low = true, energy = 0;
const BAND = 0.14;                     // width of each band, as a share of the picture
const VIEW = [60, 60, 1280, 960];
const PACES = [['a stroll', 1.0], ['a brisk walk', 1.7], ['a jog', 2.8], ['a sprint', 7.0]];

function setup() {
  createCanvas(1920, 1080);
  textFont('Noto Sans');
  cam = createCapture(VIDEO);
  cam.size(W, H);
  cam.hide();
}

function metres() {
  const m = Number(exhibit.get('walkway_m'));
  return m > 0.5 && m < 30 ? m : 3;
}

/** Movement in parts of the picture since the frame before: left band, right band, low middle. */
function movement() {
  cam.loadPixels();
  const px = cam.pixels;
  if (!px || px.length < W * H * 4) return null;
  const grey = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) grey[i] = px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11;
  let left = 0, right = 0, floorMid = 0;
  if (prev) {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (abs(grey[i] - prev[i]) < 28) continue;
        if (x < W * BAND) left++;
        else if (x > W * (1 - BAND)) right++;
        else if (y > H * 0.7) floorMid++;
      }
    }
  }
  prev = grey;
  const band = W * BAND * H;
  return { left: left / band, right: right / band, low: floorMid / (W * (1 - 2 * BAND) * H * 0.3) };
}

function draw() {
  background(13, 17, 23);
  const [x, y, w, h] = VIEW;
  const ready = !waitingForCamera(x, y, w, h);
  if (ready) {
    image(cam, x, y, w, h);
    noStroke();
    fill(88, 166, 255, 60);
    rect(x, y, w * BAND, h);
    rect(x + w * (1 - BAND), y, w * BAND, h);
  }
  const m = ready ? movement() : null;
  const now = millis();
  if (m) {
    const on = 0.06;
    if (state === 'wait' && now > showUntil) {
      if (m.left > on || m.right > on) {
        state = 'walk';
        from = m.left > m.right ? 'left' : 'right';
        t0 = now;
        steps = 0;
        low = true;
        energy = 0;
      }
    } else if (state === 'walk') {
      // Steps: the movement near the floor rises and falls once a step.
      energy = energy * 0.8 + m.low * 0.2;
      if (low && energy > 0.05) { steps++; low = false; }
      if (!low && energy < 0.025) low = true;
      const arrived = from === 'left' ? m.right > on : m.left > on;
      const secs = (now - t0) / 1000;
      if (arrived && secs > 0.4) {
        const speed = metres() / secs;
        result = { speed, secs, steps: max(1, steps), stride: metres() / max(1, steps) };
        exhibit.set('walk_speed', Number(speed.toFixed(2)));
        state = 'wait';
        showUntil = now + 8000;
      } else if (secs > 20) state = 'wait';
    }
  }
  // Result and the scale of paces.
  textAlign(LEFT, TOP);
  fill(230);
  textSize(34);
  if (state === 'walk') text(`Walking… ${((now - t0) / 1000).toFixed(1)} s`, 1400, 80);
  else if (result && now < showUntil) {
    textSize(64);
    text(`${result.speed.toFixed(2)} m/s`, 1400, 70);
    textSize(30);
    text(`${(result.speed * 3.6).toFixed(1)} km/h`, 1400, 150);
    text(`about ${result.steps} steps`, 1400, 200);
    text(`a stride of about ${result.stride.toFixed(2)} m`, 1400, 245);
  } else {
    fill(139, 148, 158);
    textSize(26);
    text(`Walk across, from one blue band\nto the other (${metres()} m apart).`, 1400, 80);
  }
  const top = 360, bar = 420;
  textSize(24);
  for (const [i, [name, v]] of PACES.entries()) {
    const yy = top + i * 70;
    fill(48, 54, 61);
    rect(1400, yy + 30, bar, 18, 9);
    fill(88, 166, 255);
    rect(1400, yy + 30, min(bar, (bar * v) / 7), 18, 9);
    fill(200);
    text(`${name} · ${v} m/s`, 1400, yy);
  }
  if (result && now < showUntil) {
    const xx = 1400 + min(bar, (bar * result.speed) / 7);
    fill(63, 185, 80);
    triangle(xx - 12, top - 20, xx + 12, top - 20, xx, top);
    fill(63, 185, 80);
    text('you', xx - 20, top - 52);
  }
}

/** Covers the camera's place with a note until the camera shows a picture. */
function waitingForCamera(x, y, w, h) {
  if (cam.elt.readyState >= 2) return false;
  noStroke();
  fill(22, 27, 34);
  rect(x, y, w, h);
  fill(139, 148, 158);
  textAlign(CENTER, CENTER);
  textSize(30);
  text(millis() > 12000 ? 'No camera: check that one is connected' : 'Starting the camera…', x + w / 2, y + h / 2);
  return true;
}
