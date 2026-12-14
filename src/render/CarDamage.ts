import * as THREE from 'three';
import { Group, groups, RAPIER, type Physics } from '../physics/Physics';
import type { CarModel } from './CarModels';

/**
 * Visible crash damage: dents pushed into the body shell where the car was
 * hit, cracked glass, and bumpers / mirrors / spoilers that break off and
 * tumble away as physics debris.
 */

interface DentState {
  orig: Float32Array;
  glassOrig: Float32Array;
  total: number;
  cracked: boolean;
}

const states = new WeakMap<CarModel, DentState>();
const crackedGlass = new THREE.MeshStandardMaterial({ color: '#8fa3b0', roughness: 0.55, metalness: 0.2, transparent: true, opacity: 0.85 });

function state(m: CarModel): DentState {
  let s = states.get(m);
  if (!s) {
    s = {
      orig: (m.shell.geometry.attributes.position.array as Float32Array).slice(),
      glassOrig: (m.glass.geometry.attributes.position.array as Float32Array).slice(),
      total: 0,
      cracked: false,
    };
    states.set(m, s);
  }
  return s;
}

function push(geo: THREE.BufferGeometry, orig: Float32Array, p: THREE.Vector3, dir: THREE.Vector3, radius: number, depth: number, maxDent: number) {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const a = pos.array as Float32Array;
  let moved = false;
  for (let i = 0; i < a.length; i += 3) {
    const dx = a[i] - p.x, dy = a[i + 1] - p.y, dz = a[i + 2] - p.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > radius * radius) continue;
    const k = 1 - Math.sqrt(d2) / radius;
    const amt = depth * k * k;
    let nx = a[i] + dir.x * amt, ny = a[i + 1] + dir.y * amt, nz = a[i + 2] + dir.z * amt;
    // never push a vertex further than maxDent from where it started
    const ox = nx - orig[i], oy = ny - orig[i + 1], oz = nz - orig[i + 2];
    const ol = Math.hypot(ox, oy, oz);
    if (ol > maxDent) {
      nx = orig[i] + (ox / ol) * maxDent;
      ny = orig[i + 1] + (oy / ol) * maxDent;
      nz = orig[i + 2] + (oz / ol) * maxDent;
    }
    a[i] = nx;
    a[i + 1] = ny;
    a[i + 2] = nz;
    moved = true;
  }
  if (moved) {
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }
  return moved;
}

/** The side of the car a local-space point is on. */
export function sideOf(local: THREE.Vector3, hx: number) {
  if (local.x > hx * 0.55) return 'front';
  if (local.x < -hx * 0.55) return 'rear';
  return local.z > 0 ? 'left' : 'right';
}

/**
 * Dent the car at `local` (car-local point on the hull) with a crash of
 * `strength` (≈ damage points, 0..50). Returns parts that broke off, already
 * removed from the model, for the caller to turn into debris.
 */
export function dentCar(m: CarModel, local: THREE.Vector3, strength: number, hx: number) {
  const s = state(m);
  const p = local.clone();
  // push inward, toward the middle of the car, mostly horizontally
  const dir = new THREE.Vector3(-p.x * 0.6, -0.25, -p.z).normalize();
  const radius = 0.55 + Math.min(strength, 40) * 0.025;
  const depth = Math.min(0.38, strength * 0.016);
  push(m.shell.geometry, s.orig, p, dir, radius, depth, 0.32);
  push(m.glass.geometry, s.glassOrig, p, dir, radius * 0.9, depth * 0.8, 0.2);
  s.total += strength;
  if (!s.cracked && (s.total > 45 || strength > 22)) {
    s.cracked = true;
    m.glass.material = crackedGlass;
  }
  // parts on the hit side break off on hard hits
  const side = sideOf(p, hx);
  const off: THREE.Object3D[] = [];
  for (const o of [...m.detachables]) {
    if (o.userData.side !== side || !o.parent) continue;
    const chance = (strength - 8) / 25;
    if (Math.random() < chance) {
      off.push(o);
      m.detachables.splice(m.detachables.indexOf(o), 1);
    }
  }
  return off;
}

interface Piece {
  obj: THREE.Object3D;
  body: RAPIER.RigidBody;
  life: number;
}

/** Car parts lying around (and tumbling) after crashes. */
export class Debris {
  private pieces: Piece[] = [];

  constructor(private physics: Physics, private scene: THREE.Scene) {}

  /** Detach `obj` from its parent and let it fly with velocity `vel`. */
  add(obj: THREE.Object3D, vel: THREE.Vector3) {
    obj.updateWorldMatrix(true, false);
    const pos = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    obj.matrixWorld.decompose(pos, q, sc);
    obj.removeFromParent();
    obj.position.copy(pos);
    obj.quaternion.copy(q);
    obj.scale.copy(sc);
    this.scene.add(obj);
    // collider in the piece's own frame, from its geometry's local bounds
    const geo = (obj as THREE.Mesh).geometry;
    if (geo && !geo.boundingBox) geo.computeBoundingBox();
    const size = geo?.boundingBox ? geo.boundingBox.getSize(new THREE.Vector3()).multiply(sc) : new THREE.Vector3(0.3, 0.3, 0.3);
    const body = this.physics.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(pos.x, pos.y, pos.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setLinvel(vel.x, vel.y, vel.z)
        .setAngvel({ x: (Math.random() - 0.5) * 10, y: (Math.random() - 0.5) * 10, z: (Math.random() - 0.5) * 10 })
        .setLinearDamping(0.3)
        .setAngularDamping(0.6),
    );
    const he = (v: number) => Math.max(0.04, v / 2);
    this.physics.world.createCollider(
      RAPIER.ColliderDesc.cuboid(he(size.x), he(size.y), he(size.z))
        .setDensity(300)
        .setFriction(0.8)
        .setRestitution(0.3)
        .setCollisionGroups(groups(Group.DEBRIS, Group.STATIC | Group.VEHICLE)),
      body,
    );
    this.pieces.push({ obj, body, life: 25 });
    if (this.pieces.length > 40) this.remove(this.pieces[0]);
  }

  update(dt: number) {
    for (const p of [...this.pieces]) {
      p.life -= dt;
      const t = p.body.translation(), r = p.body.rotation();
      p.obj.position.set(t.x, t.y, t.z);
      p.obj.quaternion.set(r.x, r.y, r.z, r.w);
      if (p.life <= 0 || t.y < -40) this.remove(p);
    }
  }

  get count() {
    return this.pieces.length;
  }

  private remove(p: Piece) {
    this.scene.remove(p.obj);
    this.physics.world.removeRigidBody(p.body);
    this.pieces.splice(this.pieces.indexOf(p), 1);
  }
}
