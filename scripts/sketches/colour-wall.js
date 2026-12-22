// Colour-mixing light wall: three pools of coloured light — red, green and blue — that visitors drag
// about with their fingers (several at once). Where the pools overlap the light adds up: red and green
// make yellow, green and blue cyan, blue and red magenta, and all three white. The mixes are named
// where they appear.

const pools = [
  { name: 'red', rgb: [255, 0, 0], x: 760, y: 420 },
  { name: 'green', rgb: [0, 255, 0], x: 1160, y: 420 },
  { name: 'blue', rgb: [0, 0, 255], x: 960, y: 740 },
];
const R = 300;
const grab = new Map(); // finger id → pool and the offset from its centre

const MIXES = { 'red+green': 'yellow', 'green+blue': 'cyan', 'red+blue': 'magenta', 'red+green+blue': 'white' };

function setup() {
  createCanvas(1920, 1080);
  textFont('Noto Sans');
}

function lightPool(p) {
  const g = drawingContext;
  const grad = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, R);
  const [r, gg, b] = p.rgb;
  grad.addColorStop(0, `rgba(${r},${gg},${b},1)`);
  grad.addColorStop(0.55, `rgba(${r},${gg},${b},0.9)`);
  grad.addColorStop(1, `rgba(${r},${gg},${b},0)`);
  g.fillStyle = grad;
  g.beginPath();
  g.arc(p.x, p.y, R, 0, Math.PI * 2);
  g.fill();
}

function draw() {
  background(0);
  // Fingers pick up the pool they touch and carry it.
  const fingers = touches.length ? touches : mouseIsPressed ? [{ x: mouseX, y: mouseY, id: 'mouse' }] : [];
  const down = new Set(fingers.map((f) => f.id));
  for (const id of [...grab.keys()]) if (!down.has(id)) grab.delete(id);
  for (const f of fingers) {
    let g = grab.get(f.id);
    if (!g) {
      const taken = new Set([...grab.values()].map((x) => x.pool));
      const near = pools.filter((p) => !taken.has(p) && dist(f.x, f.y, p.x, p.y) < R * 0.8).sort((a, b) => dist(f.x, f.y, a.x, a.y) - dist(f.x, f.y, b.x, b.y))[0];
      if (!near) continue;
      g = { pool: near, dx: near.x - f.x, dy: near.y - f.y };
      grab.set(f.id, g);
    }
    g.pool.x = constrain(f.x + g.dx, R * 0.4, width - R * 0.4);
    g.pool.y = constrain(f.y + g.dy, R * 0.4, height - R * 0.4);
  }
  blendMode(ADD);
  for (const p of pools) lightPool(p);
  blendMode(BLEND);
  // Names where the pools overlap most.
  noStroke();
  textAlign(CENTER, CENTER);
  textSize(30);
  const pairs = [[0, 1], [1, 2], [0, 2]];
  for (const [i, j] of pairs) {
    const a = pools[i], b = pools[j];
    if (dist(a.x, a.y, b.x, b.y) < R * 1.1) {
      const c = pools[3 - i - j];
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      if (dist(mx, my, c.x, c.y) > R * 0.7) {
        fill(0, 160);
        text(MIXES[`${a.name}+${b.name}`] ?? MIXES[`${b.name}+${a.name}`], mx, my);
      }
    }
  }
  const cx = (pools[0].x + pools[1].x + pools[2].x) / 3, cy = (pools[0].y + pools[1].y + pools[2].y) / 3;
  if (pools.every((p) => dist(p.x, p.y, cx, cy) < R * 0.55)) {
    fill(0, 170);
    text('white', cx, cy);
  }
  fill(139, 148, 158);
  textSize(26);
  text('Slide the coloured lights together: what colour do two make? All three?', width / 2, height - 60);
}
