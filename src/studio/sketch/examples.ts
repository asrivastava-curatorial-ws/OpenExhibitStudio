// Example sketches (written for OpenExhibit Studio; free to copy into any exhibit).

import type { SketchFile } from '../../shared/model';

export interface Example {
  name: string;
  group: string;
  about: string;
  files: SketchFile[];
}

const js = (text: string): SketchFile => ({ name: 'sketch.js', text: text.trim() + '\n' });

export const BLANK = js(`
function setup() {
  createCanvas(800, 600);
}

function draw() {
  background(13, 17, 23);
}
`);

export const EXAMPLES: Example[] = [
  {
    name: 'Circles that follow', group: 'Basics', about: 'Shapes, colour and the mouse (or a finger).',
    files: [js(`
function setup() {
  createCanvas(800, 600);
  noStroke();
}

function draw() {
  background(13, 17, 23, 40);
  const d = 20 + 60 * abs(sin(frameCount * 0.03));
  fill(88, 166, 255);
  circle(mouseX, mouseY, d);
  fill(240, 136, 62);
  circle(width - mouseX, height - mouseY, d * 0.6);
}

function mousePressed() {
  print('pressed at', round(mouseX), round(mouseY));
}
`)],
  },
  {
    name: 'Bouncing balls', group: 'Basics', about: 'A class, an array and simple physics; tap to add a ball.',
    files: [js(`
let balls = [];

class Ball {
  constructor(x, y) {
    this.pos = createVector(x, y);
    this.vel = p5.Vector.random2D().mult(random(2, 6));
    this.r = random(10, 30);
    this.col = color(random(80, 255), random(80, 255), random(80, 255));
  }
  move() {
    this.vel.y += 0.25;
    this.pos.add(this.vel);
    if (this.pos.x < this.r || this.pos.x > width - this.r) this.vel.x *= -1;
    if (this.pos.y > height - this.r) {
      this.pos.y = height - this.r;
      this.vel.y *= -0.85;
    }
  }
  show() {
    fill(this.col);
    circle(this.pos.x, this.pos.y, this.r * 2);
  }
}

function setup() {
  createCanvas(800, 600);
  noStroke();
  for (let i = 0; i < 12; i++) balls.push(new Ball(random(width), random(height / 2)));
}

function draw() {
  background(22, 27, 34);
  for (const b of balls) {
    b.move();
    b.show();
  }
}

function mousePressed() {
  balls.push(new Ball(mouseX, mouseY));
}
`)],
  },
  {
    name: 'Typing', group: 'Basics', about: 'Keys and text: type on a keyboard to write.',
    files: [js(`
let words = '';

function setup() {
  createCanvas(800, 400);
  textFont('monospace');
}

function draw() {
  background(13, 17, 23);
  fill(230, 237, 243);
  textSize(40);
  textAlign(CENTER, CENTER);
  text(words + (frameCount % 60 < 30 ? '_' : ' '), width / 2, height / 2);
}

function keyTyped() {
  words += key;
}

function keyPressed() {
  if (keyCode === BACKSPACE) words = words.slice(0, -1);
}
`)],
  },
  {
    name: 'Particle fountain', group: 'Motion', about: 'Vectors, transparency and many particles.',
    files: [js(`
const parts = [];

function setup() {
  createCanvas(800, 600);
  noStroke();
}

function draw() {
  background(0, 30);
  for (let i = 0; i < 6; i++) {
    parts.push({ p: createVector(width / 2, height - 40), v: createVector(random(-2, 2), random(-12, -7)), life: 255 });
  }
  for (let i = parts.length - 1; i >= 0; i--) {
    const q = parts[i];
    q.v.y += 0.2;
    q.p.add(q.v);
    q.life -= 3;
    fill(120, 200, 255, q.life);
    circle(q.p.x, q.p.y, 8);
    if (q.life <= 0) parts.splice(i, 1);
  }
}
`)],
  },
  {
    name: 'Flow field', group: 'Motion', about: 'Perlin noise steering thousands of points.',
    files: [js(`
let pts = [];

function setup() {
  createCanvas(800, 600);
  background(13, 17, 23);
  for (let i = 0; i < 1500; i++) pts.push(createVector(random(width), random(height)));
  stroke(88, 166, 255, 30);
}

function draw() {
  for (const p of pts) {
    const a = noise(p.x * 0.004, p.y * 0.004, frameCount * 0.002) * TWO_PI * 2;
    const q = p.copy();
    p.add(cos(a), sin(a));
    line(q.x, q.y, p.x, p.y);
    if (p.x < 0 || p.x > width || p.y < 0 || p.y > height) p.set(random(width), random(height));
  }
}
`)],
  },
  {
    name: 'Pendulum', group: 'Science', about: 'A swinging pendulum: angle, gravity and damping. Drag the bob.',
    files: [js(`
let angle = PI / 4, vel = 0, len = 300, dragging = false;
const g = 0.4, damping = 0.999;

function setup() {
  createCanvas(800, 600);
}

function draw() {
  background(22, 27, 34);
  const pivot = createVector(width / 2, 60);
  if (dragging) {
    angle = atan2(mouseX - pivot.x, mouseY - pivot.y);
    vel = 0;
  } else {
    vel += (-g / len) * sin(angle) * 10;
    vel *= damping;
    angle += vel;
  }
  const bob = createVector(pivot.x + len * sin(angle), pivot.y + len * cos(angle));
  stroke(230, 237, 243);
  strokeWeight(3);
  line(pivot.x, pivot.y, bob.x, bob.y);
  noStroke();
  fill(240, 136, 62);
  circle(bob.x, bob.y, 60);
  fill(139, 148, 158);
  textSize(18);
  text('angle ' + nf(degrees(angle), 1, 1) + '°', 20, height - 20);
}

function mousePressed() {
  dragging = true;
}

function mouseReleased() {
  dragging = false;
}
`)],
  },
  {
    name: 'Waves', group: 'Science', about: 'Two sources make an interference pattern; move one with the mouse.',
    files: [js(`
function setup() {
  createCanvas(400, 300);
  pixelDensity(1);
}

function draw() {
  loadPixels();
  const t = frameCount * 0.2;
  const a = createVector(width * 0.3, height / 2), b = createVector(mouseX || width * 0.7, mouseY || height / 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = sin(dist(x, y, a.x, a.y) * 0.3 - t) + sin(dist(x, y, b.x, b.y) * 0.3 - t);
      const c = 128 + v * 60;
      const i = 4 * (y * width + x);
      pixels[i] = c * 0.3;
      pixels[i + 1] = c * 0.7;
      pixels[i + 2] = c;
      pixels[i + 3] = 255;
    }
  }
  updatePixels();
}
`)],
  },
  {
    name: 'Orbits', group: 'Science', about: 'Planets pulled by a star (Newton’s law of gravitation).',
    files: [js(`
const G = 1;
let star, planets = [];

function setup() {
  createCanvas(800, 600);
  star = { p: createVector(width / 2, height / 2), m: 2000 };
  for (let i = 0; i < 5; i++) {
    const r = 80 + i * 50;
    const speed = sqrt((G * star.m) / r);
    planets.push({ p: createVector(width / 2 + r, height / 2), v: createVector(0, speed), trail: [] });
  }
}

function draw() {
  background(0);
  noStroke();
  fill(255, 210, 63);
  circle(star.p.x, star.p.y, 40);
  for (const pl of planets) {
    const d = p5.Vector.sub(star.p, pl.p);
    const r = max(d.mag(), 20);
    pl.v.add(d.setMag((G * star.m) / (r * r)));
    pl.p.add(pl.v);
    pl.trail.push(pl.p.copy());
    if (pl.trail.length > 120) pl.trail.shift();
    stroke(88, 166, 255, 120);
    noFill();
    beginShape();
    for (const q of pl.trail) vertex(q.x, q.y);
    endShape();
    noStroke();
    fill(88, 166, 255);
    circle(pl.p.x, pl.p.y, 12);
  }
}
`)],
  },
  {
    name: 'Game of Life', group: 'Science', about: 'Conway’s cellular automaton; draw cells with the mouse.',
    files: [js(`
const S = 10;
let cols, rows, grid;

function setup() {
  createCanvas(800, 600);
  cols = width / S;
  rows = height / S;
  grid = Array.from({ length: cols }, () => Array.from({ length: rows }, () => (random() < 0.2 ? 1 : 0)));
  frameRate(15);
}

function draw() {
  background(13, 17, 23);
  noStroke();
  fill(63, 185, 80);
  for (let x = 0; x < cols; x++) for (let y = 0; y < rows; y++) if (grid[x][y]) rect(x * S, y * S, S - 1, S - 1);
  const next = grid.map((c) => c.slice());
  for (let x = 0; x < cols; x++) {
    for (let y = 0; y < rows; y++) {
      let n = 0;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (i || j) n += grid[(x + i + cols) % cols][(y + j + rows) % rows];
      next[x][y] = grid[x][y] ? (n === 2 || n === 3 ? 1 : 0) : n === 3 ? 1 : 0;
    }
  }
  grid = next;
}

function mouseDragged() {
  const x = floor(mouseX / S), y = floor(mouseY / S);
  if (x >= 0 && y >= 0 && x < cols && y < rows) grid[x][y] = 1;
}
`)],
  },
  {
    name: 'Fractal tree', group: 'Generative', about: 'Recursion: the mouse sets the branching angle.',
    files: [js(`
function setup() {
  createCanvas(800, 600);
}

function draw() {
  background(22, 27, 34);
  stroke(230, 237, 243);
  translate(width / 2, height);
  branch(150, map(mouseX, 0, width, 0.1, PI / 2));
}

function branch(len, angle) {
  strokeWeight(len / 12);
  line(0, 0, 0, -len);
  translate(0, -len);
  if (len > 6) {
    push();
    rotate(angle);
    branch(len * 0.68, angle);
    pop();
    push();
    rotate(-angle);
    branch(len * 0.68, angle);
    pop();
  }
}
`)],
  },
  {
    name: 'Spinning solids', group: '3D', about: 'WEBGL mode: lights and 3D shapes.',
    files: [js(`
function setup() {
  createCanvas(800, 600, WEBGL);
}

function draw() {
  background(13, 17, 23);
  ambientLight(60);
  directionalLight(255, 255, 255, 0.3, 0.6, -1);
  rotateY(frameCount * 0.01);
  rotateX(frameCount * 0.007);
  normalMaterial();
  push();
  translate(-180, 0, 0);
  box(120);
  pop();
  push();
  torus(70, 25);
  pop();
  push();
  translate(180, 0, 0);
  cone(60, 140);
  pop();
}
`)],
  },
  {
    name: 'Shader colours', group: '3D', about: 'A fragment shader from the sketch’s own files (shader.vert, shader.frag).',
    files: [
      js(`
let sh;

function preload() {
  sh = loadShader('shader.vert', 'shader.frag');
}

function setup() {
  createCanvas(800, 600, WEBGL);
  noStroke();
}

function draw() {
  shader(sh);
  sh.setUniform('time', millis() / 1000);
  sh.setUniform('mouse', [mouseX / width, mouseY / height]);
  rect(-width / 2, -height / 2, width, height);
}
`),
      { name: 'shader.vert', text: `attribute vec3 aPosition;
attribute vec2 aTexCoord;
varying vec2 uv;
uniform mat4 uProjectionMatrix;
uniform mat4 uModelViewMatrix;
void main() {
  uv = aTexCoord;
  gl_Position = uProjectionMatrix * uModelViewMatrix * vec4(aPosition, 1.0);
}
` },
      { name: 'shader.frag', text: `precision mediump float;
varying vec2 uv;
uniform float time;
uniform vec2 mouse;
void main() {
  vec3 c = 0.5 + 0.5 * cos(time + uv.xyx * 6.0 + vec3(0.0, 2.0, 4.0) + mouse.x * 3.0);
  gl_FragColor = vec4(c, 1.0);
}
` },
    ],
  },
  {
    name: 'Bar chart from data', group: 'Data', about: 'loadJSON reads data.json from the sketch’s files.',
    files: [
      js(`
let data;

function preload() {
  data = loadJSON('data.json');
}

function setup() {
  createCanvas(800, 500);
  noLoop();
}

function draw() {
  background(255);
  const items = data.items;
  const w = (width - 80) / items.length;
  const top = max(items.map((i) => i.value));
  textAlign(CENTER);
  for (let i = 0; i < items.length; i++) {
    const h = map(items[i].value, 0, top, 0, height - 120);
    fill(68, 147, 248);
    rect(40 + i * w + 8, height - 60 - h, w - 16, h);
    fill(36, 41, 47);
    text(items[i].label, 40 + i * w + w / 2, height - 36);
    text(items[i].value, 40 + i * w + w / 2, height - 66 - h);
  }
  textSize(22);
  text(data.title, width / 2, 36);
}
`),
      { name: 'data.json', text: JSON.stringify({ title: 'Visitors by gallery', items: [{ label: 'Engines', value: 420 }, { label: 'Space', value: 610 }, { label: 'Electricity', value: 350 }, { label: 'Children', value: 520 }] }, null, 2) + '\n' },
    ],
  },
  {
    name: 'Talk to the exhibit', group: 'Exhibit', about: 'Reads and sets exhibit variables, sends an event and follows changes.',
    files: [js(`
// exhibit.get(name), exhibit.set(name, value), exhibit.emit(event, value),
// exhibit.on(name, fn) (when a variable changes), exhibit.asset(name) (a URL for loadImage …)
let level = 0;

function setup() {
  createCanvas(800, 400);
  level = Number(exhibit.get('level')) || 0;
  exhibit.on('level', (v) => (level = Number(v) || 0));
}

function draw() {
  background(13, 17, 23);
  fill(63, 185, 80);
  rect(40, 160, map(level, 0, 100, 0, width - 80), 80);
  fill(230, 237, 243);
  textSize(24);
  text('level ' + level + ' (tap to raise it)', 40, 120);
}

function mousePressed() {
  level = min(100, level + 10);
  exhibit.set('level', level);
  if (level === 100) exhibit.emit('full');
}
`)],
  },
];
