// Stop-motion studio: make a little film one picture at a time. Put a model in front of the camera,
// tap "Take" (or press the space bar, or a hardware button whose rule adds 1 to the variable "take"),
// move the model a little, take again… The last picture shows faintly over the camera (onion skin),
// so the next move is easy to judge. "Play" loops the film at the speed chosen; "New film" starts
// again. Pictures stay only in this computer's memory and go when the film is cleared or the exhibit
// stops.

let cam;
const frames = [];
const MAX = 200;
let playing = false;
let shown = 0;
let fps = 8;
let flash = 0;
let lastTick = 0;

const VIEW = [60, 60, 1200, 900];          // camera (and film) on screen
const BUTTONS = {
  take: [1400, 60, 460, 200],
  play: [1400, 290, 460, 120],
  speed: [1400, 440, 460, 120],
  clear: [1400, 590, 460, 100],
};

function setup() {
  createCanvas(1920, 1080);
  textFont('Noto Sans');
  cam = createCapture(VIDEO);
  cam.size(640, 480);
  cam.hide();
  exhibit.on('take', () => take());
}

function take() {
  if (playing || cam.elt.readyState < 2) return;
  if (frames.length >= MAX) frames.shift();
  frames.push(cam.get());
  shown = frames.length - 1;
  flash = 1;
  exhibit.set('frames', frames.length);
}

function button([x, y, w, h], label, on, sub) {
  noStroke();
  fill(on ? color(31, 111, 235) : color(22, 27, 34));
  rect(x, y, w, h, 18);
  fill(230);
  textAlign(CENTER, CENTER);
  textSize(sub ? 40 : 46);
  text(label, x + w / 2, y + h / 2 - (sub ? 14 : 0));
  if (sub) {
    textSize(22);
    fill(160);
    text(sub, x + w / 2, y + h / 2 + 28);
  }
}

function draw() {
  background(13, 17, 23);
  const [x, y, w, h] = VIEW;
  if (playing && frames.length) {
    if (millis() - lastTick > 1000 / fps) {
      shown = (shown + 1) % frames.length;
      lastTick = millis();
    }
    image(frames[shown], x, y, w, h);
  } else if (!waitingForCamera(x, y, w, h)) {
    image(cam, x, y, w, h);
    if (frames.length) {
      tint(255, 90);
      image(frames[frames.length - 1], x, y, w, h);
      noTint();
    }
  }
  if (flash > 0) {
    fill(255, 255 * flash);
    rect(x, y, w, h);
    flash -= 0.12;
  }
  // The film so far, as a strip under the picture.
  const n = min(frames.length, 11);
  for (let i = 0; i < n; i++) {
    const k = frames.length - n + i;
    image(frames[k], 60 + i * 110, 980, 100, 75);
    if (playing && k === shown) {
      noFill();
      stroke(88, 166, 255);
      strokeWeight(4);
      rect(60 + i * 110, 980, 100, 75);
      noStroke();
    }
  }
  button(BUTTONS.take, playing ? 'Take' : '● Take', false, `${frames.length} picture${frames.length === 1 ? '' : 's'}`);
  button(BUTTONS.play, playing ? '■ Stop' : '▶ Play', playing);
  button(BUTTONS.speed, `${fps} pictures a second`, false);
  button(BUTTONS.clear, 'New film', false);
  fill(139, 148, 158);
  textSize(24);
  textAlign(LEFT, TOP);
  text('Move your model a little between pictures.\nSmall moves make smooth films.', 1400, 740);
}

function hit([x, y, w, h]) {
  return mouseX >= x && mouseX <= x + w && mouseY >= y && mouseY <= y + h;
}

function mousePressed() {
  if (hit(BUTTONS.take)) take();
  else if (hit(BUTTONS.play) && frames.length) {
    playing = !playing;
    shown = 0;
    lastTick = millis();
  } else if (hit(BUTTONS.speed)) fps = fps === 4 ? 8 : fps === 8 ? 12 : 4;
  else if (hit(BUTTONS.clear)) {
    frames.length = 0;
    playing = false;
    exhibit.set('frames', 0);
  }
}

function keyPressed() {
  if (key === ' ') take();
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
