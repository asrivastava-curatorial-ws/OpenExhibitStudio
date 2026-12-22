// Photo mosaic: every visitor adds a photo, and together the photos make a big picture — here a sun
// setting over the sea, drawn by the code (to use a picture of the exhibit instead, set TARGET to its
// file name). Each photo goes to the free tile whose colour it is closest to, and is tinted toward that
// colour, so the picture comes out as more photos arrive. Photos stay only in this computer's memory:
// they go when the exhibit stops.

const TARGET = '';            // a picture of the exhibit, or '' for the sunset drawn below
const COLS = 32, ROWS = 18, TILE = 60;
let cam, target, goal = [], tiles = [], count = 0, flash = 0, countdown = 0, t0 = 0;
const B = { add: [1400, 680, 460, 160] };
const CAM_Y = 300;

function preload() {
  if (TARGET) target = loadImage(TARGET);
}

function sunset() {
  const g = createGraphics(COLS, ROWS);
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const sky = y < ROWS * 0.55;
      const d = dist(x, y, COLS / 2, ROWS * 0.5);
      let c;
      if (sky) c = d < 3.2 ? color(255, 214, 120) : lerpColor(color(255, 140, 70), color(70, 40, 110), y / (ROWS * 0.55));
      else c = lerpColor(color(250, 120, 60), color(20, 40, 90), (y - ROWS * 0.55) / (ROWS * 0.45) + ((x * 7 + y * 3) % 5) * 0.03);
      g.set(x, y, c);
    }
  }
  g.updatePixels();
  return g;
}

function setup() {
  createCanvas(1920, 1080);
  textFont('Noto Sans');
  cam = createCapture(VIDEO);
  cam.size(320, 240);
  cam.hide();
  const small = target ? (target.resize(COLS, ROWS), target) : sunset();
  small.loadPixels();
  for (let i = 0; i < COLS * ROWS; i++) {
    goal.push([small.pixels[i * 4], small.pixels[i * 4 + 1], small.pixels[i * 4 + 2]]);
    tiles.push(null);
  }
}

/** The average colour of a picture. */
function average(img) {
  img.loadPixels();
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < img.pixels.length; i += 16) {
    r += img.pixels[i]; g += img.pixels[i + 1]; b += img.pixels[i + 2]; n++;
  }
  return [r / n, g / n, b / n];
}

function addPhoto() {
  if (cam.elt.readyState < 2) return;
  const snap = cam.get(40, 0, 240, 240);    // the middle square
  snap.resize(TILE, TILE);
  const [r, g, b] = average(snap);
  // The free tile nearest in colour (when all are taken, the oldest photo makes way).
  let best = -1, bestD = Infinity;
  for (let i = 0; i < tiles.length; i++) {
    if (tiles[i]) continue;
    const [gr, gg, gb] = goal[i];
    const d = (r - gr) ** 2 + (g - gg) ** 2 + (b - gb) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  if (best < 0) {
    best = tiles.reduce((o, t, i) => (t.n < tiles[o].n ? i : o), 0);
  }
  tiles[best] = { img: snap, n: count++ };
  flash = 1;
  exhibit.set('photos', count);
}

function draw() {
  background(0);
  // The mosaic fills the screen; the camera and the button sit over its lower right corner.
  for (let i = 0; i < tiles.length; i++) {
    const x = (i % COLS) * TILE, y = floor(i / COLS) * TILE;
    const [r, g, b] = goal[i];
    const s = TILE - 2;       // a thin gap between tiles
    if (tiles[i]) {
      image(tiles[i].img, x, y, s, s);
      fill(r, g, b, 150);    // tinted toward the picture's colour
      noStroke();
      rect(x, y, s, s);
    } else {
      fill(r * 0.35, g * 0.35, b * 0.35);
      noStroke();
      rect(x, y, s, s);
    }
  }
  const [bx, by, bw, bh] = B.add;
  fill(13, 17, 23, 230);
  rect(bx - 20, CAM_Y - 20, bw + 40, by + bh - CAM_Y + 40, 20);
  if (!waitingForCamera(bx, CAM_Y, bw, (bw * 3) / 4)) image(cam, bx, CAM_Y, bw, (bw * 3) / 4);
  if (countdown) {
    const left = 3 - floor((millis() - t0) / 1000);
    fill(255);
    textAlign(CENTER, CENTER);
    textSize(160);
    if (left > 0) text(left, bx + bw / 2, CAM_Y + (bw * 3) / 8);
    else {
      countdown = 0;
      addPhoto();
    }
  }
  if (flash > 0) {
    fill(255, 255 * flash);
    rect(bx, CAM_Y, bw, (bw * 3) / 4);
    flash -= 0.1;
  }
  fill(countdown ? color(31, 111, 235) : color(35, 134, 54));
  rect(bx, by, bw, bh, 18);
  fill(255);
  textAlign(CENTER, CENTER);
  textSize(40);
  text('Add my photo', bx + bw / 2, by + bh / 2 - 16);
  textSize(22);
  text(`${count} photo${count === 1 ? '' : 's'} so far`, bx + bw / 2, by + bh / 2 + 36);
}

function mousePressed() {
  const [x, y, w, h] = B.add;
  if (mouseX >= x && mouseX <= x + w && mouseY >= y && mouseY <= y + h && !countdown) {
    countdown = 1;
    t0 = millis();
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
