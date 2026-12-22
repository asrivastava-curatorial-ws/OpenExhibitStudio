// Kaleidoscope light painting: drag a finger (or the mouse) and the stroke is drawn again in every
// slice of the circle, mirrored, in light that adds up where strokes cross and fades slowly away.
// Several fingers paint in several colours. Double-tap to start again. The number of slices follows
// the exhibit variable "slices" (6 when it is not set); the buttons below the circle change it.

let paint;                 // the painting: strokes stay on it and fade
let hue = 200;
const last = new Map();    // where each finger was in the frame before
const CHOICES = [4, 6, 8, 12];

function slices() {
  const n = Number(exhibit.get('slices'));
  return n >= 2 && n <= 24 ? Math.round(n) : 6;
}

function setup() {
  createCanvas(1920, 1080);
  paint = createGraphics(width, height);
  paint.background(0);
  textFont('Noto Sans');
}

/** The buttons for the number of slices: [x, y, w, h, n]. */
function buttons() {
  return CHOICES.map((n, i) => [width / 2 - 250 + i * 130, height - 92, 110, 64, n]);
}

function brush(x0, y0, x1, y1, hue) {
  const n = slices();
  const h = Math.round(hue) % 360; // CSS colours in p5 take whole degrees
  const cx = width / 2, cy = height / 2;
  const g = paint.drawingContext;
  paint.push();
  paint.blendMode(ADD);
  paint.translate(cx, cy);
  g.shadowBlur = 16;
  g.shadowColor = `hsl(${h}, 100%, 50%)`;
  paint.stroke(`hsla(${h}, 100%, 52%, 0.7)`);
  paint.strokeWeight(6);
  for (let i = 0; i < n; i++) {
    paint.push();
    paint.rotate((TWO_PI * i) / n);
    paint.line(x0 - cx, y0 - cy, x1 - cx, y1 - cy);
    paint.scale(1, -1); // the mirror image in the same slice
    paint.line(x0 - cx, y0 - cy, x1 - cx, y1 - cy);
    paint.pop();
  }
  g.shadowBlur = 0;
  paint.pop();
}

function draw() {
  // Light fades slowly, as on a long-exposure photograph.
  paint.push();
  paint.blendMode(BLEND);
  paint.noStroke();
  paint.fill(0, 0, 0, 7);
  paint.rect(0, 0, width, height);
  // Small fades leave a faint trace behind (they round away to nothing): take that off too, now and then.
  if (frameCount % 4 === 0) {
    paint.blendMode(DIFFERENCE);
    paint.fill(2);
    paint.rect(0, 0, width, height);
  }
  paint.pop();
  hue = (hue + 0.5) % 360;
  const fingers = touches.length ? touches : mouseIsPressed ? [{ x: mouseX, y: mouseY, id: 'mouse' }] : [];
  const seen = new Set();
  fingers.forEach((t, i) => {
    seen.add(t.id);
    const before = last.get(t.id);
    if (before && !onButton(t.x, t.y)) brush(before.x, before.y, t.x, t.y, (hue + i * 110) % 360);
    last.set(t.id, { x: t.x, y: t.y });
  });
  for (const id of [...last.keys()]) if (!seen.has(id)) last.delete(id);
  image(paint, 0, 0);
  // The slices, faintly, and the controls.
  const n = slices();
  stroke(255, 18);
  strokeWeight(1);
  for (let i = 0; i < n; i++) {
    const a = (TWO_PI * i) / n;
    line(width / 2, height / 2, width / 2 + cos(a) * 520, height / 2 + sin(a) * 520);
  }
  noStroke();
  textAlign(CENTER, CENTER);
  for (const [x, y, w, h, k] of buttons()) {
    fill(k === n ? color(31, 111, 235) : color(22, 27, 34, 220));
    rect(x, y, w, h, 12);
    fill(230);
    textSize(26);
    text(`${k}`, x + w / 2, y + h / 2);
  }
  fill(139, 148, 158);
  textSize(26);
  textAlign(RIGHT, CENTER);
  const [bx, by, , bh] = buttons()[0];
  text('Slices', bx - 24, by + bh / 2);
  textAlign(CENTER, TOP);
  text('Draw with one finger or several: every stroke is mirrored round the circle', width / 2, 40);
  textAlign(RIGHT, BOTTOM);
  textSize(22);
  text('Double-tap to start again', width - 40, height - 30);
}

function onButton(x, y) {
  return buttons().some(([bx, by, w, h]) => x >= bx && x <= bx + w && y >= by && y <= by + h);
}

function mousePressed() {
  for (const [x, y, w, h, n] of buttons()) {
    if (mouseX >= x && mouseX <= x + w && mouseY >= y && mouseY <= y + h) exhibit.set('slices', n);
  }
}

function doubleClicked() {
  paint.background(0);
}
