import type * as THREE from 'three';
import { AIDriver } from './AIDriver';
import { Vehicle } from '../entities/Vehicle';
import type { Physics } from '../physics/Physics';
import type { RoadGraph } from '../world/RoadGraph';
import { yawFromDir } from '../core/math';

export type Crime = 'carjack' | 'pedHit' | 'copHit' | 'crash' | 'explosion' | 'missionHeat' | 'shots';

interface Unit {
  vehicle: Vehicle;
  ai: AIDriver;
  lostT: number;
  /** Officers already got out (3+ stars). */
  deployed: boolean;
}

/**
 * Wanted level + police response. Crimes raise stars; units spawn out of
 * sight on the road network and pursue (A* when far, direct ramming when
 * close). Breaking line of sight long enough clears the wanted level;
 * staying stopped next to a cop gets you busted.
 */
export class PoliceSystem {
  stars = 0;
  units: Unit[] = [];
  /** Seconds since any unit saw the player. */
  unseenT = 0;
  /** 0..1 progress toward getting busted. */
  bust = 0;
  seen = false;
  private everSeen = false;
  private spawnCooldown = 0;
  private evaporate = 0;

  constructor(
    private physics: Physics,
    private scene: THREE.Scene,
    private graph: RoadGraph,
    private onBusted: () => void,
    /** At 3+ stars, units that reach the player stop and send officers out on foot. */
    private onDeploy: (x: number, z: number, yaw: number, swat: boolean) => void = () => {},
  ) {}

  get escapeTime() {
    return 6 + this.stars * 2.5;
  }

  report(crime: Crime, witnessed = true) {
    if (!witnessed && this.stars === 0) return;
    const add: Record<Crime, number> = { carjack: 1, pedHit: 1, copHit: 1, crash: 1, explosion: 1, missionHeat: 0, shots: 1 };
    const min: Record<Crime, number> = { carjack: 1, pedHit: 1, copHit: 1, crash: 1, explosion: 2, missionHeat: 3, shots: 1 };
    if (this.stars === 0) {
      this.raise(Math.max(min[crime], add[crime]));
      return;
    }
    // During a chase, fender-benders with traffic don't escalate at all, and
    // serious crimes can add at most one star every 25 seconds. (Previously every
    // bump added half a star, so a 3-star mission hit 5 stars in ~20 s.)
    if (crime === 'crash' || crime === 'carjack' || crime === 'shots') return;
    if (this.escalateCooldown > 0) return;
    const inc = crime === 'copHit' || crime === 'explosion' ? 1 : 0.5;
    const before = this.displayStars;
    this.raise(Math.max(min[crime], this.stars + inc));
    if (this.displayStars > before) this.escalateCooldown = 25;
  }

  private escalateCooldown = 0;

  raise(level: number) {
    const prev = this.stars;
    this.stars = Math.min(5, Math.max(this.stars, level));
    if (this.stars > prev) {
      if (prev === 0) this.everSeen = false;
      this.unseenT = 0;
      this.spawnCooldown = Math.min(this.spawnCooldown, 1.5);
    }
  }

  clear() {
    this.stars = 0;
    this.bust = 0;
    for (const u of this.units) u.vehicle.sirenOn = false;
  }

  isPolice(v: unknown): boolean {
    return this.units.some((u) => u.vehicle === v);
  }

  /** Visible star count (rounded down; half stars come from repeat offenses). */
  get displayStars() {
    return Math.floor(this.stars);
  }

  fixedUpdate(dt: number, target: THREE.Vector3, targetVel: { x: number; z: number }, playerStopped: boolean, playerOnFoot: boolean) {
    this.escalateCooldown = Math.max(0, this.escalateCooldown - dt);
    const want = Math.min(5, this.displayStars);

    // spawn units out of sight
    this.spawnCooldown -= dt;
    if (this.units.filter((u) => !u.vehicle.wrecked).length < want && this.spawnCooldown <= 0) {
      this.spawnUnit(target);
      this.spawnCooldown = 2.5;
    }

    // visibility
    this.seen = false;
    for (const u of this.units) {
      if (u.vehicle.wrecked) continue;
      const p = u.vehicle.position;
      const d = Math.hypot(p.x - target.x, p.z - target.z);
      if (d < 22 || (d < 60 && this.physics.lineOfSight(p.x, p.y + 1, p.z, target.x, target.y + 1, target.z))) {
        this.seen = true;
        u.lostT = 0;
      } else u.lostT += dt;
    }
    if (this.displayStars > 0) {
      if (this.seen) {
        this.unseenT = 0;
        this.everSeen = true;
      } else {
        this.unseenT += dt;
        // before the first sighting the cops are still searching, so escaping takes longer
        if (this.unseenT > this.escapeTime * (this.everSeen ? 1 : 2)) this.clear();
      }
    }

    // bust meter
    let nearCop = false;
    for (const u of this.units) {
      if (u.vehicle.wrecked || this.displayStars === 0) continue;
      const p = u.vehicle.position;
      const d = Math.hypot(p.x - target.x, p.z - target.z);
      if (d < (playerOnFoot ? 6 : 7.5) && Math.abs(u.vehicle.speed) < 6) nearCop = true;
    }
    if (nearCop && playerStopped) this.bust += dt / 2.8;
    else this.bust = Math.max(0, this.bust - dt * 0.6);
    if (this.bust >= 1) {
      this.bust = 0;
      this.onBusted();
    }

    // drive
    for (const u of this.units) {
      const v = u.vehicle;
      if (v.wrecked || v.health <= 0) {
        v.controls = { throttle: 0, steer: 0, handbrake: true };
        v.sirenOn = false;
        continue;
      }
      if (this.displayStars > 0) {
        v.sirenOn = true;
        const p = v.position;
        const d = Math.hypot(p.x - target.x, p.z - target.z);
        // lead the target a little when close
        const lead = Math.min(1.2, d / 30);
        const gx = target.x + targetVel.x * lead, gz = target.z + targetVel.z * lead;
        const direct = d < 50 && u.lostT < 1;
        u.ai.maxSpeed = 34 + this.displayStars * 4;
        u.ai.update(dt, { x: gx, z: gz, direct, aggressive: true });
        // slow down when right next to a stopped suspect (box them in)
        const tSpeed = Math.hypot(targetVel.x, targetVel.z);
        // 3+ stars: pull up close and send officers out with guns
        if (this.displayStars >= 3 && !u.deployed && d < 26 && Math.abs(v.speed) < 6) {
          u.deployed = true;
          this.onDeploy(p.x, p.z, v.yaw, this.displayStars >= 5);
        }
        if (u.deployed && d > 70) u.deployed = false; // suspect fled: chase again
        if (u.deployed) {
          v.controls = { throttle: 0, steer: 0, handbrake: true };
          v.sirenOn = true;
          continue;
        }
        // don't bulldoze a slow suspect down the street: box them in instead
        if ((d < 10 && tSpeed < 16) || (d < 6 && tSpeed < 25)) v.controls = { throttle: 0, steer: 0, handbrake: true };
      } else {
        // patrol back toward the nearest node then idle
        v.sirenOn = false;
        v.controls = { throttle: 0, steer: 0, handbrake: true };
      }
    }

    // despawn units that are far away or no longer needed
    this.evaporate += dt;
    if (this.evaporate > 1) {
      this.evaporate = 0;
      for (const u of [...this.units]) {
        const p = u.vehicle.position;
        const d = Math.hypot(p.x - target.x, p.z - target.z);
        const excess = this.units.length > want;
        if (d > 320 || (this.displayStars === 0 && d > 90) || (excess && d > 160) || (u.vehicle.wrecked && d > 120)) {
          if (u.vehicle.driver === 'player') continue;
          this.remove(u);
        }
      }
    }
  }

  private spawnUnit(target: THREE.Vector3) {
    // a road node 110–200 m away, preferably out of line of sight
    let best: { x: number; z: number } | null = null;
    for (const n of this.graph.nodes.values()) {
      const d = Math.hypot(n.x - target.x, n.z - target.z);
      if (d < 110 || d > 200) continue;
      if (this.units.some((u) => Math.hypot(u.vehicle.position.x - n.x, u.vehicle.position.z - n.z) < 15)) continue;
      const hidden = !this.physics.lineOfSight(n.x, 1.5, n.z, target.x, target.y + 1, target.z);
      if (!best || hidden) best = n;
      if (hidden && Math.random() < 0.4) break;
    }
    if (!best) return;
    const yaw = yawFromDir(target.x - best.x, target.z - best.z);
    const v = new Vehicle(this.physics, this.scene, { color: '#1b1f2a', kind: 'police' }, best.x, 1.2, best.z, yaw);
    v.driver = 'ai';
    v.sirenOn = true;
    v.controls.handbrake = false;
    this.units.push({ vehicle: v, ai: new AIDriver(v, this.graph, this.physics), lostT: 0, deployed: false });
  }

  remove(u: Unit) {
    u.vehicle.dispose();
    this.units = this.units.filter((x) => x !== u);
  }

  /** Player stole a cop car: stop treating it as a unit. */
  release(v: Vehicle) {
    this.units = this.units.filter((u) => u.vehicle !== v);
  }

  removeAll() {
    for (const u of [...this.units]) this.remove(u);
  }
}
