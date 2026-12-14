import * as THREE from 'three';
import { flat, glow, Palette } from './Materials';

/**
 * Low-poly model factories. All models face local +X with Y up.
 * Swap these for GLTF assets later without touching gameplay code.
 */

export interface CarModel {
  root: THREE.Group;
  body: THREE.Group; // everything except wheels (tilts/rolls with chassis)
  wheels: THREE.Object3D[]; // FL, FR, RL, RR
  headlights: THREE.Mesh[];
  brakeLights: THREE.MeshStandardMaterial;
  siren?: { red: THREE.MeshStandardMaterial; blue: THREE.MeshStandardMaterial };
}

export interface CarStyle {
  color: string;
  kind?: 'sedan' | 'police' | 'sports' | 'taxi' | 'van';
}

const box = (w: number, h: number, d: number, m: THREE.Material, x = 0, y = 0, z = 0) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
};

/** Chassis half-extents shared with physics (Vehicle.ts). */
export const CAR_DIMS = {
  sedan: { hx: 2.1, hy: 0.42, hz: 0.92 },
  sports: { hx: 2.15, hy: 0.36, hz: 0.95 },
  van: { hx: 2.4, hy: 0.7, hz: 1.0 },
} as const;

export function carDims(kind: CarStyle['kind']) {
  return kind === 'sports' ? CAR_DIMS.sports : kind === 'van' ? CAR_DIMS.van : CAR_DIMS.sedan;
}

export function createCarModel(style: CarStyle): CarModel {
  const kind = style.kind ?? 'sedan';
  const d = carDims(kind);
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const paint = flat(style.color, { roughness: 0.45, metalness: 0.15, flatShading: true });
  const dark = flat('#222428');
  const glass = flat(Palette.glass, { roughness: 0.2, metalness: 0.3 });
  const L = d.hx * 2, W = d.hz * 2;

  // lower body
  body.add(box(L, d.hy * 1.5, W, paint, 0, -0.05, 0));
  // hood slope / trunk
  if (kind === 'van') {
    body.add(box(L * 0.72, 1.0, W * 0.96, paint, -L * 0.12, d.hy + 0.45, 0));
    body.add(box(0.05, 0.55, W * 0.86, glass, L * 0.24 + 0.01, d.hy + 0.6, 0));
  } else {
    const cabinH = kind === 'sports' ? 0.42 : 0.55;
    const cabinL = kind === 'sports' ? L * 0.42 : L * 0.5;
    const cabinX = kind === 'sports' ? -L * 0.06 : -L * 0.05;
    const cabin = box(cabinL, cabinH, W * 0.86, paint, cabinX, d.hy + cabinH / 2 + 0.03, 0);
    body.add(cabin);
    // windows as slightly inset dark boxes
    body.add(box(cabinL * 0.98, cabinH * 0.7, W * 0.88, glass, cabinX, d.hy + cabinH / 2 + 0.05, 0));
    body.add(box(0.06, cabinH * 0.75, W * 0.8, glass, cabinX + cabinL / 2 + 0.01, d.hy + cabinH / 2 + 0.03, 0));
  }
  // bumpers
  body.add(box(0.18, 0.25, W * 1.02, dark, L / 2, -0.15, 0));
  body.add(box(0.18, 0.25, W * 1.02, dark, -L / 2, -0.15, 0));

  // lights
  const headMat = new THREE.MeshStandardMaterial({ color: '#fff6d8', emissive: '#fff6d8', emissiveIntensity: 0.4, roughness: 0.4 });
  const headlights: THREE.Mesh[] = [];
  for (const s of [-1, 1]) {
    const h = box(0.08, 0.16, 0.36, headMat, L / 2 + 0.03, 0.08, s * (W / 2 - 0.3));
    h.castShadow = false;
    headlights.push(h);
    body.add(h);
  }
  const brakeLights = new THREE.MeshStandardMaterial({ color: '#7a1010', emissive: '#ff2020', emissiveIntensity: 0.15 });
  for (const s of [-1, 1]) body.add(box(0.06, 0.14, 0.34, brakeLights, -L / 2 - 0.03, 0.08, s * (W / 2 - 0.3)));

  let siren: CarModel['siren'];
  if (kind === 'police') {
    // black & white livery
    // black & white: white doors and roof
    body.add(box(L * 0.5, d.hy * 1.2, W * 1.02, flat('#f4f4f4'), -L * 0.05, -0.02, 0));
    body.add(box(L * 0.4, 0.04, W * 0.8, flat('#f4f4f4'), -L * 0.05, d.hy + 0.6, 0));
    const red = new THREE.MeshStandardMaterial({ color: '#601010', emissive: '#ff2a2a', emissiveIntensity: 0 });
    const blue = new THREE.MeshStandardMaterial({ color: '#102060', emissive: '#2a6bff', emissiveIntensity: 0 });
    body.add(box(0.3, 0.14, 0.5, red, -0.2, d.hy + 0.68, 0.3));
    body.add(box(0.3, 0.14, 0.5, blue, -0.2, d.hy + 0.68, -0.3));
    siren = { red, blue };
  }
  if (kind === 'taxi') body.add(box(0.35, 0.18, 0.6, glow('#ffe066', 0.5), -0.2, d.hy + 0.68, 0));

  // wheels
  const wheels: THREE.Object3D[] = [];
  const tireGeo = new THREE.CylinderGeometry(0.4, 0.4, 0.3, 10);
  tireGeo.rotateX(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.32, 6);
  rimGeo.rotateX(Math.PI / 2);
  for (const [x, z] of wheelLayout(kind)) {
    const pivot = new THREE.Group(); // steering rotates this
    const spin = new THREE.Group(); // rolling rotates this
    const tire = new THREE.Mesh(tireGeo, flat(Palette.tire));
    tire.castShadow = true;
    spin.add(tire, new THREE.Mesh(rimGeo, flat(Palette.rim)));
    pivot.add(spin);
    pivot.position.set(x, -0.35, z);
    root.add(pivot);
    wheels.push(pivot);
  }
  return { root, body, wheels, headlights, brakeLights, siren };
}

/** Wheel attachment points (chassis space): FL, FR, RL, RR. +Z is the car's right side. */
export function wheelLayout(kind: CarStyle['kind']): [number, number][] {
  const d = carDims(kind);
  const fx = d.hx * 0.64, rx = -d.hx * 0.64, z = d.hz - 0.02;
  return [[fx, -z], [fx, z], [rx, -z], [rx, z]];
}

export interface PersonModel {
  root: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  torso: THREE.Mesh;
}

/** Simple blocky humanoid, feet at y=0, facing +X, ~1.8 m tall. */
export function createPersonModel(shirt: string, pants: string, skin = '#d9a77f', hair = '#2b1d14'): PersonModel {
  const root = new THREE.Group();
  const shirtM = flat(shirt), pantsM = flat(pants), skinM = flat(skin), hairM = flat(hair);
  const limb = (m: THREE.Material, len: number, w: number, x: number, y: number, z: number) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    const mesh = box(w, len, w, m, 0, -len / 2, 0);
    g.add(mesh);
    root.add(g);
    return g;
  };
  const legL = limb(pantsM, 0.85, 0.22, 0, 0.88, -0.13);
  const legR = limb(pantsM, 0.85, 0.22, 0, 0.88, 0.13);
  const torso = box(0.32, 0.62, 0.52, shirtM, 0, 1.2, 0);
  root.add(torso);
  const armL = limb(shirtM, 0.62, 0.16, 0, 1.48, -0.35);
  const armR = limb(shirtM, 0.62, 0.16, 0, 1.48, 0.35);
  // hands
  armL.add(box(0.15, 0.14, 0.15, skinM, 0, -0.68, 0));
  armR.add(box(0.15, 0.14, 0.15, skinM, 0, -0.68, 0));
  root.add(box(0.3, 0.3, 0.28, skinM, 0, 1.68, 0));
  root.add(box(0.32, 0.1, 0.3, hairM, -0.01, 1.86, 0));
  return { root, armL, armR, legL, legR, torso };
}

/** Walk cycle: phase in radians, amount 0..1 (0 = standing). */
export function animatePerson(p: PersonModel, phase: number, amount: number) {
  const s = Math.sin(phase) * 0.7 * amount;
  p.legL.rotation.z = s;
  p.legR.rotation.z = -s;
  p.armL.rotation.z = -s * 0.8;
  p.armR.rotation.z = s * 0.8;
  p.torso.position.y = 1.2 + Math.abs(Math.cos(phase)) * 0.04 * amount;
}

/** Geometries for instanced street furniture. */
export function treeGeometries() {
  const trunk = new THREE.CylinderGeometry(0.18, 0.26, 2.2, 5);
  trunk.translate(0, 1.1, 0);
  const crown = new THREE.IcosahedronGeometry(1.7, 0);
  crown.scale(1, 1.15, 1);
  crown.translate(0, 3.4, 0);
  return { trunk, crown };
}

export function lampGeometries() {
  const pole = new THREE.CylinderGeometry(0.08, 0.11, 6, 5);
  pole.translate(0, 3, 0);
  const arm = new THREE.BoxGeometry(1.4, 0.1, 0.1);
  arm.translate(0.65, 5.95, 0);
  const bulb = new THREE.BoxGeometry(0.5, 0.15, 0.3);
  bulb.translate(1.25, 5.85, 0);
  return { pole, arm, bulb };
}

/** Wedge ramp: length along +X rising to `height`. */
export function rampGeometry(length = 12, width = 7, height = 2.6) {
  const g = new THREE.BufferGeometry();
  const hl = length / 2, hw = width / 2;
  // 6 vertices of a triangular prism
  const v = [
    [-hl, 0, -hw], [hl, 0, -hw], [hl, height, -hw],
    [-hl, 0, hw], [hl, 0, hw], [hl, height, hw],
  ];
  const tris = [
    [0, 2, 1], [3, 4, 5], // sides
    [0, 3, 5], [0, 5, 2], // slope
    [1, 2, 5], [1, 5, 4], // back
    [0, 1, 4], [0, 4, 3], // bottom
  ];
  const pos: number[] = [];
  for (const t of tris) for (const i of t) pos.push(...v[i]);
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return { geometry: g, points: v.flat() };
}

export function createCapitol() {
  const g = new THREE.Group();
  const m = flat(Palette.capitol);
  const dome = flat(Palette.capitolDome);
  g.add(box(90, 16, 34, m, 0, 8, 0));
  g.add(box(30, 20, 52, m, 0, 10, 0));
  for (const s of [-1, 1]) g.add(box(16, 20, 40, m, s * 36, 10, 0));
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(11, 12, 14, 14), m);
  drum.position.y = 27;
  const domeM = new THREE.Mesh(new THREE.SphereGeometry(11, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), dome);
  domeM.position.y = 34;
  domeM.scale.y = 1.35;
  const lantern = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 2, 6, 8), dome);
  lantern.position.y = 52;
  const spire = new THREE.Mesh(new THREE.ConeGeometry(1, 5, 6), flat('#d4af37'));
  spire.position.y = 57.5;
  // columns along the front (+Z faces south toward Congress Ave)
  for (let i = -5; i <= 5; i++) {
    const c = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 14, 6), dome);
    c.position.set(i * 2.6, 7, 27);
    g.add(c);
  }
  g.add(box(32, 2.5, 6, dome, 0, 15, 27));
  for (const o of [drum, domeM, lantern, spire]) {
    o.castShadow = true;
    g.add(o);
  }
  return g;
}

/** Floating mission / waypoint beacon. */
export function createBeacon(color: string, radius = 3) {
  const g = new THREE.Group();
  const ring = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, 2.5, 24, 1, true),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }),
  );
  ring.position.y = 1.25;
  const pillar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.4, 0.4, 60, 8, 1, true),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.18, depthWrite: false }),
  );
  pillar.position.y = 30;
  g.add(ring, pillar);
  return g;
}
