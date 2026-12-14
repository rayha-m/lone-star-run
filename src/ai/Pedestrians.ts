import * as THREE from 'three';
import type { Ragdolls } from '../render/Ragdolls';
import { animatePerson, createPersonModel, type PersonModel } from '../render/Models';
import type { RoadGraph } from '../world/RoadGraph';
import type { RoadNode } from '../world/CityData';
import { rng, wrapAngle, yawFromDir } from '../core/math';

export interface Ped {
  model: PersonModel;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  from: RoadNode;
  to: RoadNode;
  side: number;
  target: THREE.Vector2;
  speed: number;
  yaw: number;
  phase: number;
  state: 'walk' | 'flee' | 'down';
  timer: number;
  spin: number;
}

export interface Hazard {
  x: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  hx: number;
  hz: number;
  byPlayer: boolean;
}

const SHIRTS = ['#e74c3c', '#3498db', '#2ecc71', '#f1c40f', '#9b59b6', '#ecf0f1', '#e67e22', '#1abc9c', '#34495e', '#fd79a8'];
const PANTS = ['#2d3436', '#636e72', '#0c2461', '#6d4c41', '#b2bec3'];
const SKIN = ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#ffdbac', '#a0673c'];
const HAIR = ['#1b1b1b', '#4a2f1b', '#a67b5b', '#d9b26f', '#7f7f7f'];

/**
 * Sidewalk pedestrians that wander the road graph, panic near danger,
 * and get knocked flying by fast cars (reported back to the wanted system).
 */
export class PedestrianSystem {
  /** Set by the game: people tumble as physics ragdolls when knocked down. */
  ragdolls?: Ragdolls;
  peds: Ped[] = [];
  maxPeds = 42;
  radius = 130;
  private r = rng(303);

  constructor(private scene: THREE.Scene, private graph: RoadGraph, private groundY: (x: number, z: number) => number) {}

  private sidewalkPoint(a: RoadNode, b: RoadNode, t: number, side: number) {
    const l = this.graph.neighbours(a.id).find((x) => x.to === b.id);
    const w = l?.edge.width ?? 12;
    const [x, z] = this.graph.lanePoint(a, b, t, side * (w / 2 + 1.5));
    return new THREE.Vector2(x, z);
  }

  private spawn(focus: THREE.Vector3, far: boolean) {
    for (let tries = 0; tries < 10; tries++) {
      const e = this.r.pick(this.graph.edges);
      if (e.kind === 'bridge' && this.r.chance(0.7)) continue;
      const a = this.graph.node(e.a), b = this.graph.node(e.b);
      const side = this.r.chance(0.5) ? 1 : -1;
      const p = this.sidewalkPoint(a, b, this.r.range(0.15, 0.85), side);
      const d = Math.hypot(p.x - focus.x, p.y - focus.z);
      if (d > this.radius || (far && d < 70) || d < 8) continue;
      const model = createPersonModel(this.r.pick(SHIRTS), this.r.pick(PANTS), this.r.pick(SKIN), this.r.pick(HAIR));
      model.root.scale.setScalar(this.r.range(0.9, 1.05));
      this.scene.add(model.root);
      const [from, to] = this.r.chance(0.5) ? [a, b] : [b, a];
      const ped: Ped = {
        model, pos: new THREE.Vector3(p.x, 0, p.y), vel: new THREE.Vector3(), from, to,
        side: from === a ? side : -side, target: new THREE.Vector2(), speed: this.r.range(1.2, 1.7),
        yaw: 0, phase: this.r.range(0, 6), state: 'walk', timer: 0, spin: 0,
      };
      ped.target.copy(this.sidewalkPoint(ped.from, ped.to, 0.92, ped.side));
      this.peds.push(ped);
      return;
    }
  }

  remove(p: Ped) {
    this.scene.remove(p.model.root);
    this.peds = this.peds.filter((x) => x !== p);
  }

  /** Knock a pedestrian over (hit by a bullet or a punch). */
  knock(p: Ped, vx: number, vz: number) {
    if (p.state === 'down') return;
    p.state = 'down';
    p.timer = 15;
    p.vel.set(vx, 2, vz);
    p.pos.y += 0.2;
    this.ragdolls?.spawn(p.model, new THREE.Vector3(vx, 2, vz));
    this.panic(p.pos.x, p.pos.z, 30);
  }

  /** Make everyone near a point run away. */
  panic(x: number, z: number, radius: number) {
    for (const p of this.peds) {
      if (p.state === 'down') continue;
      if (Math.hypot(p.pos.x - x, p.pos.z - z) < radius) {
        p.state = 'flee';
        p.timer = 6;
        const away = yawFromDir(p.pos.x - x, p.pos.z - z);
        p.target.set(p.pos.x + Math.cos(away) * 40, p.pos.z - Math.sin(away) * 40);
      }
    }
  }

  /** Returns peds knocked down this step (and whether the player did it). */
  fixedUpdate(dt: number, focus: THREE.Vector3, hazards: Hazard[]) {
    const knocked: { ped: Ped; byPlayer: boolean }[] = [];
    for (const p of [...this.peds]) {
      const d = Math.hypot(p.pos.x - focus.x, p.pos.z - focus.z);
      if (d > this.radius + 30 || (p.state === 'down' && p.timer <= 0)) this.remove(p);
    }
    let n = 0;
    while (this.peds.length < this.maxPeds && n++ < 3) this.spawn(focus, this.peds.length > this.maxPeds * 0.6);

    for (const p of this.peds) {
      if (p.state === 'down') {
        p.timer -= dt;
        if (p.pos.y > this.groundY(p.pos.x, p.pos.z) || p.vel.y > 0) {
          p.vel.y -= 20 * dt;
          p.pos.addScaledVector(p.vel, dt);
          p.spin += dt * 9;
          const gy = this.groundY(p.pos.x, p.pos.z);
          if (p.pos.y < gy) {
            p.pos.y = gy;
            p.vel.set(0, 0, 0);
          }
        }
        continue;
      }
      // check hazards (cars) hitting this ped
      for (const h of hazards) {
        const dx = p.pos.x - h.x, dz = p.pos.z - h.z;
        const fx = Math.cos(h.yaw), fz = -Math.sin(h.yaw);
        const lx = dx * fx + dz * fz, lz = -dx * fz + dz * fx;
        const speed = Math.hypot(h.vx, h.vz);
        if (Math.abs(lx) < h.hx + 0.45 && Math.abs(lz) < h.hz + 0.45 && speed > 3.5) {
          p.state = 'down';
          p.timer = 12;
          p.vel.set(h.vx * 0.9, 3 + speed * 0.25, h.vz * 0.9);
          p.pos.y += 0.3;
          this.ragdolls?.spawn(p.model, new THREE.Vector3(h.vx * 1.1, 2.5 + speed * 0.3, h.vz * 1.1), 6 + speed * 0.3);
          knocked.push({ ped: p, byPlayer: h.byPlayer });
          break;
        }
        // dodge fast cars heading at us
        const ahead = -(dx * fx + dz * fz) < 0; // ped in front of car
        if (ahead && speed > 6 && lx > 0 && lx < 12 && Math.abs(lz) < 3 && p.state === 'walk') {
          const side = lz >= 0 ? 1 : -1;
          p.state = 'flee';
          p.timer = 2.5;
          p.target.set(p.pos.x - fz * side * 6, p.pos.z + fx * side * 6);
        }
      }
      if (p.state === 'down') continue;

      if (p.state === 'flee') {
        p.timer -= dt;
        if (p.timer <= 0) {
          p.state = 'walk';
          const near = this.graph.nearestNode(p.pos.x, p.pos.z);
          const nb = this.graph.neighbours(near.id);
          p.from = near;
          p.to = this.graph.node(this.r.pick(nb).to);
          p.target.copy(this.sidewalkPoint(p.from, p.to, 0.1, p.side));
        }
      }
      const tx = p.target.x - p.pos.x, tz = p.target.y - p.pos.z;
      const dist = Math.hypot(tx, tz);
      if (dist < 0.6 && p.state === 'walk') {
        // arrived at the end of this sidewalk leg: pick the next road
        const opts = this.graph.neighbours(p.to.id).filter((l) => l.to !== p.from.id);
        const next = opts.length ? this.graph.node(this.r.pick(opts).to) : p.from;
        p.from = p.to;
        p.to = next;
        if (this.r.chance(0.25)) p.side = -p.side; // cross the street sometimes
        p.target.copy(this.sidewalkPoint(p.from, p.to, 0.92, p.side));
        continue;
      }
      const sp = p.state === 'flee' ? 5.2 : p.speed;
      const want = yawFromDir(tx, tz);
      p.yaw += wrapAngle(want - p.yaw) * Math.min(1, dt * 8);
      const step = Math.min(dist, sp * dt);
      p.pos.x += (tx / (dist || 1)) * step;
      p.pos.z += (tz / (dist || 1)) * step;
      p.pos.y = this.groundY(p.pos.x, p.pos.z);
      p.phase += step * 2.4;
    }
    return knocked;
  }

  sync(camera?: THREE.Vector3) {
    for (const p of this.peds) {
      // distance culling: peds are small, skip drawing far ones
      p.model.root.visible = !camera || p.pos.distanceToSquared(camera) < 110 * 110;
      if (!p.model.root.visible) continue;
      if (this.ragdolls?.owns(p.model)) continue;
      p.model.root.position.copy(p.pos);
      if (p.state === 'down') {
        p.model.root.rotation.set(0, p.yaw, Math.min(Math.PI / 2, p.spin * 0.6 + 0.3), 'YXZ');
        if (p.vel.lengthSq() === 0) p.model.root.rotation.set(0, p.yaw, Math.PI / 2, 'YXZ');
        animatePerson(p.model, 0, 0);
      } else {
        p.model.root.rotation.set(0, p.yaw, 0);
        animatePerson(p.model, p.phase, p.state === 'flee' ? 1.4 : 1);
      }
    }
  }
}
