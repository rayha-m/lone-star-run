import * as THREE from 'three';

/**
 * Smooth stylized people built from capsules and spheres, fully driven by an
 * Appearance (body, skin, hair, clothes, hat, glasses), so the clothing store,
 * barber and character switching can restyle anyone at runtime.
 * Feet at y = 0, facing +X, about 1.8 m tall.
 */

export type HairStyle = 'short' | 'buzz' | 'long' | 'ponytail' | 'curly' | 'bald';
export type TopStyle = 'tee' | 'hoodie' | 'tank' | 'jacket' | 'flannel';
export type LegStyle = 'jeans' | 'shorts' | 'skirt';
export type HatStyle = 'none' | 'cap' | 'cowboy' | 'beanie';

export interface Appearance {
  body: 'm' | 'f';
  skin: string;
  hair: HairStyle;
  hairColor: string;
  top: TopStyle;
  topColor: string;
  legs: LegStyle;
  legsColor: string;
  shoes: string;
  hat: HatStyle;
  hatColor: string;
  glasses: boolean;
}

export interface PersonModel {
  root: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  torso: THREE.Object3D;
  head: THREE.Group;
  /** Right-hand attachment point (weapons). */
  hand: THREE.Group;
  appearance: Appearance;
}

const mats = new Map<string, THREE.MeshStandardMaterial>();
function mat(color: string, rough = 0.8) {
  const k = `${color}:${rough}`;
  let m = mats.get(k);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness: rough });
    mats.set(k, m);
  }
  return m;
}

const geo = {
  limb: (r: number, len: number) => {
    const g = new THREE.CapsuleGeometry(r, len, 4, 10);
    g.translate(0, -len / 2 - r * 0.5, 0);
    return g;
  },
};

function mesh(g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) {
  const o = new THREE.Mesh(g, m);
  o.position.set(x, y, z);
  o.castShadow = true;
  return o;
}

export function createPerson(a: Appearance): PersonModel {
  const root = new THREE.Group();
  const f = a.body === 'f';
  const shoulder = f ? 0.2 : 0.24;
  const skin = mat(a.skin, 0.6);
  const top = mat(a.topColor, a.top === 'jacket' ? 0.5 : 0.85);
  const legsM = mat(a.legsColor, 0.85);

  // legs (pivot at hip)
  const legs: THREE.Group[] = [];
  for (const side of [-1, 1]) {
    const g = new THREE.Group();
    g.position.set(0, 0.92, side * 0.11);
    const covered = a.legs === 'jeans';
    g.add(mesh(geo.limb(0.085, 0.38), legsM)); // thigh
    const shin = mesh(geo.limb(0.07, 0.36), covered ? legsM : skin, 0, -0.42, 0);
    g.add(shin);
    const shoe = mesh(new THREE.CapsuleGeometry(0.065, 0.14, 4, 8), mat(a.shoes, 0.6), 0.05, -0.86, 0);
    shoe.rotation.z = Math.PI / 2;
    g.add(shoe);
    root.add(g);
    legs.push(g);
  }
  if (a.legs === 'skirt') {
    const skirt = mesh(new THREE.CylinderGeometry(0.17, 0.27, 0.36, 14), legsM, 0, 0.8, 0);
    root.add(skirt);
  }
  // hips + torso
  root.add(mesh(new THREE.CapsuleGeometry(0.15, 0.12, 4, 10).rotateX(Math.PI / 2), legsM, 0, 0.96, 0));
  const torso = new THREE.Group();
  torso.position.y = 1.2;
  const chest = mesh(new THREE.CapsuleGeometry(f ? 0.16 : 0.18, 0.3, 6, 14), top);
  chest.scale.set(0.75, 1, 1.25);
  torso.add(chest);
  if (a.top === 'hoodie') torso.add(mesh(new THREE.TorusGeometry(0.12, 0.05, 6, 14).rotateX(Math.PI / 2), top, -0.05, 0.28, 0));
  if (a.top === 'jacket') {
    const lapel = mesh(new THREE.BoxGeometry(0.02, 0.36, 0.08), mat('#f4f4f4'), 0.13, 0.04, 0);
    torso.add(lapel);
  }
  if (a.top === 'flannel') {
    for (let i = -2; i <= 2; i++) torso.add(mesh(new THREE.BoxGeometry(0.005, 0.42, 0.012), mat('#2d3436'), 0.135, 0, i * 0.08));
  }
  root.add(torso);

  // arms (pivot at shoulder)
  const arms: THREE.Group[] = [];
  let hand = new THREE.Group();
  for (const side of [-1, 1]) {
    const g = new THREE.Group();
    g.position.set(0, 1.44, side * (shoulder + 0.07));
    const sleeveLong = a.top === 'hoodie' || a.top === 'jacket' || a.top === 'flannel';
    g.add(mesh(geo.limb(0.06, 0.24), a.top === 'tank' ? skin : top));
    g.add(mesh(geo.limb(0.052, 0.24), sleeveLong ? top : skin, 0, -0.3, 0));
    const h = new THREE.Group();
    h.position.set(0, -0.62, 0);
    h.add(mesh(new THREE.SphereGeometry(0.055, 10, 8), skin));
    g.add(h);
    if (side === 1) hand = h;
    root.add(g);
    arms.push(g);
  }

  // head
  const head = new THREE.Group();
  head.position.y = 1.66;
  head.add(mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.1, 10), skin, 0, -0.08, 0)); // neck
  const skull = mesh(new THREE.SphereGeometry(0.12, 18, 14), skin, 0, 0.06, 0);
  skull.scale.set(1, 1.12, 0.95);
  head.add(skull);
  head.add(mesh(new THREE.SphereGeometry(0.03, 8, 6), skin, 0.12, 0.04, 0)); // nose
  for (const s of [-1, 1]) {
    head.add(mesh(new THREE.SphereGeometry(0.018, 8, 6), mat('#1a1a1a', 0.3), 0.108, 0.085, s * 0.045));
    head.add(mesh(new THREE.SphereGeometry(0.025, 8, 6), skin, 0, 0.06, s * 0.118)); // ears
  }
  const hairM = mat(a.hairColor, 0.7);
  const cap = (scale = 1.04, cut = 0.55) => {
    const h = mesh(new THREE.SphereGeometry(0.125 * scale, 18, 12, 0, Math.PI * 2, 0, Math.PI * cut), hairM, -0.01, 0.075, 0);
    h.scale.set(1.02, 1.12, 1);
    return h;
  };
  if (a.hair === 'short') head.add(cap());
  if (a.hair === 'buzz') head.add(cap(1.01, 0.5));
  if (a.hair === 'curly') {
    head.add(cap(1.1, 0.6));
    for (let i = 0; i < 10; i++) {
      const t = (i / 10) * Math.PI * 2;
      head.add(mesh(new THREE.SphereGeometry(0.045, 8, 6), hairM, Math.cos(t) * 0.09 - 0.02, 0.16, Math.sin(t) * 0.11));
    }
  }
  if (a.hair === 'long' || a.hair === 'ponytail') {
    head.add(cap(1.06, 0.6));
    if (a.hair === 'long') {
      const back = mesh(new THREE.CapsuleGeometry(0.11, 0.22, 4, 12), hairM, -0.07, -0.05, 0);
      back.scale.set(0.6, 1, 1.15);
      head.add(back);
    } else {
      const tail = mesh(new THREE.CapsuleGeometry(0.045, 0.2, 4, 8), hairM, -0.15, -0.02, 0);
      tail.rotation.z = -0.4;
      head.add(tail);
    }
  }
  // hats
  if (a.hat !== 'none') {
    const hm = mat(a.hatColor, 0.7);
    if (a.hat === 'cap') {
      head.add(mesh(new THREE.SphereGeometry(0.13, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), hm, -0.005, 0.1, 0));
      const bill = mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.015, 14, 1, false, -Math.PI / 2, Math.PI), hm, 0.08, 0.1, 0);
      head.add(bill);
    } else if (a.hat === 'beanie') {
      head.add(mesh(new THREE.SphereGeometry(0.132, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), hm, -0.01, 0.09, 0));
    } else if (a.hat === 'cowboy') {
      const brim = mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.02, 20), hm, 0, 0.13, 0);
      brim.scale.set(1, 1, 0.85);
      head.add(brim);
      head.add(mesh(new THREE.CylinderGeometry(0.1, 0.13, 0.16, 16), hm, 0, 0.21, 0));
      head.add(mesh(new THREE.CylinderGeometry(0.135, 0.135, 0.03, 16), mat('#2d1b0e'), 0, 0.15, 0));
    }
  }
  if (a.glasses) {
    for (const s of [-1, 1]) {
      const lens = mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.01, 12), mat('#111', 0.1), 0.122, 0.085, s * 0.048);
      lens.rotation.z = Math.PI / 2;
      head.add(lens);
    }
    head.add(mesh(new THREE.BoxGeometry(0.01, 0.01, 0.2), mat('#111'), 0.12, 0.09, 0));
  }
  root.add(head);
  return { root, armL: arms[0], armR: arms[1], legL: legs[0], legR: legs[1], torso, head, hand, appearance: { ...a } };
}

/** Walk cycle: phase in radians, amount 0..1 (0 = standing). */
export function animatePerson(p: PersonModel, phase: number, amount: number, aiming = false) {
  const s = Math.sin(phase) * 0.7 * amount;
  p.legL.rotation.z = s;
  p.legR.rotation.z = -s;
  p.armL.rotation.z = -s * 0.8;
  if (aiming) {
    // right arm raised forward holding the gun
    p.armR.rotation.set(0, 0, Math.PI / 2);
    p.armL.rotation.set(-0.35, 0, Math.PI / 2.3);
  } else {
    p.armR.rotation.set(0, 0, s * 0.8);
    p.armL.rotation.x = 0;
  }
  p.torso.position.y = 1.2 + Math.abs(Math.cos(phase)) * 0.03 * amount;
}

const SKINS = ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#ffdbac', '#a0673c', '#6b4226'];
const HAIRC = ['#1b1b1b', '#3b2416', '#6b4423', '#a67b5b', '#d9b26f', '#7f7f7f', '#b03a2e'];
const TOPS = ['#e74c3c', '#3498db', '#2ecc71', '#f1c40f', '#9b59b6', '#ecf0f1', '#e67e22', '#1abc9c', '#34495e', '#fd79a8', '#bf5700'];
const LEGS = ['#2d3436', '#636e72', '#0c2461', '#6d4c41', '#b2bec3', '#273c75'];

export function randomAppearance(rand = Math.random): Appearance {
  const pick = <T>(a: readonly T[]) => a[Math.floor(rand() * a.length)];
  const body = rand() < 0.5 ? 'f' : 'm';
  return {
    body,
    skin: pick(SKINS),
    hair: body === 'f' ? pick(['long', 'ponytail', 'curly', 'short'] as const) : pick(['short', 'buzz', 'curly', 'bald', 'short'] as const),
    hairColor: pick(HAIRC),
    top: pick(['tee', 'tee', 'hoodie', 'tank', 'flannel', 'jacket'] as const),
    topColor: pick(TOPS),
    legs: body === 'f' ? pick(['jeans', 'shorts', 'skirt'] as const) : pick(['jeans', 'jeans', 'shorts'] as const),
    legsColor: pick(LEGS),
    shoes: pick(['#f5f6fa', '#2d3436', '#8d6e63', '#c0392b']),
    // it's Austin: a few cowboy hats
    hat: rand() < 0.12 ? 'cowboy' : rand() < 0.15 ? 'cap' : 'none',
    hatColor: pick(['#8d6e63', '#2d3436', '#bf5700', '#f5f6fa', '#c8a165']),
    glasses: rand() < 0.2,
  };
}
