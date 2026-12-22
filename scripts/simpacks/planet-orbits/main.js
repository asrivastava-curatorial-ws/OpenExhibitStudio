import { rk4, fmt } from 'simulatorium/index.js';
import { words, options } from 'simulatorium/shell.js';
import { parseYaml } from 'simulatorium/yaml.js';
import { GM_SUN, KM_S_PER_AU_YR, rates, elements } from './orbit.js';

export default async function main(sim) {
  const [presets] = parseYaml(await sim.text('presets.yaml'));
  const kit = await sim.three({ controls: 'orbit', fov: 45 });
  const { THREE, scene } = kit;
  const th = sim.theme;

  let starMass = 1, dist = 1, speed = 1, rate = 0.25; // years of orbit per second
  let st = [], t = 0, path = [], sweep = [], lastWedge = 0, wedges = 0;

  // ---------------------------------------------------------------- the scene (1 unit = 1 AU, y up)
  scene.add(new THREE.AmbientLight(0xffffff, 0.25));
  const sunLight = new THREE.PointLight(0xfff1c8, 40, 0, 1.2);
  scene.add(sunLight);
  const star = new THREE.Mesh(new THREE.SphereGeometry(0.12, 40, 20), new THREE.MeshBasicMaterial({ color: 0xffd36b }));
  scene.add(star);
  const planet = new THREE.Mesh(new THREE.SphereGeometry(0.05, 32, 16), new THREE.MeshStandardMaterial({ color: new THREE.Color(th.accent), roughness: 0.6 }));
  scene.add(planet);
  const grid = new THREE.PolarGridHelper(6, 12, 6, 64, 0x30363d, 0x21262d);
  scene.add(grid);
  const MAX_TRAIL = 2000;
  const trailPos = new THREE.BufferAttribute(new Float32Array(MAX_TRAIL * 3), 3);
  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute('position', trailPos);
  trailGeo.setDrawRange(0, 0);
  const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: new THREE.Color(th.series[1]) }));
  trail.frustumCulled = false;
  scene.add(trail);
  const wedgeMats = [new THREE.MeshBasicMaterial({ color: new THREE.Color(th.series[2]), transparent: true, opacity: 0.25, side: THREE.DoubleSide }), new THREE.MeshBasicMaterial({ color: new THREE.Color(th.series[3]), transparent: true, opacity: 0.25, side: THREE.DoubleSide })];
  const wedgeGroup = new THREE.Group();
  scene.add(wedgeGroup);
  const starLabel = kit.label('Star', { height: 0.12 });
  starLabel.position.set(0, 0.3, 0);
  scene.add(starLabel);
  const planetLabel = kit.label('Planet', { height: 0.09 });
  scene.add(planetLabel);
  kit.onTap((_e, ray) => {
    if (ray.intersectObject(star).length) sim.toast(`The star: ${fmt(starMass, 1)} times the mass of the Sun`, '', 3);
    else if (ray.intersectObject(planet).length) sim.toast(`The planet: ${fmt(Math.hypot(st[0], st[1]), 2)} AU from the star`, '', 3);
  });

  // ---------------------------------------------------------------- controls
  const c = sim.ui.panel('Throw a planet');
  const distS = c.slider({ label: 'Distance from the star', min: 0.3, max: 5, step: 0.05, value: dist, unit: 'AU', digits: 2, onChange: (v) => { dist = v; start(); } });
  const speedS = c.slider({ label: 'Speed (1 = a circle)', min: 0.3, max: 1.6, step: 0.01, value: speed, digits: 2, onChange: (v) => { speed = v; start(); } });
  const massS = c.slider({ label: 'Mass of the star', min: 0.2, max: 4, step: 0.1, value: starMass, unit: 'Suns', digits: 1, onChange: (v) => { starMass = v; start(); } });
  c.slider({ label: 'Speed of time', min: 0.05, max: 2, step: 0.05, value: rate, unit: 'yr/s', digits: 2, onInput: (v) => (rate = v) });
  const r = c.readouts({ distance: { label: 'Distance', unit: 'AU', digits: 2 }, speedNow: { label: 'Speed', unit: 'km/s', digits: 1 }, year: { label: 'Its year', unit: 'years', digits: 2 }, ecc: { label: 'Stretch (e)', digits: 2 } });
  const plot = sim.ui.plot({ title: 'Distance and speed', height: 130, x: { window: 20, label: 'yr' }, y: { label: 'AU', min: 0 }, y2: { label: 'km/s', min: 0 }, series: [{ id: 'd', label: 'distance', color: 0 }, { id: 'v', label: 'speed', color: 1, axis: 'y2' }] });
  const term = sim.ui.dock().terminal({
    height: 170, prompt: 'orbit> ', welcome: 'Type help, or tap a command.',
    onCommand(line, term) {
      const [cmd, ...args] = words(line);
      if (cmd === 'help') term.print('preset NAME · speed X · distance AU · star SUNS · reset · list');
      else if (cmd === 'list') for (const [k, p] of Object.entries(presets)) term.print(`${k.padEnd(8)} ${p.name}`, 'dim');
      else if (cmd === 'preset') {
        const p = presets[args[0]];
        if (!p) return term.print(`no preset "${args[0] ?? ''}" (try list)`, 'err');
        dist = p.distance; speed = p.speed; distS.value = dist; speedS.value = speed;
        start();
        term.print(`${p.name}: ${dist} AU, speed ${speed}`, 'ok');
      } else if (cmd === 'speed' || cmd === 'distance' || cmd === 'star') {
        const o = options(args, { values: ['n'] });
        const v = Number(o._[0]);
        if (!Number.isFinite(v) || v <= 0) return term.print(`${cmd} needs a positive number`, 'err');
        if (cmd === 'speed') { speed = v; speedS.value = v; } else if (cmd === 'distance') { dist = v; distS.value = v; } else { starMass = v; massS.value = v; }
        start();
        term.print(`${cmd} = ${v}`, 'ok');
      } else if (cmd === 'reset') { start(); term.print('started again', 'ok'); }
      else term.print(`unknown command: ${cmd}`, 'err');
    },
    complete: (line) => ['help', 'list', 'preset ', 'speed ', 'distance ', 'star ', 'reset'].filter((x) => x.startsWith(line)),
  });
  term.chips([{ label: 'preset comet' }, { label: 'preset earth' }, { label: 'speed 0.7' }, { label: 'reset' }, { label: 'speed …', insert: 'speed ' }]);

  sim.guide({
    intro: 'Johannes Kepler found three rules in the movements of the planets. See them happen.',
    experiments: [
      {
        id: 'ellipse', title: 'Not quite a circle', minutes: 2,
        setup: () => { dist = 1; speed = 1; distS.value = 1; speedS.value = 1; start(); },
        steps: [
          { text: 'At speed **1** the orbit is a circle. Throw it slower: speed **0.7**.', done: () => speed <= 0.71 && speed >= 0.69 },
          { text: 'Watch a whole orbit. Where does it go fastest?', done: () => wedges >= 12 },
        ],
        outro: 'Slower than a circle, the planet falls into an **ellipse** with the star at one focus, and goes fastest when closest.',
      },
      {
        id: 'areas', title: 'Equal areas in equal times', minutes: 2,
        setup: () => { dist = 2; speed = 0.6; distS.value = 2; speedS.value = 0.6; start(); },
        steps: [{ text: 'The coloured wedges are swept in equal times. Compare a thin far one with a wide near one.' }],
        outro: 'Each wedge has the **same area**: the line from the star sweeps equal areas in equal times (Kepler’s second law).',
      },
    ],
  });

  function start() {
    const gm = GM_SUN * starMass;
    const vc = Math.sqrt(gm / dist);
    st = [dist, 0, 0, vc * speed];
    t = 0; path = []; lastWedge = 0; wedges = 0;
    sweep = [[dist, 0]];
    for (const m of [...wedgeGroup.children]) { wedgeGroup.remove(m); m.geometry.dispose(); }
    plot.clear();
    const el = elements(gm, st);
    const reach = el ? el.a * (1 + el.e) : dist * 3;
    kit.fit(new THREE.Box3(new THREE.Vector3(-reach, -0.2, -reach), new THREE.Vector3(reach, 0.2, reach)), new THREE.Vector3(0, 1.4, 1), 1.1);
    sim.status(el ? '' : 'Too fast: it escapes the star');
  }

  sim.loop((dt) => {
    const gm = GM_SUN * starMass;
    const el = elements(gm, st);
    const span = dt * rate;
    const n = Math.max(4, Math.ceil(span / 0.0005));
    for (let i = 0; i < n; i++) st = rk4(rates(gm), t, st, span / n);
    t += span;
    path.push([st[0], -st[1]]);
    if (path.length > MAX_TRAIL) path.shift();
    path.forEach(([x, z], i) => trailPos.setXYZ(i, x, 0, z));
    trailPos.needsUpdate = true;
    trailGeo.setDrawRange(0, path.length);
    planet.position.set(st[0], 0, -st[1]);
    planetLabel.position.set(st[0], 0.2, -st[1]);
    sweep.push([st[0], st[1]]);
    // A wedge for every twelfth of a year of the orbit.
    if (el && t - lastWedge >= el.period / 12) {
      lastWedge = t;
      const shape = new THREE.Shape();
      shape.moveTo(0, 0);
      for (const [x, y] of sweep) shape.lineTo(x, y);
      shape.lineTo(0, 0);
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), wedgeMats[wedges % 2]);
      mesh.rotation.x = -Math.PI / 2;
      wedgeGroup.add(mesh);
      if (wedgeGroup.children.length > 12) { const old = wedgeGroup.children[0]; wedgeGroup.remove(old); old.geometry.dispose(); }
      wedges++;
      sweep = [[st[0], st[1]]];
    }
    const d = Math.hypot(st[0], st[1]), v = Math.hypot(st[2], st[3]) * KM_S_PER_AU_YR;
    r.set({ distance: d, speedNow: v, year: el ? el.period : 'escapes', ecc: el ? el.e : '≥ 1' });
    plot.push(t, { d, v });
    if (d > 40) start();
  });

  start();
}
