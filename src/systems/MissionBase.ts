import * as THREE from 'three';
import type { Vehicle } from '../entities/Vehicle';
import type { CityData, SpawnPoint } from '../world/CityData';
import type { RoadGraph } from '../world/RoadGraph';
import type { CarStyle } from '../render/Models';
import type { Physics } from '../physics/Physics';
import { createPersonModel, type PersonModel } from '../render/Models';
import { AIDriver } from '../ai/AIDriver';
import type { Combat } from '../combat/Combat';
import type { Arsenal } from '../combat/Weapons';

/** What a mission is allowed to touch. Implemented by Game. */
export interface MissionContext {
  city: CityData;
  graph: RoadGraph;
  physics: Physics;
  scene: THREE.Scene;
  playerPos(): THREE.Vector3;
  playerVehicle(): Vehicle | null;
  spawnVehicle(style: CarStyle, x: number, z: number, yaw: number): Vehicle;
  removeVehicle(v: Vehicle): void;
  ejectPlayer(): void;
  teleportPlayerVehicle(x: number, z: number, yaw: number): void;
  freezePlayer(seconds: number): void;
  stars(): number;
  raiseWanted(level: number): void;
  addCash(n: number): void;
  banner(text: string, sub?: string, color?: string): void;
  combat: Combat;
  arsenal(): Arsenal;
  /** Name of the character being played. */
  characterName(): string;
}

export type Status = 'running' | 'passed' | 'failed';

export interface Waypoint {
  x: number;
  z: number;
  color?: string;
  /** Draw the GPS route on the minimap (off for chase targets that move a lot). */
  route?: boolean;
}

export abstract class Mission {
  objective = '';
  /** Second line under the objective (distance bands, counters, medals...). */
  info = '';
  timer: number | null = null;
  waypoint: Waypoint | null = null;
  /** Extra moving targets to mark on the minimap (e.g. junkers to wreck). */
  targets: { x: number; z: number; color: string }[] = [];
  failReason = '';
  reward = 0;
  abstract readonly id: string;
  abstract readonly title: string;
  abstract readonly blurb: string;
  abstract readonly color: string;
  /** Rough payout shown in the mission list. */
  abstract readonly pay: string;
  /** Story chain: id of the mission that must be completed first. */
  requires?: string;
  /** Chapter / arc name shown in the mission list. */
  arc?: string;
  abstract start: SpawnPoint;
  /** Some missions need map features (ramps, a lot...). */
  available(_ctx: MissionContext) {
    return true;
  }
  abstract begin(ctx: MissionContext): void;
  abstract update(dt: number, ctx: MissionContext): Status;
  cleanup(_ctx: MissionContext): void {}

  protected fail(reason: string): Status {
    this.failReason = reason;
    return 'failed';
  }
}

export const near = (p: { x: number; z: number }, x: number, z: number, r: number) => Math.hypot(p.x - x, p.z - z) < r;
export const dist = (p: { x: number; z: number }, x: number, z: number) => Math.hypot(p.x - x, p.z - z);

/** A person standing on the sidewalk waiting to be picked up. */
export class Waiter {
  model: PersonModel;
  t = Math.random() * 5;
  constructor(private scene: THREE.Scene, public x: number, public z: number, shirt = '#f39c12') {
    this.model = createPersonModel(shirt, '#2d3436', '#c68642', '#1b1b1b');
    this.model.root.position.set(x, 0.05, z);
    scene.add(this.model.root);
  }
  /** Wave at the approaching player. */
  update(dt: number, px: number, pz: number) {
    this.t += dt;
    this.model.root.rotation.y = Math.atan2(-(pz - this.z), px - this.x);
    this.model.armR.rotation.x = -2.6 + Math.sin(this.t * 8) * 0.4;
  }
  remove() {
    this.scene.remove(this.model.root);
  }
}

/** AI car that drives to random destinations around the map. */
export class Wanderer {
  ai: AIDriver;
  goal: { x: number; z: number } | null = null;
  constructor(readonly v: Vehicle, private graph: RoadGraph, physics: Physics, speed: number, private range: [number, number] = [120, 380]) {
    this.ai = new AIDriver(v, graph, physics);
    this.ai.maxSpeed = speed;
    v.driver = 'ai';
    v.controls.handbrake = false;
  }
  update(dt: number, away?: { x: number; z: number }) {
    const p = this.v.position;
    if (!this.goal || dist(p, this.goal.x, this.goal.z) < 15) {
      let n = this.graph.randomNodeBetween(p.x, p.z, this.range[0], this.range[1]);
      // fleeing: prefer destinations away from the pursuer
      if (away) {
        for (let i = 0; i < 6; i++) {
          const c = this.graph.randomNodeBetween(p.x, p.z, this.range[0], this.range[1]);
          if (dist(c, away.x, away.z) > dist(n, away.x, away.z)) n = c;
        }
      }
      this.goal = { x: n.x, z: n.z };
    }
    this.ai.update(dt, { x: this.goal.x, z: this.goal.z, aggressive: !!away });
  }
}

/** Checkpoint loop through road nodes nearest to fractional positions of the network. */
export function loopFromFractions(graph: RoadGraph, fr: [number, number][]) {
  const b = graph.roadBounds;
  return fr.map(([fx, fz]) => {
    const n = graph.nearestNode(b.minX + (b.maxX - b.minX) * fx, b.minZ + (b.maxZ - b.minZ) * fz);
    return [n.x, n.z] as [number, number];
  });
}
