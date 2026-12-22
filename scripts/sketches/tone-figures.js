// Two-axis tone figures: a point of light moves across with one tone and up and down with another.
// When the two tones are in a simple ratio — 1:2, 2:3, 3:4 — the light traces a closed figure that
// holds still, and the tones sound sweet together; a ratio slightly off makes the figure turn slowly,
// as the tones beat. The left slider sets the tone across (left ear), the right one the tone up and
// down (right ear); tap the speaker to hear them. The exhibit variable "ratio" says which ratio is set.

const BASE = 220;           // Hz of "1"
let a = 2, b = 3;           // the two numbers of the ratio
let detune = 0;             // a small offset that makes the figure turn
let phase = 0;
let audio = null;           // { ctx, oscA, oscB } once the speaker is tapped
let dragging = null;        // which slider a finger holds
const trail = [];

/** Slider boxes: [x, y, w, h]. */
const sliderA = () => [140, 200, 90, 680];
const sliderB = () => [width - 230, 200, 90, 680];
const speaker = () => [width / 2 - 70, height - 140, 140, 90];
const offBox = () => [width / 2 - 230, height - 230, 460, 64];

function setup() {
  createCanvas(1920, 1080);
  textFont('Noto Sans');
  exhibit.set('ratio', `${a}:${b}`);
}

function inside([x, y, w, h], px, py) {
  return px >= x && px <= x + w && py >= y && py <= y + h;
}

/** 1 … 8 from a height on a slider. */
function valueAt(box, py) {
  const [, y, , h] = box;
  return constrain(round(map(py, y + h, y, 1, 8)), 1, 8);
}

function sound(on) {
  if (on && !audio) {
    const ctx = new AudioContext();
    const make = (pan) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const p = ctx.createStereoPanner();
      g.gain.value = 0.12;
      p.pan.value = pan;
      o.connect(g).connect(p).connect(ctx.destination);
      o.start();
      return o;
    };
    audio = { ctx, oscA: make(-0.8), oscB: make(0.8) };
  } else if (!on && audio) {
    audio.ctx.close();
    audio = null;
  }
}

function tune() {
  if (!audio) return;
  const t = audio.ctx.currentTime;
  audio.oscA.frequency.setTargetAtTime(BASE * a, t, 0.03);
  audio.oscB.frequency.setTargetAtTime(BASE * b * (1 + detune), t, 0.03);
}

function drawSlider(box, value, label, hueDeg) {
  const [x, y, w, h] = box;
  noStroke();
  fill(22, 27, 34);
  rect(x, y, w, h, 14);
  for (let v = 1; v <= 8; v++) {
    const yy = map(v, 1, 8, y + h - 30, y + 30);
    fill(v === value ? color(`hsl(${hueDeg}, 90%, 60%)`) : color(48, 54, 61));
    circle(x + w / 2, yy, v === value ? 46 : 16);
    if (v === value) {
      fill(13, 17, 23);
      textSize(22);
      textAlign(CENTER, CENTER);
      text(v, x + w / 2, yy);
    }
  }
  fill(139, 148, 158);
  textSize(22);
  textAlign(CENTER, TOP);
  text(label, x + w / 2, y + h + 16);
}

function draw() {
  background(13, 17, 23);
  // The figure: x follows tone a, y tone b.
  const cx = width / 2, cy = height / 2 - 10, r = 300;
  // Slightly off, the two drift apart: the figure turns.
  phase += detune * 2;
  for (let k = 0; k < 6; k++) {
    const t = (frameCount * 6 + k) / 360;
    trail.push([cx + r * sin(TWO_PI * a * t * 0.5 + phase), cy + r * sin(TWO_PI * b * t * 0.5)]);
  }
  while (trail.length > 900) trail.shift();
  noFill();
  for (let i = 1; i < trail.length; i++) {
    const k = i / trail.length;
    stroke(`hsla(${Math.round(200 + 60 * k)}, 90%, ${Math.round(45 + 25 * k)}%, ${k.toFixed(3)})`);
    strokeWeight(1 + 4 * k);
    line(trail[i - 1][0], trail[i - 1][1], trail[i][0], trail[i][1]);
  }
  const head = trail[trail.length - 1];
  noStroke();
  fill(255);
  circle(head[0], head[1], 16);
  drawSlider(sliderA(), a, 'across', 200);
  drawSlider(sliderB(), b, 'up and down', 30);
  // Ratio, and the speaker.
  textAlign(CENTER, CENTER);
  fill(230);
  textSize(44);
  const simple = gcdOf(a, b) === 1 && max(a, b) <= 4;
  text(`${a} : ${b}${detune ? '  (a little off)' : ''}`, width / 2, 90);
  fill(simple && !detune ? color(63, 185, 80) : color(139, 148, 158));
  textSize(24);
  text(simple && !detune ? 'a simple ratio: the figure stands still' : detune ? 'slightly off: the figure turns, the tones beat' : 'try a simpler ratio', width / 2, 140);
  const [sx, sy, sw, sh] = speaker();
  fill(audio ? color(31, 111, 235) : color(22, 27, 34));
  rect(sx, sy, sw, sh, 16);
  fill(230);
  textSize(30);
  text(audio ? '🔊 on' : '🔈 off', sx + sw / 2, sy + sh / 2);
  const [ox, oy, ow, oh] = offBox();
  fill(detune ? color(31, 111, 235) : color(22, 27, 34));
  rect(ox, oy, ow, oh, 14);
  fill(230);
  textSize(24);
  text(detune ? 'slightly off: on' : 'put it slightly off', ox + ow / 2, oy + oh / 2);
  // A finger on a slider moves it.
  const f = touches.length ? touches[0] : mouseIsPressed ? { x: mouseX, y: mouseY } : null;
  if (f && dragging) {
    const v = valueAt(dragging === 'a' ? sliderA() : sliderB(), f.y);
    if (dragging === 'a' && v !== a) a = v;
    if (dragging === 'b' && v !== b) b = v;
    tune();
  }
}

function gcdOf(x, y) {
  return y ? gcdOf(y, x % y) : x;
}

function mousePressed() {
  if (inside(sliderA(), mouseX, mouseY)) dragging = 'a';
  else if (inside(sliderB(), mouseX, mouseY)) dragging = 'b';
  else if (inside(speaker(), mouseX, mouseY)) {
    sound(!audio);
    tune();
  } else if (inside(offBox(), mouseX, mouseY)) {
    detune = detune ? 0 : 0.004;
    tune();
  }
}

function mouseReleased() {
  if (dragging) exhibit.set('ratio', `${a}:${b}`);
  dragging = null;
}
