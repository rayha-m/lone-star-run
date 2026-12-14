import * as THREE from 'three';
import { Group, groups, RAPIER, type Physics } from '../physics/Physics';
import { carDims, createCarModel, type CarModel, type CarStyle } from '../render/Models';
import type { RoadGraph } from '../world/RoadGraph';
import type { RoadNode } from '../world/CityData';
import { rng, yawFromDir } from '../core/math';

interface Curve {
  p0: THREE.Vector2;
  p1: THREE.Vector2;
  p2: THREE.Vector2;
  len: number;
  turn: boolean;
}

export interface TrafficCar {
  id: number;
  style: CarStyle;
  model: CarModel;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  from: RoadNode;
  to: RoadNode;
  curve: Curve;
  s: number;
  speed: number;
  cruise: number;
  pos: THREE.Vector2;
  yaw: number;
  wheelSpin: number;
  honkT: number;
}

const RIDE_Y = 0.95;
const COLORS = ['#c0392b', '#2e86de', '#ecf0f1', '#2d3436', '#e1b12c', '#16a085', '#8e44ad', '#d35400', '#7f8c8d', '#1e3799'];

/**
 * Ambient traffic: lightweight kinematic cars that follow the right-hand lane
 * of the road graph, turn at intersections with Bézier curves, and brake for
 * whatever is ahead of them. They're only promoted to full physics cars when
 * the player steals or crashes into one (see Game.promoteTraffic).
 */
export class TrafficSystem {
  cars: TrafficCar[] = [];
  maxCars = 30;
  spawnRadius = 230;
  private r = rng(77);
  private nextId = 1;
  private maxW = new Map<number, number>();
  private tmp = new THREE.Vector2();
  private warmed = false;

  constructor(private physics: Physics, private scene: THREE.Scene, private graph: RoadGraph) {
    for (const e of graph.edges) {
      this.maxW.set(e.a, Math.max(this.maxW.get(e.a) ?? 0, e.width));
      this.maxW.set(e.b, Math.max(this.maxW.get(e.b) ?? 0, e.width));
    }
  }

  private laneOffset(a: RoadNode, b: RoadNode) {
    const l = this.graph.neighbours(a.id).find((x) => x.to === b.id);
    return (l?.edge.width ?? 12) / 4 + 0.2;
  }

  private straight(a: RoadNode, b: RoadNode): Curve {
    const off = this.laneOffset(a, b);
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const t0 = (this.maxW.get(a.id)! / 2 + 1.5) / len;
    const t1 = 1 - (this.maxW.get(b.id)! / 2 + 1.5) / len;
    const [x0, z0] = this.graph.lanePoint(a, b, Math.min(t0, 0.45), off);
    const [x2, z2] = this.graph.lanePoint(a, b, Math.max(t1, 0.55), off);
    const p0 = new THREE.Vector2(x0, z0), p2 = new THREE.Vector2(x2, z2);
    return { p0, p1: p0.clone().lerp(p2, 0.5), p2, len: p0.distanceTo(p2), turn: false };
  }

  private turnCurve(a: RoadNode, b: RoadNode, c: RoadNode): Curve {
    const inc = this.straight(a, b), out = this.straight(b, c);
    const p0 = inc.p2.clone(), p2 = out.p0.clone();
    // control point: intersection of the two lane lines (fallback: node center)
    const d1 = inc.p2.clone().sub(inc.p0).normalize();
    const d2 = out.p2.clone().sub(out.p0).normalize();
    const cross = d1.x * d2.y - d1.y * d2.x;
    let p1: THREE.Vector2;
    if (Math.abs(cross) > 0.2) {
      const t = ((p2.x - p0.x) * d2.y - (p2.y - p0.y) * d2.x) / cross;
      p1 = p0.clone().addScaledVector(d1, t);
    } else if (d1.dot(d2) < 0) {
      // U-turn: swing out past the node
      p1 = new THREE.Vector2(b.x, b.z).addScaledVector(d1, 6);
    } else p1 = p0.clone().lerp(p2, 0.5);
    let len = 0;
    let prev = p0.clone();
    for (let i = 1; i <= 8; i++) {
      const q = bezier(p0, p1, p2, i / 8, new THREE.Vector2());
      len += q.distanceTo(prev);
      prev = q;
    }
    return { p0, p1, p2, len: Math.max(len, 0.5), turn: true };
  }

  private chooseNext(from: RoadNode, at: RoadNode) {
    const opts = this.graph.neighbours(at.id).filter((l) => l.to !== from.id);
    if (!opts.length) return from; // dead end → U-turn
    return this.graph.node(this.r.pick(opts).to);
  }

  spawn(a: RoadNode, b: RoadNode, s: number) {
    const style: CarStyle = this.r.chance(0.12)
      ? { color: '#f1c40f', kind: 'taxi' }
      : this.r.chance(0.12)
        ? { color: this.r.pick(['#ecf0f1', '#95a5a6', '#2c3e50']), kind: 'van' }
        : { color: this.r.pick(COLORS), kind: 'sedan' };
    const d = carDims(style.kind);
    const curve = this.straight(a, b);
    const model = createCarModel(style);
    for (const w of model.wheels) w.position.y = -0.47;
    this.scene.add(model.root);
    const body = this.physics.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -50, 0));
    const collider = this.physics.world.createCollider(
      RAPIER.ColliderDesc.cuboid(d.hx, d.hy, d.hz).setCollisionGroups(groups(Group.TRAFFIC, Group.VEHICLE | Group.CHARACTER)),
      body,
    );
    const car: TrafficCar = {
      id: this.nextId++, style, model, body, collider, from: a, to: b, curve, s: Math.min(s, curve.len - 1),
      speed: 8, cruise: 11 + this.r.range(-1.5, 3), pos: new THREE.Vector2(), yaw: 0, wheelSpin: 0, honkT: 0,
    };
    this.physics.setOwner(collider, car);
    this.place(car, true);
    this.cars.push(car);
    return car;
  }

  remove(car: TrafficCar) {
    this.scene.remove(car.model.root);
    this.physics.removeCollider(car.collider);
    this.physics.world.removeRigidBody(car.body);
    this.cars = this.cars.filter((c) => c !== car);
  }

  private place(car: TrafficCar, teleport = false) {
    const t = car.s / car.curve.len;
    bezier(car.curve.p0, car.curve.p1, car.curve.p2, t, car.pos);
    const tan = bezierTangent(car.curve.p0, car.curve.p1, car.curve.p2, Math.min(0.999, t), this.tmp);
    if (tan.lengthSq() > 1e-6) car.yaw = yawFromDir(tan.x, tan.y);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), car.yaw);
    const p = { x: car.pos.x, y: RIDE_Y, z: car.pos.y };
    if (teleport) {
      car.body.setTranslation(p, true);
      car.body.setRotation(q, true);
    }
    car.body.setNextKinematicTranslation(p);
    car.body.setNextKinematicRotation(q);
  }

  /**
   * obstacles: things traffic should brake for (x, z, yaw or null if it's a
   * person / stationary blocker).
   */
  fixedUpdate(dt: number, focus: THREE.Vector3, obstacles: { x: number; z: number; yaw: number | null }[]) {
    // despawn far cars
    for (const c of [...this.cars]) {
      if (Math.hypot(c.pos.x - focus.x, c.pos.y - focus.z) > this.spawnRadius + 40) this.remove(c);
    }
    // spawn to keep density
    let tries = 0;
    const maxTries = this.warmed ? 6 : 600;
    while (this.cars.length < this.maxCars && tries++ < maxTries) {
      const e = this.r.pick(this.graph.edges);
      const [a, b] = this.r.chance(0.5) ? [this.graph.node(e.a), this.graph.node(e.b)] : [this.graph.node(e.b), this.graph.node(e.a)];
      const curve = this.straight(a, b);
      const s = this.r.range(0, curve.len);
      const p = bezier(curve.p0, curve.p1, curve.p2, s / curve.len, new THREE.Vector2());
      const d = Math.hypot(p.x - focus.x, p.y - focus.z);
      if (d > this.spawnRadius || (this.warmed && d < 90) || d < 25) continue;
      if (this.cars.some((c) => c.pos.distanceTo(p) < 14)) continue;
      if (obstacles.some((o) => Math.hypot(o.x - p.x, o.z - p.y) < 12)) continue;
      this.spawn(a, b, s);
    }
    this.warmed = true;

    for (const car of this.cars) {
      const fx = Math.cos(car.yaw), fz = -Math.sin(car.yaw);
      // look ahead for anything in our lane
      let block = Infinity;
      const check = (x: number, z: number, yaw: number | null) => {
        const dx = x - car.pos.x, dz = z - car.pos.y;
        const ahead = dx * fx + dz * fz;
        if (ahead < 1 || ahead > 18) return;
        const lateral = Math.abs(-dx * fz + dz * fx);
        if (lateral > 2.4) return;
        if (yaw !== null) {
          const align = Math.cos(yaw - car.yaw);
          if (align < 0.3 && ahead > 6) return; // crossing traffic: ignore unless right in front
        }
        block = Math.min(block, ahead);
      };
      for (const o of this.cars) if (o !== car) check(o.pos.x, o.pos.y, o.yaw);
      for (const o of obstacles) check(o.x, o.z, o.yaw);

      let target = car.curve.turn ? 6.5 : car.cruise;
      if (block < Infinity) target = Math.min(target, Math.max(0, (block - 5.5) * 1.2));
      const accel = target > car.speed ? 4 : 9;
      car.speed += Math.sign(target - car.speed) * Math.min(Math.abs(target - car.speed), accel * dt);
      car.s += car.speed * dt;
      while (car.s >= car.curve.len) {
        car.s -= car.curve.len;
        if (car.curve.turn) {
          car.curve = this.straight(car.from, car.to);
        } else {
          const next = this.chooseNext(car.from, car.to);
          car.curve = this.turnCurve(car.from, car.to, next);
          car.from = car.to;
          car.to = next;
        }
      }
      this.place(car);
      car.wheelSpin += car.speed * dt / 0.4;
    }
  }

  sync() {
    for (const c of this.cars) {
      c.model.root.position.set(c.pos.x, RIDE_Y, c.pos.y);
      c.model.root.rotation.set(0, c.yaw, 0);
      for (const w of c.model.wheels) w.children[0].rotation.z = -c.wheelSpin;
    }
  }

  nearest(x: number, z: number, maxDist: number) {
    let best: TrafficCar | null = null;
    let bd = maxDist;
    for (const c of this.cars) {
      const d = Math.hypot(c.pos.x - x, c.pos.y - z);
      if (d < bd) {
        bd = d;
        best = c;
      }
    }
    return best;
  }

  setHeadlights(on: boolean) {
    for (const c of this.cars)
      for (const h of c.model.headlights) (h.material as THREE.MeshStandardMaterial).emissiveIntensity = on ? 3 : 0.4;
  }
}

function bezier(p0: THREE.Vector2, p1: THREE.Vector2, p2: THREE.Vector2, t: number, out: THREE.Vector2) {
  const u = 1 - t;
  return out.set(u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x, u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y);
}

function bezierTangent(p0: THREE.Vector2, p1: THREE.Vector2, p2: THREE.Vector2, t: number, out: THREE.Vector2) {
  const u = 1 - t;
  return out.set(2 * u * (p1.x - p0.x) + 2 * t * (p2.x - p1.x), 2 * u * (p1.y - p0.y) + 2 * t * (p2.y - p1.y));
}
