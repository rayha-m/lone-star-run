import * as THREE from 'three';
import type { Vehicle } from '../entities/Vehicle';
import type { SpawnPoint } from '../world/CityData';
import { AIDriver } from '../ai/AIDriver';
import { dist, loopFromFractions, Mission, near, Waiter, Wanderer, type MissionContext, type Status } from './MissionBase';
import { createCombatMissions } from './combatMissions';

/* -------------------------------------------------------------------------- */
/*  1. Taco Run — timed delivery with a fragile cargo meter                    */
/* -------------------------------------------------------------------------- */
class TacoRun extends Mission {
  id = 'taco-run';
  title = 'Taco Run';
  blurb = 'Pick up an order from the taco truck and deliver it before it gets cold. Every crash smashes tacos.';
  color = '#ffd34d';
  pay = '$500–900';
  start: SpawnPoint;
  private stage = 0;
  private car: Vehicle | null = null;
  private loadedHealth = 100;
  private awayT = 0;

  constructor(ctx: MissionContext) {
    super();
    this.start = ctx.city.pois.deliveryStart;
  }

  begin() {
    this.stage = 0;
    this.car = null;
    this.awayT = 0;
  }

  update(dt: number, ctx: MissionContext): Status {
    const p = ctx.playerPos();
    const v = ctx.playerVehicle();
    const truck = ctx.city.pois.tacoTruck, drop = ctx.city.pois.dropOffNorth;
    if (this.stage === 0) {
      this.objective = v ? 'Drive to the taco truck.' : 'Get in any car (F), then drive to the taco truck.';
      this.info = '';
      this.waypoint = { x: truck.x, z: truck.z, color: this.color, route: true };
      if (v && near(p, truck.x, truck.z, 9) && Math.abs(v.speed) < 8) {
        this.stage = 1;
        this.car = v;
        this.loadedHealth = v.health;
        this.timer = 40 + dist(truck, drop.x, drop.z) / 9;
        ctx.banner('Tacos loaded', 'Don’t crash!', this.color);
      }
      return 'running';
    }
    this.timer! -= dt;
    this.waypoint = { x: drop.x, z: drop.z, color: this.color, route: true };
    if (v !== this.car) {
      this.awayT += dt;
      this.objective = 'Get back in the taco car!';
      if (this.car) this.waypoint = { x: this.car.position.x, z: this.car.position.z, color: '#4aa3ff' };
      if (this.awayT > 15) return this.fail('You abandoned the tacos.');
    } else {
      this.awayT = 0;
      const dmg = Math.max(0, this.loadedHealth - (this.car?.health ?? 0));
      const tacos = Math.max(0, Math.round(100 - dmg * 2));
      this.objective = 'Deliver the tacos to the drop-off.';
      this.info = `Tacos intact: ${tacos}%`;
      if (tacos <= 0) return this.fail('You smashed the tacos.');
      if (near(p, drop.x, drop.z, 9) && Math.abs(v!.speed) < 6) {
        this.reward = 300 + Math.round(this.timer! * 4) + tacos * 3;
        return 'passed';
      }
    }
    if (this.timer! <= 0) return this.fail('The tacos got cold.');
    return 'running';
  }
}

/* -------------------------------------------------------------------------- */
/*  2. Street Race — checkpoint race against two AI rivals                      */
/* -------------------------------------------------------------------------- */
class StreetRace extends Mission {
  id = 'street-race';
  title = 'Riverside Street Race';
  blurb = 'Race two rivals through downtown. First place pays big.';
  color = '#ff5c8a';
  pay = '$300–1,200';
  start: SpawnPoint;
  private cps: [number, number][];
  private rivals: { v: Vehicle; ai: AIDriver; cp: number }[] = [];
  private playerCp = 0;
  private countdown = 0;
  private finished: string[] = [];
  private stage = 0;

  constructor(ctx: MissionContext) {
    super();
    this.start = ctx.city.pois.raceStart;
    const isTest = ctx.city.name.includes('test grid');
    this.cps = isTest
      ? [[0, 150], [0, -90], [180, -90], [180, 90], [180, 170], [180, 230], [0, 230], [3.5, 300]]
      : [...loopFromFractions(ctx.graph, [[0.5, 0.75], [0.5, 0.35], [0.8, 0.35], [0.8, 0.7], [0.5, 0.85]]), [this.start.x, this.start.z]];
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
    const fx = Math.cos(s.rot), fz = -Math.sin(s.rot);
    [[-3.5, -6], [3.5, -6]].forEach(([side, back], i) => {
      const x = s.x + fz * -side + fx * back, z = s.z + fx * side + fz * back;
      const v = ctx.spawnVehicle({ color: colors[i], kind: 'sports' }, x, z, s.rot);
      v.driver = 'ai';
      v.tags.add('mission');
      const ai = new AIDriver(v, ctx.graph, ctx.physics);
      ai.maxSpeed = 34 + i * 2;
      this.rivals.push({ v, ai, cp: 0 });
    });
    this.countdown = 3.5;
    ctx.freezePlayer(3.5);
    this.timer = 220;
  }

  private cornerSpeed(i: number) {
    const next = this.cps[i + 1];
    if (!next) return 40;
    const prev = i > 0 ? this.cps[i - 1] : [this.start.x, this.start.z];
    const [cx, cz] = this.cps[i];
    let d = Math.abs(Math.atan2(next[1] - cz, next[0] - cx) - Math.atan2(cz - prev[1], cx - prev[0]));
    if (d > Math.PI) d = Math.PI * 2 - d;
    return d < 0.3 ? 35 : d < 1.0 ? 18 : 10;
  }

  update(dt: number, ctx: MissionContext): Status {
    const v = ctx.playerVehicle();
    if (this.stage === 0) {
      this.objective = 'Get in a car to start the race.';
      this.waypoint = { x: this.start.x, z: this.start.z, color: this.color };
      if (v) this.setup(ctx);
      return 'running';
    }
    if (this.countdown > 0) {
      const before = Math.ceil(this.countdown);
      this.countdown -= dt;
      const after = Math.ceil(this.countdown);
      if (after !== before) ctx.banner(after > 0 ? String(after) : 'GO!', '', this.color);
      for (const r of this.rivals) r.v.controls = { throttle: 0, steer: 0, handbrake: true };
      this.objective = 'Get ready…';
      return 'running';
    }
    this.timer! -= dt;
    for (const r of this.rivals) {
      if (r.cp >= this.cps.length) {
        r.v.controls = { throttle: 0, steer: 0, handbrake: true };
        continue;
      }
      const [cx, cz] = this.cps[r.cp];
      r.ai.update(dt, { x: cx, z: cz, arriveSpeed: this.cornerSpeed(r.cp), aggressive: true });
      if (near(r.v.position, cx, cz, 13)) {
        r.cp++;
        if (r.cp >= this.cps.length) this.finished.push('rival');
      }
    }
    this.targets = this.rivals.map((r) => ({ x: r.v.position.x, z: r.v.position.z, color: '#b06cff' }));
    const p = ctx.playerPos();
    if (this.playerCp < this.cps.length) {
      const [cx, cz] = this.cps[this.playerCp];
      this.waypoint = { x: cx, z: cz, color: this.color, route: true };
      if (near(p, cx, cz, 13)) {
        this.playerCp++;
        if (this.playerCp >= this.cps.length) {
          this.finished.push('player');
          const place = this.finished.indexOf('player') + 1;
          if (place === 1) return (this.reward = 1200), 'passed';
          if (place === 2) return (this.reward = 300), 'passed';
          return this.fail('You finished last.');
        }
      }
    }
    this.objective = v ? 'Race! Drive through every checkpoint.' : 'Get back in a car!';
    this.info = `Checkpoint ${Math.min(this.playerCp + 1, this.cps.length)}/${this.cps.length} · Position ${this.position(p)}/3`;
    if (this.finished.length >= 2 && !this.finished.includes('player')) return this.fail('You finished last.');
    if (this.timer! <= 0) return this.fail('Out of time.');
    return 'running';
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
    for (const r of this.rivals) ctx.removeVehicle(r.v);
    this.rivals = [];
    this.targets = [];
  }
}

/* -------------------------------------------------------------------------- */
/*  3. Hot Wheels — steal a car, lose 3 stars, deliver it                      */
/* -------------------------------------------------------------------------- */
class HotWheels extends Mission {
  id = 'hot-wheels';
  title = 'Hot Wheels';
  blurb = 'A collector wants an orange coupe. Steal it, shake off the police, then drop it at the chop shop.';
  color = '#ff9f43';
  pay = '$1,000–1,800';
  start: SpawnPoint;
  private car: Vehicle | null = null;
  private stage = 0;

  constructor(ctx: MissionContext) {
    super();
    const s = ctx.city.pois.sportsCar;
    this.start = { ...s, x: s.x + Math.sin(s.rot) * 6, z: s.z + Math.cos(s.rot) * 6 };
  }

  begin(ctx: MissionContext) {
    const s = ctx.city.pois.sportsCar;
    this.car = ctx.spawnVehicle({ color: '#ff7a00', kind: 'sports' }, s.x, s.z, s.rot);
    this.car.tags.add('mission');
    this.stage = 0;
  }

  update(_dt: number, ctx: MissionContext): Status {
    const car = this.car!;
    const v = ctx.playerVehicle();
    const garage = ctx.city.pois.garage;
    if (car.health <= 0 || car.wrecked) return this.fail('The coupe was destroyed.');
    if (v !== car) {
      this.objective = this.stage === 0 ? 'Steal the orange sports car (walk up and press F).' : 'Get back in the coupe!';
      this.info = '';
      this.waypoint = { x: car.position.x, z: car.position.z, color: '#4aa3ff' };
      return 'running';
    }
    if (this.stage === 0) {
      this.stage = 1;
      ctx.raiseWanted(3);
    }
    if (ctx.stars() > 0) {
      this.objective = 'Lose the cops! Break their line of sight.';
      this.info = 'Tip: a Pit Stop garage (wrench icon) clears your wanted level.';
      this.waypoint = null;
      return 'running';
    }
    this.objective = 'Deliver the coupe to the chop shop.';
    this.info = `Coupe condition: ${Math.round(car.health)}%`;
    this.waypoint = { x: garage.x, z: garage.z, color: this.color, route: true };
    if (near(ctx.playerPos(), garage.x, garage.z, 8) && Math.abs(car.speed) < 5) {
      this.reward = 1000 + Math.round(car.health * 8);
      return 'passed';
    }
    return 'running';
  }

  cleanup(ctx: MissionContext) {
    if (this.car) ctx.removeVehicle(this.car);
    this.car = null;
  }
}

/* -------------------------------------------------------------------------- */
/*  4. Rideshare — three fares in a row, tips depend on speed and care         */
/* -------------------------------------------------------------------------- */
class Rideshare extends Mission {
  id = 'rideshare';
  title = 'Rideshare Shift';
  blurb = 'Pick up three passengers and get them where they’re going. Fast, smooth rides earn tips.';
  color = '#2ecc71';
  pay = '$400–900';
  start: SpawnPoint;
  private fares = 0;
  private waiter: Waiter | null = null;
  private dest: { x: number; z: number } | null = null;
  private startHealth = 100;
  private awayT = 0;
  private earned = 0;

  constructor(ctx: MissionContext) {
    super();
    this.start = ctx.graph.sidewalkAt(0.6, 0.42);
  }

  begin(ctx: MissionContext) {
    this.fares = 0;
    this.earned = 0;
    this.newPassenger(ctx);
  }

  private newPassenger(ctx: MissionContext) {
    const p = ctx.playerPos();
    const n = ctx.graph.randomNodeBetween(p.x, p.z, 60, 160);
    const s = ctx.graph.sidewalkNear(n.x + 20, n.z + 20, Math.random() < 0.5 ? 1 : -1);
    this.waiter = new Waiter(ctx.scene, s.x, s.z, ['#e84393', '#00cec9', '#fdcb6e'][this.fares % 3]);
    this.dest = null;
    this.timer = null;
  }

  update(dt: number, ctx: MissionContext): Status {
    const p = ctx.playerPos();
    const v = ctx.playerVehicle();
    this.info = `Fares: ${this.fares}/3 · Earned $${this.earned}`;
    if (this.waiter) {
      this.waiter.update(dt, p.x, p.z);
      this.objective = v ? 'Pick up your passenger (stop next to them).' : 'Get in a car (F), then pick up your passenger.';
      this.waypoint = { x: this.waiter.x, z: this.waiter.z, color: this.color, route: true };
      if (v && near(p, this.waiter.x, this.waiter.z, 7) && Math.abs(v.speed) < 3) {
        this.waiter.remove();
        this.waiter = null;
        const n = ctx.graph.randomNodeBetween(p.x, p.z, 220, 480);
        this.dest = ctx.graph.sidewalkNear(n.x + 15, n.z - 15);
        this.timer = 25 + dist(p, this.dest.x, this.dest.z) / 8;
        this.startHealth = v.health;
        ctx.banner('Passenger aboard', `${Math.round(dist(p, this.dest.x, this.dest.z))} m trip`, this.color);
      }
      return 'running';
    }
    this.timer! -= dt;
    const d = this.dest!;
    this.waypoint = { x: d.x, z: d.z, color: this.color, route: true };
    if (!v) {
      this.awayT += dt;
      this.objective = 'Get back in the car! Your passenger is waiting.';
      if (this.awayT > 10) return this.fail('Your passenger got out and gave you one star.');
    } else {
      this.awayT = 0;
      this.objective = 'Drive your passenger to their destination.';
      if (near(p, d.x, d.z, 9) && Math.abs(v.speed) < 4) {
        const dmg = Math.max(0, this.startHealth - v.health);
        const fare = 120 + Math.max(0, Math.round(this.timer! * 3 - dmg * 4));
        this.earned += fare;
        ctx.addCash(fare);
        this.fares++;
        if (this.fares >= 3) {
          this.reward = 200;
          return 'passed';
        }
        ctx.banner(`Fare: $${fare}`, dmg > 10 ? 'Bumpy ride, small tip' : 'Five stars!', this.color);
        this.newPassenger(ctx);
        return 'running';
      }
    }
    if (this.timer! <= 0) return this.fail('Too slow. Your passenger cancelled.');
    return 'running';
  }

  cleanup() {
    this.waiter?.remove();
    this.waiter = null;
  }
}

/* -------------------------------------------------------------------------- */
/*  5. Capitol Tour — sightseeing checkpoints, drive gently                    */
/* -------------------------------------------------------------------------- */
class CapitolTour extends Mission {
  id = 'capitol-tour';
  title = 'Capitol Sightseeing Tour';
  blurb = 'Drive tourists past Austin’s landmarks. Keep it under 45 mph and don’t crash, or they complain.';
  color = '#74b9ff';
  pay = '$500';
  start: SpawnPoint;
  private stops: { x: number; z: number; name: string }[] = [];
  private i = 0;
  private complaints = 0;
  private startHealth = 100;
  private began = false;

  constructor(ctx: MissionContext) {
    super();
    this.start = ctx.graph.sidewalkAt(0.47, 0.08);
  }

  begin(ctx: MissionContext) {
    const g = ctx.graph;
    const cap = ctx.city.props.find((p) => p.type === 'capitol');
    const bridge = ctx.city.edges.find((e) => e.kind === 'bridge');
    const park = ctx.city.areas.filter((a) => a.kind === 'park').sort((a, b) => area(b.polygon) - area(a.polygon))[0];
    const at = (x: number, z: number, name: string) => ({ ...g.sidewalkNear(x, z), name });
    this.stops = [
      cap ? at(cap.x, cap.z + 70, 'the Capitol') : { ...g.sidewalkAt(0.5, 0.1), name: 'the Capitol' },
      bridge
        ? { x: (g.node(bridge.a).x + g.node(bridge.b).x) / 2, z: (g.node(bridge.a).z + g.node(bridge.b).z) / 2, name: 'the Congress Ave bridge' }
        : { ...g.sidewalkAt(0.5, 0.65), name: 'the river' },
      park ? at(centroid(park.polygon)[0], centroid(park.polygon)[1], 'the park') : { ...g.sidewalkAt(0.2, 0.85), name: 'the park' },
      { ...g.sidewalkAt(0.5, 0.95), name: 'South Congress' },
    ];
    this.i = 0;
    this.complaints = 0;
    this.began = false;
    this.timer = 260;
  }

  update(dt: number, ctx: MissionContext): Status {
    const v = ctx.playerVehicle();
    const p = ctx.playerPos();
    if (!v) {
      this.objective = this.began ? 'Get back in the car! The tourists are waiting.' : 'Get in a car (F) to start the tour.';
      this.waypoint = null;
      if (!this.began) return 'running';
    } else {
      if (!this.began) {
        this.began = true;
        this.startHealth = v.health;
      }
      const s = this.stops[this.i];
      this.objective = `Drive the tourists to ${s.name}.`;
      this.waypoint = { x: s.x, z: s.z, color: this.color, route: true };
      if (Math.abs(v.speed) > 20) this.complaints += dt;
      if (v.health < this.startHealth - 30) return this.fail('You crashed and scared the tourists.');
      if (near(p, s.x, s.z, 14)) {
        ctx.banner(`Stop ${this.i + 1}/${this.stops.length}`, `Tourists photograph ${s.name}`, this.color);
        this.i++;
        if (this.i >= this.stops.length) {
          this.reward = 500 - Math.round(this.complaints * 30);
          return 'passed';
        }
      }
    }
    this.timer! -= dt;
    this.info = `Stop ${Math.min(this.i + 1, this.stops.length)}/${this.stops.length} · Complaints ${'!'.repeat(Math.ceil(this.complaints))}`;
    if (this.complaints > 6) return this.fail('Too fast! The tourists demanded a refund.');
    if (this.timer! <= 0) return this.fail('The tour ran out of time.');
    return 'running';
  }
}

/* -------------------------------------------------------------------------- */
/*  6. Tail the Car — stay close but not too close                             */
/* -------------------------------------------------------------------------- */
class Tail extends Mission {
  id = 'tail';
  title = 'Shadow the Exec';
  blurb = 'Follow a tech exec’s car without being noticed. Not too close, not too far.';
  color = '#a29bfe';
  pay = '$800';
  start: SpawnPoint;
  private target: Wanderer | null = null;
  private closeT = 0;
  private farT = 0;
  private began = false;

  constructor(ctx: MissionContext) {
    super();
    this.start = ctx.graph.sidewalkAt(0.28, 0.24);
  }

  begin(ctx: MissionContext) {
    const n = ctx.graph.nearestNode(this.start.x, this.start.z);
    const nb = ctx.graph.neighbours(n.id)[0];
    const to = ctx.graph.node(nb.to);
    const v = ctx.spawnVehicle({ color: '#dfe6e9', kind: 'sedan' }, n.x + (to.x - n.x) * 0.3, n.z + (to.z - n.z) * 0.3, Math.atan2(-(to.z - n.z), to.x - n.x));
    v.tags.add('mission');
    this.target = new Wanderer(v, ctx.graph, ctx.physics, 13);
    this.closeT = this.farT = 0;
    this.began = false;
    this.timer = 75;
  }

  update(dt: number, ctx: MissionContext): Status {
    const t = this.target!;
    const v = ctx.playerVehicle();
    const tp = t.v.position;
    this.targets = [{ x: tp.x, z: tp.z, color: '#ff4757' }];
    if (!v) {
      t.v.controls = { throttle: 0, steer: 0, handbrake: true };
      this.objective = 'Get in a car (F). The exec is about to leave.';
      this.waypoint = null;
      if (this.began) {
        this.farT += dt;
        if (this.farT > 8) return this.fail('You lost the exec.');
      }
      return 'running';
    }
    this.began = true;
    t.update(dt);
    const d = dist(ctx.playerPos(), tp.x, tp.z);
    this.waypoint = { x: tp.x, z: tp.z, color: '#ff4757' };
    this.timer! -= dt;
    if (d < 12) {
      this.closeT += dt;
      this.farT = 0;
      this.info = `Distance ${Math.round(d)} m: TOO CLOSE! Back off`;
    } else if (d > 75) {
      this.farT += dt;
      this.closeT = Math.max(0, this.closeT - dt);
      this.info = `Distance ${Math.round(d)} m: TOO FAR! Catch up`;
    } else {
      this.closeT = Math.max(0, this.closeT - dt);
      this.farT = 0;
      this.info = `Distance ${Math.round(d)} m: good`;
    }
    this.objective = 'Follow the white sedan. Stay 12–75 m behind it.';
    if (this.closeT > 3) return this.fail('The exec spotted you.');
    if (this.farT > 6) return this.fail('You lost the exec.');
    if (t.v.health < 70) return this.fail('You hit the exec’s car. Cover blown.');
    if (this.timer! <= 0) return (this.reward = 800), 'passed';
    return 'running';
  }

  cleanup(ctx: MissionContext) {
    if (this.target) ctx.removeVehicle(this.target.v);
    this.target = null;
    this.targets = [];
  }
}

/* -------------------------------------------------------------------------- */
/*  7. Repo Man — recover three cars to the lot                                */
/* -------------------------------------------------------------------------- */
class RepoMan extends Mission {
  id = 'repo';
  title = 'Repo Man';
  blurb = 'Three owners stopped paying. Find their cars and bring them back to the repo lot.';
  color = '#fd79a8';
  pay = '$1,200';
  start: SpawnPoint;
  private cars: Vehicle[] = [];
  private done = 0;
  private lot = { x: 0, z: 0 };

  constructor(ctx: MissionContext) {
    super();
    this.start = ctx.graph.sidewalkAt(0.74, 0.12);
  }

  begin(ctx: MissionContext) {
    const lotArea = ctx.city.areas.find((a) => a.kind === 'lot');
    this.lot = lotArea ? (([x, z]) => ctx.graph.sidewalkNear(x, z))(centroid(lotArea.polygon)) : ctx.graph.sidewalkAt(0.7, 0.3);
    this.cars = [];
    this.done = 0;
    const colors = ['#6c5ce7', '#00b894', '#e17055'];
    for (let i = 0; i < 3; i++) {
      const n = ctx.graph.randomNodeBetween(this.start.x, this.start.z, 150, 420);
      const s = ctx.graph.sidewalkNear(n.x + 30, n.z + 30);
      const v = ctx.spawnVehicle({ color: colors[i], kind: i === 2 ? 'van' : 'sedan' }, s.x, s.z, s.rot);
      v.tags.add('mission');
      this.cars.push(v);
    }
    this.timer = 360;
  }

  update(dt: number, ctx: MissionContext): Status {
    this.timer! -= dt;
    const v = ctx.playerVehicle();
    const left = this.cars.filter((c) => !c.tags.has('repoed'));
    this.targets = left.map((c) => ({ x: c.position.x, z: c.position.z, color: '#fd79a8' }));
    this.info = `Recovered ${this.done}/3`;
    if (left.some((c) => c.health <= 0)) return this.fail('One of the cars was wrecked.');
    if (v && this.cars.includes(v) && !v.tags.has('repoed')) {
      this.objective = 'Drive it to the repo lot.';
      this.waypoint = { x: this.lot.x, z: this.lot.z, color: this.color, route: true };
      if (near(v.position, this.lot.x, this.lot.z, 10) && Math.abs(v.speed) < 3) {
        v.tags.add('repoed');
        ctx.ejectPlayer();
        this.done++;
        ctx.banner(`Recovered ${this.done}/3`, '', this.color);
        if (this.done >= 3) return (this.reward = 1200), 'passed';
      }
    } else {
      const p = ctx.playerPos();
      const nearest = left.sort((a, b) => dist(p, a.position.x, a.position.z) - dist(p, b.position.x, b.position.z))[0];
      this.objective = 'Find a marked car and take it (F).';
      if (nearest) this.waypoint = { x: nearest.position.x, z: nearest.position.z, color: this.color, route: true };
    }
    if (this.timer! <= 0) return this.fail('Out of time.');
    return 'running';
  }

  cleanup(ctx: MissionContext) {
    for (const c of this.cars) ctx.removeVehicle(c);
    this.cars = [];
    this.targets = [];
  }
}

/* -------------------------------------------------------------------------- */
/*  8. Big Air — stunt jumps on the park ramps                                 */
/* -------------------------------------------------------------------------- */
class BigAir extends Mission {
  id = 'big-air';
  title = 'Big Air';
  blurb = 'Land three big jumps off the park ramps in two minutes. Hang time counts.';
  color = '#00cec9';
  pay = '$600–900';
  start: SpawnPoint = { x: 0, z: 0, rot: 0 };
  private jumps = 0;
  private air = 0;
  private best = 0;
  private ramp = { x: 0, z: 0 };

  constructor(ctx: MissionContext) {
    super();
    const r = ctx.city.props.find((p) => p.type === 'ramp');
    if (r) {
      this.ramp = { x: r.x, z: r.z };
      this.start = ctx.graph.sidewalkNear(r.x, r.z);
    }
  }

  available(ctx: MissionContext) {
    return ctx.city.props.some((p) => p.type === 'ramp');
  }

  begin() {
    this.jumps = 0;
    this.air = 0;
    this.best = 0;
    this.timer = 120;
  }

  update(dt: number, ctx: MissionContext): Status {
    const v = ctx.playerVehicle();
    this.timer! -= dt;
    this.waypoint = { x: this.ramp.x, z: this.ramp.z, color: this.color, route: true };
    this.objective = v ? 'Hit the ramps in the park! Land 3 jumps with at least 0.8 s of air.' : 'Get in a car (F), then hit the ramps.';
    if (v) {
      if (v.airborne) this.air += dt;
      else if (this.air > 0) {
        if (this.air >= 0.8 && v.upright > 0.5) {
          this.jumps++;
          this.best = Math.max(this.best, this.air);
          ctx.banner(this.air > 1.4 ? 'Insane air!' : 'Nice jump!', `${this.air.toFixed(1)} s`, this.color);
        }
        this.air = 0;
      }
    }
    this.info = `Jumps ${this.jumps}/3 · Best ${this.best.toFixed(1)} s`;
    if (this.jumps >= 3) return (this.reward = 600 + Math.round(this.best * 150)), 'passed';
    if (this.timer! <= 0) return this.fail('Out of time.');
    return 'running';
  }
}

/* -------------------------------------------------------------------------- */
/*  9. Getaway Driver — pick up a crew, lose the cops, reach the hideout      */
/* -------------------------------------------------------------------------- */
class Getaway extends Mission {
  id = 'getaway';
  title = 'Getaway Driver';
  blurb = 'A crew needs a driver. Pick them up, shake two stars of heat, and drop them at the hideout.';
  color = '#e17055';
  pay = '$1,500';
  start: SpawnPoint;
  private crew: Waiter[] = [];
  private stage = 0;
  private hideout = { x: 0, z: 0 };

  constructor(ctx: MissionContext) {
    super();
    this.start = ctx.graph.sidewalkAt(0.36, 0.4);
  }

  begin(ctx: MissionContext) {
    const s = ctx.graph.sidewalkAt(0.4, 0.5, -1);
    this.crew = [new Waiter(ctx.scene, s.x, s.z, '#2d3436'), new Waiter(ctx.scene, s.x + 1.2, s.z + 0.6, '#636e72')];
    this.hideout = ctx.graph.sidewalkAt(0.9, 0.92);
    this.stage = 0;
    this.timer = null;
  }

  update(dt: number, ctx: MissionContext): Status {
    const p = ctx.playerPos();
    const v = ctx.playerVehicle();
    if (this.stage === 0) {
      for (const c of this.crew) c.update(dt, p.x, p.z);
      const c = this.crew[0];
      this.objective = v ? 'Pick up the crew outside the bank.' : 'Get a car (F) and pick up the crew.';
      this.waypoint = { x: c.x, z: c.z, color: this.color, route: true };
      if (v && near(p, c.x, c.z, 8) && Math.abs(v.speed) < 3) {
        for (const w of this.crew) w.remove();
        this.crew = [];
        this.stage = 1;
        ctx.raiseWanted(2);
        ctx.banner('GO GO GO!', 'The alarm tripped', this.color);
      }
      return 'running';
    }
    if (!v) {
      this.objective = 'Get back in the car!';
      return 'running';
    }
    if (ctx.stars() > 0) {
      this.objective = 'Lose the cops!';
      this.info = 'Break line of sight, or use a Pit Stop garage.';
      this.waypoint = null;
      return 'running';
    }
    this.objective = 'Drive the crew to the hideout.';
    this.info = '';
    this.waypoint = { x: this.hideout.x, z: this.hideout.z, color: this.color, route: true };
    if (near(p, this.hideout.x, this.hideout.z, 9) && Math.abs(v.speed) < 4) return (this.reward = 1500), 'passed';
    return 'running';
  }

  cleanup() {
    for (const c of this.crew) c.remove();
    this.crew = [];
  }
}

/* -------------------------------------------------------------------------- */
/* 10. Demolition — wreck four junkers                                         */
/* -------------------------------------------------------------------------- */
class Demolition extends Mission {
  id = 'demolition';
  title = 'Junkyard Demolition';
  blurb = 'Four junkers are rolling around town. Ram them until they’re wrecked.';
  color = '#d63031';
  pay = '$900';
  start: SpawnPoint;
  private junkers: Wanderer[] = [];

  constructor(ctx: MissionContext) {
    super();
    this.start = ctx.graph.sidewalkAt(0.18, 0.78);
  }

  begin(ctx: MissionContext) {
    this.junkers = [];
    for (let i = 0; i < 4; i++) {
      const n = ctx.graph.randomNodeBetween(this.start.x, this.start.z, 60, 220);
      const nb = ctx.graph.neighbours(n.id)[0];
      const to = nb ? ctx.graph.node(nb.to) : n;
      const v = ctx.spawnVehicle({ color: ['#8d6e63', '#a1887f', '#6d4c41', '#bcaaa4'][i], kind: i === 3 ? 'van' : 'sedan' }, n.x, n.z, Math.atan2(-(to.z - n.z), to.x - n.x));
      v.tags.add('mission');
      v.tags.add('fragile');
      v.health = 60;
      this.junkers.push(new Wanderer(v, ctx.graph, ctx.physics, 12, [80, 250]));
    }
    this.timer = 180;
  }

  update(dt: number, ctx: MissionContext): Status {
    this.timer! -= dt;
    const alive = this.junkers.filter((j) => j.v.health > 0 && !j.v.wrecked);
    for (const j of alive) j.update(dt);
    for (const j of this.junkers) if (!alive.includes(j)) j.v.controls = { throttle: 0, steer: 0, handbrake: true };
    this.targets = alive.map((j) => ({ x: j.v.position.x, z: j.v.position.z, color: '#d63031' }));
    const p = ctx.playerPos();
    const nearest = alive.sort((a, b) => dist(p, a.v.position.x, a.v.position.z) - dist(p, b.v.position.x, b.v.position.z))[0];
    this.waypoint = nearest ? { x: nearest.v.position.x, z: nearest.v.position.z, color: '#d63031' } : null;
    this.objective = ctx.playerVehicle() ? 'Ram the brown junkers until they’re wrecked.' : 'Get a car (F) and ram the junkers.';
    this.info = `Wrecked ${4 - alive.length}/4`;
    if (alive.length === 0) return (this.reward = 900), 'passed';
    if (this.timer! <= 0) return this.fail('Out of time.');
    return 'running';
  }

  cleanup(ctx: MissionContext) {
    for (const j of this.junkers) ctx.removeVehicle(j.v);
    this.junkers = [];
    this.targets = [];
  }
}

/* -------------------------------------------------------------------------- */
/* 11. Bail Jumper — chase down and stop a fleeing car                         */
/* -------------------------------------------------------------------------- */
class BailJumper extends Mission {
  id = 'bail-jumper';
  title = 'Bail Jumper';
  blurb = 'A bail jumper just bolted. Chase them down and ram their car until it stops.';
  color = '#fdcb6e';
  pay = '$1,000';
  start: SpawnPoint;
  private runner: Wanderer | null = null;
  private farT = 0;
  private stopped = false;

  constructor(ctx: MissionContext) {
    super();
    this.start = ctx.graph.sidewalkAt(0.86, 0.52);
  }

  begin(ctx: MissionContext) {
    const n = ctx.graph.nearestNode(this.start.x, this.start.z);
    const nb = ctx.graph.neighbours(n.id)[0];
    const to = ctx.graph.node(nb.to);
    const v = ctx.spawnVehicle({ color: '#00b894', kind: 'sedan' }, n.x + (to.x - n.x) * 0.4, n.z + (to.z - n.z) * 0.4, Math.atan2(-(to.z - n.z), to.x - n.x));
    v.tags.add('mission');
    v.tags.add('fragile');
    this.runner = new Wanderer(v, ctx.graph, ctx.physics, 24, [180, 450]);
    this.farT = 0;
    this.stopped = false;
    this.timer = 150;
    ctx.banner('Bail Jumper', 'Green sedan, heading out!', this.color);
  }

  update(dt: number, ctx: MissionContext): Status {
    const r = this.runner!;
    const rp = r.v.position;
    const p = ctx.playerPos();
    this.timer! -= dt;
    this.targets = [{ x: rp.x, z: rp.z, color: '#00b894' }];
    this.waypoint = { x: rp.x, z: rp.z, color: '#00b894' };
    const hp = Math.round(r.v.health);
    if (r.v.health < 30 || r.v.wrecked) {
      if (!this.stopped) {
        this.stopped = true;
        r.v.controls = { throttle: 0, steer: 0, handbrake: true };
        ctx.banner('Suspect stopped', '', this.color);
      }
      return (this.reward = 1000), 'passed';
    }
    r.update(dt, ctx.playerVehicle() ? p : undefined);
    const d = dist(p, rp.x, rp.z);
    this.objective = ctx.playerVehicle() ? 'Chase the green sedan and ram it until it stops.' : 'Get a car (F) and chase the green sedan!';
    this.info = `Suspect car: ${hp}% · ${Math.round(d)} m away`;
    if (d > 260) this.farT += dt;
    else this.farT = 0;
    if (this.farT > 10) return this.fail('The bail jumper got away.');
    if (this.timer! <= 0) return this.fail('Out of time.');
    return 'running';
  }

  cleanup(ctx: MissionContext) {
    if (this.runner) ctx.removeVehicle(this.runner.v);
    this.runner = null;
    this.targets = [];
  }
}

/* -------------------------------------------------------------------------- */
/* 12. Hot Lap — solo time trial with medals                                  */
/* -------------------------------------------------------------------------- */
class HotLap extends Mission {
  id = 'hot-lap';
  title = 'Downtown Hot Lap';
  blurb = 'Solo time trial around downtown. Beat the gold time for the top payout.';
  color = '#ffeaa7';
  pay = '$250–900';
  start: SpawnPoint;
  private cps: [number, number][];
  private i = 0;
  private t = 0;
  private par = 60;
  private running = false;

  constructor(ctx: MissionContext) {
    super();
    this.cps = loopFromFractions(ctx.graph, [[0.25, 0.2], [0.75, 0.2], [0.75, 0.55], [0.25, 0.55]]);
    const [x, z] = this.cps[3];
    this.start = ctx.graph.sidewalkNear(x + 8, z + 25);
    let len = 0;
    for (let k = 0; k < this.cps.length; k++) {
      const a = this.cps[k], b = this.cps[(k + 1) % this.cps.length];
      len += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    this.par = len / 21;
  }

  begin() {
    this.i = 0;
    this.t = 0;
    this.running = false;
    this.timer = null;
  }

  update(dt: number, ctx: MissionContext): Status {
    const v = ctx.playerVehicle();
    if (!v && !this.running) {
      this.objective = 'Get in a car (F) to start the hot lap.';
      this.waypoint = null;
      return 'running';
    }
    if (!this.running) {
      this.running = true;
      ctx.banner('GO!', `Gold: ${this.par.toFixed(0)} s`, this.color);
    }
    this.t += dt;
    const all = [...this.cps, this.cps[0]];
    const [cx, cz] = all[this.i];
    this.waypoint = { x: cx, z: cz, color: this.color, route: true };
    this.objective = 'Hot lap! Hit every checkpoint as fast as you can.';
    this.info = `Time ${this.t.toFixed(1)} s · Gold ${this.par.toFixed(0)} · Silver ${(this.par * 1.25).toFixed(0)} · Bronze ${(this.par * 1.6).toFixed(0)}`;
    if (near(ctx.playerPos(), cx, cz, 14)) {
      this.i++;
      if (this.i >= all.length) {
        const r = this.t / this.par;
        if (r <= 1) return (this.reward = 900), 'passed';
        if (r <= 1.25) return (this.reward = 500), 'passed';
        if (r <= 1.6) return (this.reward = 250), 'passed';
        return this.fail(`Too slow (${this.t.toFixed(1)} s).`);
      }
    }
    if (this.t > this.par * 2.2) return this.fail('Way too slow.');
    return 'running';
  }
}

export function createMissions(ctx: MissionContext): Mission[] {
  const all: Mission[] = [
    new TacoRun(ctx), new StreetRace(ctx), new HotWheels(ctx), new Rideshare(ctx), new CapitolTour(ctx), new Tail(ctx),
    new RepoMan(ctx), new BigAir(ctx), new Getaway(ctx), new Demolition(ctx), new BailJumper(ctx), new HotLap(ctx),
    ...createCombatMissions(ctx),
  ];
  const ok = all.filter((m) => m.available(ctx));
  // nudge start markers apart so two missions never share a spot
  for (let i = 0; i < ok.length; i++)
    for (let j = 0; j < i; j++)
      if (dist(ok[i].start, ok[j].start.x, ok[j].start.z) < 25) {
        const s = ctx.graph.sidewalkNear(ok[i].start.x + 45, ok[i].start.z + 10);
        ok[i].start = { ...ok[i].start, ...s };
      }
  return ok;
}

function area(poly: [number, number][]) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, z0] = poly[i], [x1, z1] = poly[(i + 1) % poly.length];
    a += x0 * z1 - x1 * z0;
  }
  return Math.abs(a / 2);
}

function centroid(poly: [number, number][]): [number, number] {
  let x = 0, z = 0;
  for (const p of poly) {
    x += p[0];
    z += p[1];
  }
  return [x / poly.length, z / poly.length];
}

