import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Smooth "stylized realistic" cars: the body is a side-profile silhouette
 * extruded across the car's width with beveled edges, with wheel arches cut
 * into the profile, clear-coat paint, reflective tinted glass and chrome rims.
 * All models face local +X, Y up; dimensions match the physics chassis.
 */

export interface CarModel {
  root: THREE.Group;
  body: THREE.Group; // everything except wheels
  wheels: THREE.Object3D[]; // FL, FR, RL, RR (pivot → spin → meshes)
  headlights: THREE.Mesh[];
  brakeLights: THREE.MeshStandardMaterial;
  paint: THREE.MeshPhysicalMaterial;
  siren?: { red: THREE.MeshStandardMaterial; blue: THREE.MeshStandardMaterial };
  /** Painted body shell (dented by crashes). */
  shell: THREE.Mesh;
  glass: THREE.Mesh;
  /** Parts that can break off: userData.side = 'front' | 'rear' | 'left' | 'right'. */
  detachables: THREE.Object3D[];
}

export interface CarStyle {
  color: string;
  kind?: 'sedan' | 'police' | 'sports' | 'taxi' | 'van';
}

/** Chassis half-extents shared with physics (Vehicle.ts). */
export const CAR_DIMS = {
  sedan: { hx: 2.1, hy: 0.42, hz: 0.92 },
  sports: { hx: 2.15, hy: 0.36, hz: 0.95 },
  van: { hx: 2.4, hy: 0.7, hz: 1.0 },
} as const;

export function carDims(kind: CarStyle['kind']) {
  return kind === 'sports' ? CAR_DIMS.sports : kind === 'van' ? CAR_DIMS.van : CAR_DIMS.sedan;
}

/** Wheel attachment points (chassis space): FL, FR, RL, RR. +Z is the car's right side. */
export function wheelLayout(kind: CarStyle['kind']): [number, number][] {
  const d = carDims(kind);
  const fx = d.hx * 0.64, rx = -d.hx * 0.64, z = d.hz - 0.02;
  return [[fx, -z], [fx, z], [rx, -z], [rx, z]];
}

type P = [number, number];

/** Side silhouettes (x forward, y up, chassis-centered) and window outlines. */
const PROFILES: Record<'sedan' | 'sports' | 'van', { body: P[]; glass: P[]; wheelX: number; arch: number }> = {
  sedan: {
    body: [[2.12, -0.05], [2.06, 0.2], [1.9, 0.27], [0.95, 0.36], [0.25, 0.8], [-0.85, 0.82], [-1.62, 0.42], [-2.06, 0.36], [-2.15, 0.12]],
    glass: [[0.9, 0.38], [0.27, 0.77], [-0.84, 0.79], [-1.57, 0.43]],
    wheelX: 1.344,
    arch: 0.47,
  },
  sports: {
    body: [[2.17, -0.08], [2.12, 0.1], [1.95, 0.17], [0.7, 0.3], [-0.05, 0.64], [-0.8, 0.66], [-1.75, 0.36], [-2.15, 0.33], [-2.2, 0.1]],
    glass: [[0.66, 0.32], [-0.03, 0.61], [-0.78, 0.63], [-1.6, 0.38]],
    wheelX: 1.376,
    arch: 0.47,
  },
  van: {
    body: [[2.38, -0.05], [2.36, 0.35], [2.05, 0.55], [1.55, 1.3], [1.2, 1.42], [-2.3, 1.42], [-2.42, 1.2], [-2.42, -0.05]],
    glass: [[2.0, 0.6], [1.52, 1.27], [0.6, 1.27], [0.6, 0.62]],
    wheelX: 1.536,
    arch: 0.48,
  },
};

function silhouette(points: P[], wheelX: number, arch: number) {
  const s = new THREE.Shape();
  const bottom = -0.32;
  const rear = points[points.length - 1][0];
  const front = points[0][0];
  s.moveTo(rear, bottom);
  // underside with wheel arches (rear then front)
  for (const wx of [-wheelX, wheelX]) {
    s.lineTo(wx - arch, bottom);
    s.absarc(wx, bottom - 0.05, arch, Math.PI, 0, true);
  }
  s.lineTo(front, bottom);
  for (const [x, y] of points) s.lineTo(x, y);
  s.lineTo(rear, bottom);
  return s;
}

function extrude(shape: THREE.Shape, width: number, bevel: number) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: width - bevel * 2, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 10,
  });
  g.translate(0, 0, -(width - bevel * 2) / 2);
  g.computeVertexNormals();
  return g;
}

const tireMat = new THREE.MeshStandardMaterial({ color: '#141414', roughness: 0.9 });
const rimMat = new THREE.MeshStandardMaterial({ color: '#d8dbe0', metalness: 1, roughness: 0.25 });
const trimMat = new THREE.MeshStandardMaterial({ color: '#1b1d21', roughness: 0.6 });
const chromeMat = new THREE.MeshStandardMaterial({ color: '#e5e8ec', metalness: 1, roughness: 0.15 });
const glassMat = new THREE.MeshPhysicalMaterial({ color: '#0f1922', metalness: 0.6, roughness: 0.05, clearcoat: 1, envMapIntensity: 1.5 });

let tireGeo: THREE.BufferGeometry | null = null;
let rimGeo: THREE.BufferGeometry | null = null;
function wheelGeos() {
  if (!tireGeo) {
    // rounded tire: a lathe of a rounded rectangle cross-section
    const pts: THREE.Vector2[] = [];
    const R = 0.4, r = 0.27, w = 0.13;
    for (let i = 0; i <= 8; i++) {
      const a = -Math.PI / 2 + (i / 8) * Math.PI;
      pts.push(new THREE.Vector2(R - 0.06 + Math.cos(a) * 0.06, Math.sin(a) * w));
    }
    pts.unshift(new THREE.Vector2(r, -w));
    pts.push(new THREE.Vector2(r, w));
    tireGeo = new THREE.LatheGeometry(pts, 24);
    tireGeo.rotateX(Math.PI / 2); // axle along Z
    // rim + five spokes merged into one geometry (one draw call per wheel)
    const disc = new THREE.CylinderGeometry(0.27, 0.27, 0.2, 18);
    disc.rotateX(Math.PI / 2);
    const parts: THREE.BufferGeometry[] = [disc];
    for (let k = 0; k < 5; k++) {
      const spoke = new THREE.BoxGeometry(0.06, 0.42, 0.04);
      spoke.rotateZ((k / 5) * Math.PI * 2);
      for (const z of [-0.1, 0.1]) parts.push(spoke.clone().translate(0, 0, z));
    }
    rimGeo = mergeGeometries(parts.map((g) => g.toNonIndexed()));
  }
  return { tire: tireGeo, rim: rimGeo! };
}

export function createCarModel(style: CarStyle): CarModel {
  const kind = style.kind ?? 'sedan';
  const pk = kind === 'sports' ? 'sports' : kind === 'van' ? 'van' : 'sedan';
  const prof = PROFILES[pk];
  const d = carDims(kind);
  const W = d.hz * 2;
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const paint = new THREE.MeshPhysicalMaterial({
    color: style.color, metalness: 0.35, roughness: 0.38, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 1.2,
  });
  const shell = new THREE.Mesh(extrude(silhouette(prof.body, prof.wheelX, prof.arch), W, 0.09), paint);
  shell.castShadow = shell.receiveShadow = true;
  body.add(shell);

  // glass: same outline nudged outward so it sits on top of the paint
  const gs = new THREE.Shape(offsetPoly(prof.glass, 0.035).map(([x, y]) => new THREE.Vector2(x, y)));
  const glass = new THREE.Mesh(extrude(gs, W + 0.03, 0.05), glassMat);
  body.add(glass);
  // B-pillar between the side windows
  const gx = (prof.glass[1][0] + prof.glass[2][0]) / 2 - 0.15;
  const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.42, W * 0.99 + 0.04), paint);
  pillar.position.set(gx, (prof.glass[0][1] + prof.glass[1][1]) / 2 + 0.03, 0);
  body.add(pillar);

  // bumpers, grille, mirrors, trim
  const front = prof.body[0][0], rear = prof.body[prof.body.length - 1][0];
  const detachables: THREE.Object3D[] = [];
  const detach = (o: THREE.Object3D, side: string) => {
    o.userData.side = side;
    detachables.push(o);
  };
  const bump = (x: number) => {
    const b = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, W - 0.3, 4, 10), trimMat);
    b.rotation.x = Math.PI / 2;
    b.position.set(x, -0.18, 0);
    body.add(b);
    detach(b, x > 0 ? 'front' : 'rear');
  };
  bump(front + 0.02);
  bump(rear - 0.02);
  const grille = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.14, W * 0.5), trimMat);
  grille.position.set(front + 0.01, 0.05, 0);
  body.add(grille);
  detach(grille, 'front');
  for (const s of [-1, 1]) {
    const mirror = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), paint);
    mirror.scale.set(0.8, 0.7, 1.3);
    mirror.position.set(prof.glass[0][0] - 0.15, prof.glass[0][1] + 0.08, s * (W / 2 + 0.06));
    body.add(mirror);
    detach(mirror, s > 0 ? 'left' : 'right');
    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.03, 0.02), chromeMat);
    handle.position.set(gx + 0.35, prof.glass[0][1] - 0.08, s * (W / 2 + 0.005));
    body.add(handle);
  }

  // lights
  const headlights: THREE.Mesh[] = [];
  for (const s of [-1, 1]) {
    const h = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.06, 0.22, 4, 8),
      new THREE.MeshStandardMaterial({ color: '#fff6d8', emissive: '#fff6d8', emissiveIntensity: 0.4, roughness: 0.2 }),
    );
    h.rotation.x = Math.PI / 2;
    h.position.set(front - 0.02, 0.13, s * (W / 2 - 0.28));
    headlights.push(h);
    body.add(h);
  }
  const brakeLights = new THREE.MeshStandardMaterial({ color: '#7a1010', emissive: '#ff2020', emissiveIntensity: 0.15 });
  for (const s of [-1, 1]) {
    const t = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.1, 0.42), brakeLights);
    t.position.set(rear + 0.02, prof.body[prof.body.length - 2][1] - 0.12, s * (W / 2 - 0.3));
    body.add(t);
  }

  let siren: CarModel['siren'];
  if (kind === 'police') {
    // black-and-white: white door panels over the black paint
    const doorShape = new THREE.Shape([new THREE.Vector2(-0.95, -0.22), new THREE.Vector2(1.0, -0.22), new THREE.Vector2(0.95, 0.33), new THREE.Vector2(-1.0, 0.36)]);
    const doors = new THREE.Mesh(extrude(doorShape, W + 0.05, 0.05), new THREE.MeshPhysicalMaterial({ color: '#f4f4f4', clearcoat: 1, roughness: 0.35 }));
    body.add(doors);
    const red = new THREE.MeshStandardMaterial({ color: '#601010', emissive: '#ff2a2a', emissiveIntensity: 0 });
    const blue = new THREE.MeshStandardMaterial({ color: '#102060', emissive: '#2a6bff', emissiveIntensity: 0 });
    const roofY = Math.max(...prof.body.map((p) => p[1]));
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.06, 1.2), trimMat);
    base.position.set(-0.3, roofY + 0.04, 0);
    body.add(base);
    for (const [m, z] of [[red, 0.3], [blue, -0.3]] as const) {
      const l = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.4, 4, 8), m);
      l.rotation.x = Math.PI / 2;
      l.position.set(-0.3, roofY + 0.14, z);
      body.add(l);
    }
    siren = { red, blue };
  }
  if (kind === 'taxi') {
    const roofY = Math.max(...prof.body.map((p) => p[1]));
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.18, 0.7), new THREE.MeshStandardMaterial({ color: '#ffe066', emissive: '#ffe066', emissiveIntensity: 0.6 }));
    sign.position.set(-0.3, roofY + 0.12, 0);
    body.add(sign);
  }
  if (kind === 'sports') {
    const wing = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.04, W * 0.95), paint);
    wing.position.set(rear + 0.15, 0.55, 0);
    body.add(wing);
    detach(wing, 'rear');
    for (const s of [-0.6, 0.6]) {
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.2, 0.05), trimMat);
      strut.position.set(rear + 0.18, 0.44, s);
      body.add(strut);
    }
  }

  // wheels
  const { tire, rim } = wheelGeos();
  const wheels: THREE.Object3D[] = [];
  for (const [x, z] of wheelLayout(kind)) {
    const pivot = new THREE.Group();
    const spin = new THREE.Group();
    const t = new THREE.Mesh(tire, tireMat);
    t.castShadow = true;
    const r = new THREE.Mesh(rim, rimMat);
    spin.add(t, r);
    pivot.add(spin);
    pivot.position.set(x, -0.35, z);
    root.add(pivot);
    wheels.push(pivot);
  }
  return { root, body, wheels, headlights, brakeLights, paint, siren, shell, glass, detachables };
}

/** Push a convex polygon's outline outward by d (miter offset). */
function offsetPoly(pts: P[], d: number): P[] {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
    area += x0 * y1 - x1 * y0;
  }
  const sgn = area > 0 ? 1 : -1; // outward normal side
  return pts.map((p, i) => {
    const a = pts[(i - 1 + pts.length) % pts.length], b = pts[(i + 1) % pts.length];
    const n1 = norm([p[1] - a[1], -(p[0] - a[0])]), n2 = norm([b[1] - p[1], -(b[0] - p[0])]);
    const n = norm([n1[0] + n2[0], n1[1] + n2[1]]);
    return [p[0] + n[0] * d * sgn, p[1] + n[1] * d * sgn] as P;
  });
}
function norm([x, y]: P): P {
  const l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
}
