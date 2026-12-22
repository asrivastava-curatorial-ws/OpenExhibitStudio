// Jump replay: tap "Jump!", jump when the countdown ends, then watch it again four times slower with a
// clock in hundredths of a second. Step through with ◀ ▶ (or the arrow keys) and tap "Feet off" and
// "Feet down" at the right pictures: the screen gives your time in the air, and how high that means
// you jumped (height = g t² / 8). The camera should see the jumper from head to feet.

let cam;
let state = 'live';         // live, count, record, replay
let t0 = 0;
let clip = [];              // { img, at } pictures of the jump
let pos = 0;                // replay position (index, fractional)
let paused = false;
let off = -1, down = -1;    // marked pictures
const SECONDS = 2.5;
const VIEW = [60, 60, 1280, 960];
const B = {
  go: [1400, 60, 460, 170],
  back: [1400, 260, 220, 110], fwd: [1640, 260, 220, 110],
  pause: [1400, 390, 460, 100],
  off: [1400, 520, 220, 110], down: [1640, 520, 220, 110],
};

function setup() {
  createCanvas(1920, 1080);
  textFont('Noto Sans');
  cam = createCapture(VIDEO);
  cam.size(400, 300);
  cam.hide();
}

function button([x, y, w, h], label, on) {
  noStroke();
  fill(on ? color(31, 111, 235) : color(22, 27, 34));
  rect(x, y, w, h, 18);
  fill(230);
  textAlign(CENTER, CENTER);
  textSize(36);
  text(label, x + w / 2, y + h / 2);
}

function airtime() {
  if (off < 0 || down <= off) return null;
  return (clip[down].at - clip[off].at) / 1000;
}

function draw() {
  background(13, 17, 23);
  const [x, y, w, h] = VIEW;
  const now = millis();
  if (state === 'live' && waitingForCamera(x, y, w, h)) {
    // nothing to replay yet
  } else if (state === 'count') {
    image(cam, x, y, w, h);
    const left = 3 - floor((now - t0) / 1000);
    fill(255);
    textAlign(CENTER, CENTER);
    textSize(260);
    text(left > 0 ? left : 'JUMP!', x + w / 2, y + h / 2);
    if (left <= 0) {
      state = 'record';
      clip = [];
      t0 = now;
    }
  } else if (state === 'record') {
    if (cam.elt.readyState >= 2) clip.push({ img: cam.get(), at: now - t0 });
    image(cam, x, y, w, h);
    fill(248, 81, 73);
    circle(x + 40, y + 40, 30);
    if (now - t0 > SECONDS * 1000) {
      state = 'replay';
      pos = 0;
      paused = false;
      off = down = -1;
    }
  } else if (state === 'replay' && clip.length) {
    // Four times slower than life: advance by real time / 4 between pictures.
    if (!paused) {
      const step = (deltaTime / 4) / (clip[clip.length - 1].at / clip.length || 33);
      pos = (pos + step) % clip.length;
    }
    const k = floor(pos);
    image(clip[k].img, x, y, w, h);
    fill(0, 160);
    rect(x, y + h - 110, w, 110);
    fill(255);
    textAlign(LEFT, CENTER);
    textSize(64);
    text(`${(clip[k].at / 1000).toFixed(2)} s`, x + 30, y + h - 55);
    textSize(28);
    textAlign(RIGHT, CENTER);
    text(`picture ${k + 1} of ${clip.length} · ¼ speed`, x + w - 30, y + h - 55);
  } else {
    image(cam, x, y, w, h);
  }
  button(B.go, state === 'replay' ? 'Jump again' : 'Jump!', state === 'count' || state === 'record');
  if (state === 'replay') {
    button(B.back, '◀', false);
    button(B.fwd, '▶', false);
    button(B.pause, paused ? 'Play' : 'Pause', paused);
    button(B.off, 'Feet off', off >= 0);
    button(B.down, 'Feet down', down >= 0);
    const t = airtime();
    fill(230);
    textAlign(LEFT, TOP);
    textSize(30);
    if (t) {
      const height = (9.81 * t * t) / 8;
      text(`In the air: ${t.toFixed(2)} s`, 1400, 680);
      text(`So you rose about ${(height * 100).toFixed(0)} cm`, 1400, 730);
      exhibit.set('airtime', Number(t.toFixed(2)));
    } else {
      fill(139, 148, 158);
      textSize(24);
      text(off >= 0 && down >= 0 ? '"Feet down" has to come after\n"Feet off": step on and mark it again.' : 'Pause at the picture where your feet\nleave the floor: "Feet off".\nThen where they touch it: "Feet down".', 1400, 680);
    }
  } else {
    fill(139, 148, 158);
    textAlign(LEFT, TOP);
    textSize(26);
    text('Stand where the camera sees you\nfrom head to feet, tap Jump!\nand jump when it says so.', 1400, 280);
  }
}

function hit([x, y, w, h]) {
  return mouseX >= x && mouseX <= x + w && mouseY >= y && mouseY <= y + h;
}

function stepBy(n) {
  paused = true;
  pos = (floor(pos) + n + clip.length) % clip.length;
}

function mousePressed() {
  if (hit(B.go) && state !== 'count' && state !== 'record' && cam.elt.readyState >= 2) {
    state = 'count';
    t0 = millis();
  } else if (state === 'replay') {
    if (hit(B.back)) stepBy(-1);
    else if (hit(B.fwd)) stepBy(1);
    else if (hit(B.pause)) paused = !paused;
    else if (hit(B.off)) off = floor(pos);
    else if (hit(B.down)) down = floor(pos);
  }
}

function keyPressed() {
  if (state !== 'replay') return;
  if (keyCode === LEFT_ARROW) stepBy(-1);
  if (keyCode === RIGHT_ARROW) stepBy(1);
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
