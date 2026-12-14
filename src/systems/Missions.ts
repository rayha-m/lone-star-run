import * as THREE from 'three';
import { createBeacon } from '../render/Models';
import type { Vehicle } from '../entities/Vehicle';
import type { CityData, SpawnPoint } from '../world/CityData';
import { AIDriver } from '../ai/AIDriver';
import type { RoadGraph } from '../world/RoadGraph';
import type { CarStyle } from '../render/Models';
import type { Physics } from '../physics/Physics';

/** What a mission is allowed to touch. Implemented by Game. */
export interface MissionContext {
  city: CityData;
  graph: RoadGraph;
  playerPos(): THREE.Vector3;
  playerVehicle(): Vehicle | null;
  physics: Physics;
  spawnVehicle(style: CarStyle, x: number, z: number, yaw: number): Vehicle;
  removeVehicle(v: Vehicle): void;
  teleportPlayerVehicle(x: number, z: number, yaw: number): void;
  freezePlayer(seconds: number): void;
  stars(): number;
  raiseWanted(level: number): void;
  addCash(n: number): void;
  banner(text: string, sub?: string, color?: string): void;
}

type Status = 'running' | 'passed' | 'failed';

export abstract class Mission {
  objective = '';
  timer: number | null = null;
  waypoint: { x: number; z: number; color?: string } | null = null;
  failReason = '';
  reward = 0;
  extraInfo = '';
  abstract readonly id: string;
  abstract readonly title: string;
  abstract readonly start: SpawnPoint;
  abstract begin(ctx: MissionContext): void;
  abstract update(dt: number, ctx: MissionContext): Status;
  cleanup(_ctx: MissionContext): void {}

  protected fail(reason: string): Status {
    this.failReason = reason;
    return 'failed';
  }
}

const near = (p: THREE.Vector3, x: number, z: number, r: number) => Math.hypot(p.x - x, p.z - z) < r;

// ---------------------------------------------------------------------------
class TacoRun extends Mission {
  id = 'taco-run';
  title = 'Taco Run';
  start: SpawnPoint;
  private stage = 0;
  private car: Vehicle | null = null;
  private loadedHealth = 100;
  private awayT = 0;

  constructor(private city: CityData) {
    super();
    this.start = city.pois.deliveryStart;
  }

  begin() {
    this.stage = 0;
    this.car = null;
    this.reward = 600;
  }

  update(dt: number, ctx: MissionContext): Status {
    const p = ctx.playerPos();
    const v = ctx.playerVehicle();
    const truck = this.city.pois.tacoTruck, drop = this.city.pois.dropOffNorth;
    if (this.stage === 0) {
      this.objective = v ? 'Pick up the tacos at the truck on S 1st St.' : 'Get a car, then pick up the tacos on S 1st St.';
      this.waypoint = { x: truck.x, z: truck.z, color: '#ffd34d' };
      if (v && near(p, truck.x, truck.z, 8) && Math.abs(v.speed) < 8) {
        this.stage = 1;
        this.car = v;
        this.loadedHealth = v.health;
        this.timer = 95;
        ctx.banner('Tacos loaded', 'Don’t wreck the car', '#ffd34d');
      }
    } else {
      this.timer! -= dt;
      this.waypoint = { x: drop.x, z: drop.z, color: '#ffd34d' };
      if (v !== this.car) {
        this.awayT += dt;
        this.objective = 'Get back in the taco car!';
        this.waypoint = this.car ? { x: this.car.position.x, z: this.car.position.z, color: '#4aa3ff' } : this.waypoint;
        if (this.awayT > 15) return this.fail('You abandoned the tacos.');
      } else {
        this.awayT = 0;
        const dmg = Math.max(0, this.loadedHealth - (this.car?.health ?? 0));
        this.objective = `Deliver to Red River St before they get cold. Tacos: ${Math.max(0, Math.round(100 - dmg * 2))}%`;
        if (dmg > 50) return this.fail('You smashed the tacos.');
        if (near(p, drop.x, drop.z, 8) && Math.abs(v!.speed) < 6) {
          this.reward = 400 + Math.round(this.timer! * 4);
          return 'passed';
        }
      }
      if (this.timer! <= 0) return this.fail('The tacos got cold.');
    }
    return 'running';
  }
}

// ---------------------------------------------------------------------------
class StreetRace extends Mission {
  id = 'street-race';
  title = 'Riverside Street Race';
  start: SpawnPoint;
  private cps: [number, number][] = [[0, 150], [0, -90], [180, -90], [180, 90], [180, 170], [180, 230], [0, 230], [3.5, 300]];
  private rivals: { v: Vehicle; ai: AIDriver; cp: number; done: number }[] = [];
  private playerCp = 0;
  private countdown = 0;
  private finished: string[] = [];
  private stage = 0;

  constructor(city: CityData, private graph: RoadGraph) {
    super();
    this.start = city.pois.raceStart;
  }

  begin(ctx: MissionContext) {
    this.stage = 0;
    this.playerCp = 0;
    this.finished = [];
    this.rivals = [];
    if (ctx.playerVehicle()) this.setup(ctx);
  }

  private setup(ctx: MissionContext) {
    this.stage = 1;
    const s = this.start;
    ctx.teleportPlayerVehicle(s.x, s.z, s.rot);
    const colors = ['#ff6b00', '#8e44ad'];
    [[-3.5, 0], [-3.5, 9]].forEach(([dx, dz], i) => {
      const v = ctx.spawnVehicle({ color: colors[i], kind: 'sports' }, s.x + dx, s.z + dz, s.rot);
      v.driver = 'ai';
      const ai = new AIDriver(v, this.graph, ctx.physics);
      ai.maxSpeed = 36 + i * 2;
      this.rivals.push({ v, ai, cp: 0, done: 0 });
    });
    this.countdown = 3.5;
    ctx.freezePlayer(3.5);
    this.timer = 200;
  }

  update(dt: number, ctx: MissionContext): Status {
    const v = ctx.playerVehicle();
    if (this.stage === 0) {
      this.objective = 'Get in a car to start the race.';
      this.waypoint = { x: this.start.x, z: this.start.z, color: '#ff5c8a' };
      if (v) this.setup(ctx);
      return 'running';
    }
    if (this.countdown > 0) {
      const before = Math.ceil(this.countdown);
      this.countdown -= dt;
      const after = Math.ceil(this.countdown);
      if (after !== before) ctx.banner(after > 0 ? String(after) : 'GO!', '', '#ff5c8a');
      for (const r of this.rivals) r.v.controls = { throttle: 0, steer: 0, handbrake: true };
      this.objective = 'Get ready…';
      return 'running';
    }
    this.timer! -= dt;
    // rivals
    for (const r of this.rivals) {
      if (r.cp >= this.cps.length) {
        r.v.controls = { throttle: 0, steer: 0, handbrake: true };
        continue;
      }
      const [cx, cz] = this.cps[r.cp];
      const rp = r.v.position;
      r.ai.update(dt, { x: cx, z: cz, arriveSpeed: this.cornerSpeed(r.cp), aggressive: true });
      if (Math.hypot(rp.x - cx, rp.z - cz) < 12) {
        r.cp++;
        if (r.cp >= this.cps.length) this.finished.push('rival');
      }
    }
    // player
    const p = ctx.playerPos();
    if (this.playerCp < this.cps.length) {
      const [cx, cz] = this.cps[this.playerCp];
      this.waypoint = { x: cx, z: cz, color: '#ff5c8a' };
      if (near(p, cx, cz, 12)) {
        this.playerCp++;
        if (this.playerCp >= this.cps.length) {
          this.finished.push('player');
          const place = this.finished.indexOf('player') + 1;
          if (place === 1) {
            this.reward = 1200;
            return 'passed';
          }
          if (place === 2) {
            this.reward = 300;
            return 'passed';
          }
          return this.fail('You finished last.');
        }
      }
    }
    const pos = this.position(p);
    this.objective = `Race! Checkpoint ${Math.min(this.playerCp + 1, this.cps.length)}/${this.cps.length} · Position ${pos}/3`;
    if (!v) this.objective = 'Get back in a car!';
    if (this.finished.length >= 2 && !this.finished.includes('player')) return this.fail('You finished last.');
    if (this.timer! <= 0) return this.fail('Out of time.');
    return 'running';
  }

  /** Safe speed through checkpoint i, from the angle between its incoming and outgoing legs. */
  private cornerSpeed(i: number) {
    const next = this.cps[i + 1];
    if (!next) return 40;
    const prev = i > 0 ? this.cps[i - 1] : [this.start.x, this.start.z];
    const [cx, cz] = this.cps[i];
    const a1 = Math.atan2(cz - prev[1], cx - prev[0]), a2 = Math.atan2(next[1] - cz, next[0] - cx);
    let d = Math.abs(a2 - a1);
    if (d > Math.PI) d = Math.PI * 2 - d;
    return d < 0.3 ? 35 : d < 1.0 ? 18 : 10;
  }

  private position(p: THREE.Vector3) {
    const score = (cp: number, x: number, z: number) => {
      if (cp >= this.cps.length) return 1e6;
      const [cx, cz] = this.cps[cp];
      return cp * 1000 - Math.hypot(cx - x, cz - z);
    };
    const mine = score(this.playerCp, p.x, p.z);
    let place = 1;
    for (const r of this.rivals) if (score(r.cp, r.v.position.x, r.v.position.z) > mine) place++;
    return place;
  }

  cleanup(ctx: MissionContext) {
    for (const r of this.rivals) if (r.v.driver !== 'player') ctx.removeVehicle(r.v);
    this.rivals = [];
  }
}

// ---------------------------------------------------------------------------
class HotWheels extends Mission {
  id = 'hot-wheels';
  title = 'Hot Wheels';
  start: SpawnPoint;
  private car: Vehicle | null = null;
  private stage = 0;

  constructor(private city: CityData) {
    super();
    this.start = { ...city.pois.sportsCar, x: city.pois.sportsCar.x + 6 };
  }

  begin(ctx: MissionContext) {
    const s = this.city.pois.sportsCar;
    this.car = ctx.spawnVehicle({ color: '#ff7a00', kind: 'sports' }, s.x - 1.5, s.z, s.rot);
    this.car.tags.add('mission');
    this.stage = 0;
    this.reward = 1500;
    ctx.banner('Hot Wheels', 'A collector wants that orange coupe', '#ff9f43');
  }

  update(_dt: number, ctx: MissionContext): Status {
    const car = this.car!;
    const v = ctx.playerVehicle();
    const garage = this.city.pois.garage;
    if (car.health <= 0 || car.wrecked) return this.fail('The coupe was destroyed.');
    if (v !== car) {
      this.objective = this.stage === 0 ? 'Steal the orange sports car.' : 'Get back in the coupe!';
      this.waypoint = { x: car.position.x, z: car.position.z, color: '#4aa3ff' };
      return 'running';
    }
    if (this.stage === 0) {
      this.stage = 1;
      ctx.raiseWanted(3);
    }
    if (ctx.stars() > 0) {
      this.objective = 'Lose the cops!';
      this.waypoint = null;
      return 'running';
    }
    this.objective = 'Deliver the coupe to the chop shop on S Pleasant Valley Rd.';
    this.waypoint = { x: garage.x, z: garage.z, color: '#ff9f43' };
    if (near(ctx.playerPos(), garage.x, garage.z, 7) && Math.abs(car.speed) < 5) {
      this.reward = 1000 + Math.round(car.health * 8);
      return 'passed';
    }
    return 'running';
  }

  cleanup(ctx: MissionContext) {
    if (this.car && this.car.driver !== 'player') ctx.removeVehicle(this.car);
    this.car = null;
  }
}

// ---------------------------------------------------------------------------
/**
 * Mission markers in the world, start/stop logic, pass/fail handling and
 * persistence of completed missions.
 */
export class MissionManager {
  readonly missions: Mission[];
  active: Mission | null = null;
  completed = new Set<string>();
  private markers = new Map<string, THREE.Group>();
  private waypointBeacon: THREE.Group;
  private cooldown = 0;
  private t = 0;

  constructor(scene: THREE.Scene, private ctx: MissionContext) {
    this.missions = [new TacoRun(ctx.city), new StreetRace(ctx.city, ctx.graph), new HotWheels(ctx.city)];
    const colors: Record<string, string> = { 'taco-run': '#ffd34d', 'street-race': '#ff5c8a', 'hot-wheels': '#ff9f43' };
    for (const m of this.missions) {
      const b = createBeacon(colors[m.id], 2.5);
      b.position.set(m.start.x, 0.1, m.start.z);
      scene.add(b);
      this.markers.set(m.id, b);
    }
    this.waypointBeacon = createBeacon('#ffd34d', 4);
    this.waypointBeacon.visible = false;
    scene.add(this.waypointBeacon);
    try {
      const saved = JSON.parse(localStorage.getItem('lsr.completed') ?? '[]');
      if (Array.isArray(saved)) saved.forEach((s) => this.completed.add(String(s)));
    } catch {
      /* storage unavailable */
    }
  }

  markerColor(id: string) {
    return ({ 'taco-run': '#ffd34d', 'street-race': '#ff5c8a', 'hot-wheels': '#ff9f43' } as Record<string, string>)[id];
  }

  /** Start markers visible to the player (for the minimap). */
  get startMarkers() {
    return this.active ? [] : this.missions.map((m) => ({ x: m.start.x, z: m.start.z, color: this.markerColor(m.id), done: this.completed.has(m.id) }));
  }

  update(dt: number) {
    this.t += dt;
    for (const [, b] of this.markers) {
      b.visible = !this.active;
      b.rotation.y += dt * 0.8;
      b.children[0].scale.y = 1 + Math.sin(this.t * 3) * 0.1;
    }
    this.cooldown = Math.max(0, this.cooldown - dt);
    const p = this.ctx.playerPos();
    if (!this.active && this.cooldown <= 0) {
      for (const m of this.missions) {
        if (near(p, m.start.x, m.start.z, 4)) {
          this.begin(m);
          break;
        }
      }
    }
    if (this.active) {
      const status = this.active.update(dt, this.ctx);
      const wp = this.active.waypoint;
      this.waypointBeacon.visible = !!wp;
      if (wp) {
        this.waypointBeacon.position.set(wp.x, 0.1, wp.z);
        ((this.waypointBeacon.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial).color.set(wp.color ?? '#ffd34d');
        ((this.waypointBeacon.children[1] as THREE.Mesh).material as THREE.MeshBasicMaterial).color.set(wp.color ?? '#ffd34d');
      }
      if (status === 'passed') {
        this.ctx.addCash(this.active.reward);
        this.ctx.banner('Mission passed', `+$${this.active.reward.toLocaleString()}`, '#ffd34d');
        this.completed.add(this.active.id);
        try {
          localStorage.setItem('lsr.completed', JSON.stringify([...this.completed]));
        } catch {
          /* ignore */
        }
        this.end();
      } else if (status === 'failed') {
        this.ctx.banner('Mission failed', this.active.failReason, '#ff5050');
        this.end();
      }
    } else this.waypointBeacon.visible = false;
  }

  private begin(m: Mission) {
    this.active = m;
    m.timer = null;
    m.waypoint = null;
    m.failReason = '';
    m.begin(this.ctx);
    if (m.id !== 'hot-wheels') this.ctx.banner(m.title, '', this.markerColor(m.id));
  }

  /** Abort (busted / wasted). */
  abort(reason: string) {
    if (!this.active) return;
    this.ctx.banner('Mission failed', reason, '#ff5050');
    this.end();
  }

  private end() {
    this.active?.cleanup(this.ctx);
    this.active = null;
    this.cooldown = 6;
    this.waypointBeacon.visible = false;
  }
}

