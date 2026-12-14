import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createPerson, randomAppearance, type PersonModel } from './People';
import { flat, Palette } from './Materials';

/**
 * Low-poly model factories. All models face local +X with Y up.
 * Swap these for GLTF assets later without touching gameplay code.
 */

export { createCarModel, carDims, wheelLayout, CAR_DIMS, type CarModel, type CarStyle } from './CarModels';
export { animatePerson, createPerson, randomAppearance, type Appearance, type PersonModel } from './People';

/**
 * Back-compat helper: a person from just shirt/pants/skin/hair colors
 * (other features random). Used by pedestrians and mission NPCs.
 */
export function createPersonModel(shirt: string, pants: string, skin = '#d9a77f', hair = '#2b1d14'): PersonModel {
  const a = randomAppearance();
  return createPerson({ ...a, topColor: shirt, legsColor: pants, skin, hairColor: hair });
}

const box = (w: number, h: number, d: number, m: THREE.Material, x = 0, y = 0, z = 0) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
};

/** Geometries for instanced street furniture. */
export function treeGeometries() {
  // Texas live oak: short trunk, wide lumpy canopy built from several smooth blobs
  const trunk = new THREE.CylinderGeometry(0.16, 0.3, 2.4, 8);
  trunk.translate(0, 1.2, 0);
  const blobs: THREE.BufferGeometry[] = [];
  const spots: [number, number, number, number][] = [[0, 3.3, 0, 1.5], [1.3, 3.0, 0.3, 1.1], [-1.2, 3.1, -0.4, 1.15], [0.3, 3.0, 1.2, 1.05], [-0.4, 3.2, -1.2, 1.0], [0.2, 3.9, -0.2, 1.0]];
  for (const [x, y, z, r] of spots) {
    const g = new THREE.IcosahedronGeometry(r, 2);
    g.scale(1, 0.72, 1);
    g.translate(x, y, z);
    blobs.push(g.toNonIndexed());
  }
  const crown = mergeGeometries(blobs)!;
  crown.computeVertexNormals();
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
