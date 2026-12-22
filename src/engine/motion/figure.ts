// The figure an animatronic rig moves, in 3D: a model (its named nodes are the parts channels turn or slide) or a
// built-in one — a talking head (neck, head, jaw, eyes, lids, brows) or a robot arm — and posing it from channel
// values.

import * as THREE from 'three';
import type { MotionChannel, MotionRig } from '../../shared/model';

/** Parts of the built-in figures (node names channels can move). */
export const BUILTIN_PARTS: Record<'head' | 'arm', string[]> = {
  head: ['neck', 'head', 'jaw', 'eye_l', 'eye_r', 'lid_l', 'lid_r', 'brow_l', 'brow_r'],
  arm: ['base', 'shoulder', 'elbow', 'wrist', 'grip_l', 'grip_r'],
};

function mat(color: number, rough = 0.6, metal = 0) {
  return new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
}

/** A talking head: neck turns (y), head nods (x), jaw opens (x), eyes look (y), lids blink (x), brows rise. */
export function builtinHead(): THREE.Object3D {
  const skin = mat(0xc9a27e), dark = mat(0x2b1d16), white = mat(0xf4f1ea, 0.3), iris = mat(0x2a6fb0, 0.3), mouth = mat(0x6b2a2a);
  const root = new THREE.Group();
  root.name = 'figure';
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.06, 48), mat(0x30363d, 0.8));
  base.position.y = 0.03;
  root.add(base);
  const neck = new THREE.Group();
  neck.name = 'neck';
  neck.position.y = 0.06;
  root.add(neck);
  const neckMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.12, 32), skin);
  neckMesh.position.y = 0.06;
  neck.add(neckMesh);
  const head = new THREE.Group();
  head.name = 'head';
  head.position.y = 0.12;
  neck.add(head);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.11, 48, 32), skin);
  skull.scale.set(1, 1.12, 1.02);
  skull.position.y = 0.11;
  head.add(skull);
  const hair = new THREE.Mesh(new THREE.SphereGeometry(0.113, 48, 24, 0, Math.PI * 2, 0, Math.PI * 0.45), dark);
  hair.scale.set(1, 1.12, 1.04);
  hair.position.y = 0.115;
  head.add(hair);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.05, 16), skin);
  nose.rotation.x = Math.PI / 2;
  nose.position.set(0, 0.1, 0.115);
  head.add(nose);
  for (const side of [-1, 1]) {
    const tag = side < 0 ? 'r' : 'l';
    const eye = new THREE.Group();
    eye.name = `eye_${tag}`;
    eye.position.set(-side * 0.04, 0.135, 0.085);
    head.add(eye);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.022, 32, 16), white);
    eye.add(ball);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.011, 24, 12), iris);
    pupil.position.z = 0.016;
    eye.add(pupil);
    const lid = new THREE.Group();
    lid.name = `lid_${tag}`;
    lid.position.copy(eye.position);
    head.add(lid);
    const lidMesh = new THREE.Mesh(new THREE.SphereGeometry(0.0245, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), skin);
    lid.add(lidMesh);
    const brow = new THREE.Group();
    brow.name = `brow_${tag}`;
    brow.position.set(-side * 0.04, 0.17, 0.095);
    head.add(brow);
    const browMesh = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.008, 0.01), dark);
    brow.add(browMesh);
  }
  const jaw = new THREE.Group();
  jaw.name = 'jaw';
  jaw.position.set(0, 0.06, 0.02);
  head.add(jaw);
  const chin = new THREE.Mesh(new THREE.SphereGeometry(0.075, 40, 20, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), skin);
  chin.scale.set(1, 0.7, 1.15);
  jaw.add(chin);
  const inside = new THREE.Mesh(new THREE.CircleGeometry(0.06, 32), mouth);
  inside.rotation.x = -Math.PI / 2;
  inside.position.y = 0.001;
  inside.scale.set(1, 1.1, 1);
  jaw.add(inside);
  return root;
}

/** A robot arm: base turns (y), shoulder, elbow and wrist bend (x), the gripper's fingers slide (x). */
export function builtinArm(): THREE.Object3D {
  const metal = mat(0x8b949e, 0.35, 0.6), accent = mat(0xd29922, 0.5, 0.2), darkm = mat(0x30363d, 0.6, 0.3);
  const root = new THREE.Group();
  root.name = 'figure';
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.04, 48), darkm);
  plate.position.y = 0.02;
  root.add(plate);
  const base = new THREE.Group();
  base.name = 'base';
  base.position.y = 0.04;
  root.add(base);
  const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.1, 0.08, 40), accent);
  turret.position.y = 0.04;
  base.add(turret);
  const link = (len: number, name: string, parent: THREE.Object3D, y: number) => {
    const g = new THREE.Group();
    g.name = name;
    g.position.y = y;
    parent.add(g);
    const joint = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.08, 32), darkm);
    joint.rotation.z = Math.PI / 2;
    g.add(joint);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.05, len, 0.05), metal);
    bar.position.y = len / 2;
    g.add(bar);
    return g;
  };
  const shoulder = link(0.28, 'shoulder', base, 0.09);
  const elbow = link(0.22, 'elbow', shoulder, 0.28);
  const wrist = link(0.08, 'wrist', elbow, 0.22);
  for (const side of [-1, 1]) {
    const f = new THREE.Group();
    f.name = side < 0 ? 'grip_l' : 'grip_r';
    f.position.set(side * 0.02, 0.1, 0);
    wrist.add(f);
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.06, 0.03), accent);
    m.position.y = 0.03;
    f.add(m);
  }
  return root;
}

/** Channels for a built-in figure, each on its part (servo pins 2 upwards of a virtual controller). */
export function builtinChannels(kind: 'head' | 'arm', controller: string, id: () => string): MotionChannel[] {
  const ch = (name: string, color: string, node: string, motion: 'rotate' | 'slide', axis: 'x' | 'y' | 'z', from: number, to: number, home: number, pin: number): MotionChannel => ({
    id: id(), name, color, controller, kind: 'servo', channel: pin, min: 1000, max: 2000, home, invert: false, speed: 0, part: { node, motion, axis, from, to },
  });
  if (kind === 'arm') {
    return [
      ch('Base turn', '#58a6ff', 'base', 'rotate', 'y', -90, 90, 0.5, 2),
      ch('Shoulder', '#3fb950', 'shoulder', 'rotate', 'x', -60, 60, 0.5, 3),
      ch('Elbow', '#d29922', 'elbow', 'rotate', 'x', -100, 100, 0.5, 4),
      ch('Wrist', '#bc8cff', 'wrist', 'rotate', 'x', -80, 80, 0.5, 5),
      ch('Grip', '#f778ba', 'grip_l', 'slide', 'x', -15, 0, 0, 6),
    ];
  }
  return [
    ch('Neck turn', '#58a6ff', 'neck', 'rotate', 'y', -50, 50, 0.5, 2),
    ch('Head nod', '#3fb950', 'head', 'rotate', 'x', -20, 25, 0.45, 3),
    ch('Jaw', '#f85149', 'jaw', 'rotate', 'x', 0, 28, 0, 4),
    ch('Eyes left–right', '#d29922', 'eye_l', 'rotate', 'y', -35, 35, 0.5, 5),
    ch('Eyes up–down', '#bc8cff', 'eye_l', 'rotate', 'x', 25, -25, 0.5, 6),
    ch('Eyelids', '#f778ba', 'lid_l', 'rotate', 'x', -100, 10, 0, 7),
    ch('Brows', '#79c0ff', 'brow_l', 'slide', 'y', 0, 12, 0.3, 8),
  ];
}

/** The parts' rest poses and the channels moving them (with partner parts: the right eye, lid and brow follow the
 *  left ones, and the right finger mirrors the left). */
export class FigurePose {
  private rest = new Map<THREE.Object3D, { q: THREE.Quaternion; p: THREE.Vector3 }>();
  private nodes = new Map<string, THREE.Object3D>();

  constructor(readonly root: THREE.Object3D) {
    root.traverse((o) => {
      if (o.name && !this.nodes.has(o.name)) this.nodes.set(o.name, o);
      this.rest.set(o, { q: o.quaternion.clone(), p: o.position.clone() });
    });
  }

  names(): string[] {
    return [...this.nodes.keys()].filter((n) => n !== 'figure');
  }

  /** Poses the figure for channel values (0–1). */
  apply(channels: MotionChannel[], values: Record<string, number>) {
    for (const [o, r] of this.rest) {
      o.quaternion.copy(r.q);
      o.position.copy(r.p);
    }
    for (const ch of channels) {
      const part = ch.part;
      if (!part?.node) continue;
      const v = Math.max(0, Math.min(1, values[ch.id] ?? ch.home));
      const x = part.from + (part.to - part.from) * v;
      const targets = [part.node];
      const mirror = /_l$/.test(part.node) ? part.node.replace(/_l$/, '_r') : '';
      if (mirror && this.nodes.has(mirror)) targets.push(mirror);
      targets.forEach((name, i) => {
        const o = this.nodes.get(name);
        if (!o) return;
        const axis = new THREE.Vector3(part.axis === 'x' ? 1 : 0, part.axis === 'y' ? 1 : 0, part.axis === 'z' ? 1 : 0);
        if (part.motion === 'rotate') o.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(axis, (x * Math.PI) / 180));
        else {
          // Partner fingers slide the other way.
          const k = i === 1 && /^grip/.test(name) ? -1 : 1;
          o.position.addScaledVector(axis.applyQuaternion(o.quaternion), (k * x) / 1000);
        }
      });
    }
  }
}

/** The figure of a rig: its model (loaded by the caller) or a built-in one. */
export function builtinFigure(rig: MotionRig): THREE.Object3D | null {
  if (rig.model?.builtin === 'arm') return builtinArm();
  if (rig.model?.builtin === 'head') return builtinHead();
  return null;
}
