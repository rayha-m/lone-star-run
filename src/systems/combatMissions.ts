import type { Vehicle } from '../entities/Vehicle';
import type { SpawnPoint } from '../world/CityData';
import { dist, Mission, near, Wanderer, type MissionContext, type Status } from './MissionBase';

/*
 * "Eastside Problem": a three-part arc of combat missions, unlocked in order.
 * It doubles as the template for the main story: set `requires` to chain.
 */

const ARC = 'Eastside Problem';

/** Make sure the player has something to shoot with. */
function armUp(ctx: MissionContext) {
  const a = ctx.arsenal();
  if (![...a.owned].some((w) => w !== 'fists')) {
    a.give('pistol', 4);
    a.select('pistol');
    ctx.banner('Here, take this', 'Got a pistol + ammo (press 2)', '#e74c3c');
  } else if (a.current === 'fists') a.cycle(1);
}

/* 1 — Clear the hideout ---------------------------------------------------- */
class Hideout extends Mission {
  id = 'hideout';
  title = 'Clear the Hideout';
  blurb = 'A crew from out of town is squatting in East Austin and dealing out of a warehouse lot. Run them off.';
  color = '#e74c3c';
  pay = '$1,500';
  arc = ARC;
  start: SpawnPoint;
  private spot = { x: 0, z: 0 };
  private spawned = false;

  constructor(ctx: MissionContext) {
    super();
    this.start = ctx.graph.sidewalkAt(0.7, 0.55);
  }

  begin(ctx: MissionContext) {
    const n = ctx.graph.randomNodeBetween(this.start.x, this.start.z, 160, 320);
    this.spot = ctx.graph.sidewalkNear(n.x + 10, n.z + 10);
    this.spawned = false;
    armUp(ctx);
  }

  update(_dt: number, ctx: MissionContext): Status {
    const p = ctx.playerPos();
    if (!this.spawned) {
      this.objective = 'Drive to the hideout.';
      this.info = 'Tip: right-click to aim, left-click to shoot, R to reload. Hide behind cars.';
      this.waypoint = { x: this.spot.x, z: this.spot.z, color: this.color, route: true };
      if (near(p, this.spot.x, this.spot.z, 70)) {
        this.spawned = true;
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          ctx.combat.spawn('gang', this.spot.x + Math.cos(a) * 8, this.spot.z + Math.sin(a) * 8, i % 3 === 0 ? 'smg' : 'pistol', { tag: this.id });
        }
        ctx.banner('They spotted you', '6 hostiles', this.color);
      }
      return 'running';
    }
    const left = ctx.combat.countTag(this.id);
    this.objective = `Take out the crew (${left} left).`;
    this.info = '';
    this.waypoint = null;
    this.targets = ctx.combat.combatants.filter((c) => c.tag === this.id && !c.dead).map((c) => ({ x: c.pos.x, z: c.pos.z, color: '#ff3b3b' }));
    if (left === 0) {
      ctx.arsenal().give('smg', 2);
      this.reward = 1500;
      return 'passed';
    }
    return 'running';
  }

  cleanup(ctx: MissionContext) {
    for (const c of [...ctx.combat.combatants]) if (c.tag === this.id) ctx.combat.remove(c);
    this.targets = [];
  }
}

/* 2 — Hold the food truck park --------------------------------------------- */
class Defend extends Mission {
  id = 'defend';
  title = 'Hold the Line';
  blurb = 'The crew wants payback and they’re coming for Rosa’s taco truck. Hold them off for three waves.';
  color = '#ff9f43';
  pay = '$1,800';
  arc = ARC;
  requires = 'hideout';
  start: SpawnPoint;
  private wave = 0;
  private waveT = 0;
  private center = { x: 0, z: 0 };

  constructor(ctx: MissionContext) {
    super();
    this.start = ctx.graph.sidewalkAt(0.55, 0.75);
  }

  begin(ctx: MissionContext) {
    this.center = { x: this.start.x, z: this.start.z };
    this.wave = 0;
    this.waveT = 6;
    armUp(ctx);
    ctx.arsenal().items.armor += 1;
    ctx.banner('Body armor', 'Press 9 to put it on', this.color);
  }

  update(dt: number, ctx: MissionContext): Status {
    const p = ctx.playerPos();
    const alive = ctx.combat.countTag(this.id);
    this.targets = ctx.combat.combatants.filter((c) => c.tag === this.id && !c.dead).map((c) => ({ x: c.pos.x, z: c.pos.z, color: '#ff3b3b' }));
    if (dist(p, this.center.x, this.center.z) > 80) {
      this.objective = 'Get back to the truck!';
      this.waypoint = { x: this.center.x, z: this.center.z, color: this.color };
      return 'running';
    }
    this.waypoint = null;
    if (alive === 0) {
      if (this.wave >= 3) return (this.reward = 1800), 'passed';
      this.waveT -= dt;
      this.objective = `Wave ${this.wave + 1} incoming in ${Math.ceil(this.waveT)}…`;
      this.info = 'Find cover behind a parked car.';
      if (this.waveT <= 0) {
        this.wave++;
        const n = 2 + this.wave * 2;
        for (let i = 0; i < n; i++) {
          const a = Math.random() * Math.PI * 2;
          const r = 40 + Math.random() * 15;
          ctx.combat.spawn('gang', this.center.x + Math.cos(a) * r, this.center.z + Math.sin(a) * r, this.wave === 3 && i % 2 ? 'rifle' : i % 3 ? 'pistol' : 'smg', { tag: this.id });
        }
        this.waveT = 8;
        ctx.banner(`Wave ${this.wave}`, `${n} attackers`, this.color);
      }
    } else {
      this.objective = `Wave ${this.wave}/3: ${alive} attackers left.`;
      this.info = '';
    }
    return 'running';
  }

  cleanup(ctx: MissionContext) {
    for (const c of [...ctx.combat.combatants]) if (c.tag === this.id) ctx.combat.remove(c);
    this.targets = [];
  }
}

/* 3 — Armored car heist ----------------------------------------------------- */
class ArmoredCar extends Mission {
  id = 'armored';
  title = 'The Armored Truck';
  blurb = 'The crew’s money moves in an armored truck every night. Ram it to a stop, deal with the guards, grab the cash and disappear.';
  color = '#fdcb6e';
  pay = '$3,000';
  arc = ARC;
  requires = 'defend';
  start: SpawnPoint;
  private truck: Wanderer | null = null;
  private stage = 0;
  private bag: Vehicle | null = null;

  constructor(ctx: MissionContext) {
    super();
    this.start = ctx.graph.sidewalkAt(0.4, 0.25);
  }

  begin(ctx: MissionContext) {
    const n = ctx.graph.randomNodeBetween(this.start.x, this.start.z, 120, 220);
    const nb = ctx.graph.neighbours(n.id)[0];
    const to = nb ? ctx.graph.node(nb.to) : n;
    const v = ctx.spawnVehicle({ color: '#dfe6e9', kind: 'van' }, n.x, n.z, Math.atan2(-(to.z - n.z), to.x - n.x));
    v.tags.add('mission');
    v.tags.add('fragile');
    v.health = 160; // armored
    this.truck = new Wanderer(v, ctx.graph, ctx.physics, 14);
    this.stage = 0;
    this.bag = v;
    armUp(ctx);
  }

  update(dt: number, ctx: MissionContext): Status {
    const t = this.truck!;
    const v = t.v;
    const p = ctx.playerPos();
    const vp = v.position;
    if (this.stage === 0) {
      t.update(dt, ctx.playerVehicle() && dist(p, vp.x, vp.z) < 40 ? p : undefined);
      this.targets = [{ x: vp.x, z: vp.z, color: '#fdcb6e' }];
      this.waypoint = { x: vp.x, z: vp.z, color: this.color };
      this.objective = ctx.playerVehicle() ? 'Ram the armored truck until it stops.' : 'Get a car (F) and chase the armored truck.';
      this.info = `Armor: ${Math.max(0, Math.round(((v.health - 40) / 120) * 100))}%`;
      if (v.health <= 40 || v.wrecked) {
        this.stage = 1;
        v.controls = { throttle: 0, steer: 0, handbrake: true };
        v.driver = null;
        const f = v.forward;
        for (const s of [-1, 1]) ctx.combat.spawn('gang', vp.x - f[1] * s * 2.6, vp.z + f[0] * s * 2.6, 'shotgun', { tag: this.id, health: 90 });
        ctx.banner('Guards!', 'Two armed guards jumped out', this.color);
      }
      return 'running';
    }
    if (this.stage === 1) {
      const left = ctx.combat.countTag(this.id);
      this.targets = ctx.combat.combatants.filter((c) => c.tag === this.id && !c.dead).map((c) => ({ x: c.pos.x, z: c.pos.z, color: '#ff3b3b' }));
      this.objective = left ? `Deal with the guards (${left} left).` : 'Grab the cash from the back of the truck (walk up to it).';
      this.info = '';
      this.waypoint = left ? null : { x: vp.x, z: vp.z, color: this.color };
      if (!left && !ctx.playerVehicle() && near(p, vp.x, vp.z, 4)) {
        this.stage = 2;
        ctx.raiseWanted(3);
        ctx.banner('Got the cash', 'Now lose the cops!', this.color);
      }
      return 'running';
    }
    this.targets = [];
    if (ctx.stars() > 0) {
      this.objective = 'Lose the cops! Break line of sight, or use a Pit Stop (P).';
      this.waypoint = null;
      return 'running';
    }
    this.reward = 3000;
    return 'passed';
  }

  cleanup(ctx: MissionContext) {
    for (const c of [...ctx.combat.combatants]) if (c.tag === this.id) ctx.combat.remove(c);
    if (this.bag) ctx.removeVehicle(this.bag);
    this.truck = null;
    this.bag = null;
    this.targets = [];
  }
}

export function createCombatMissions(ctx: MissionContext): Mission[] {
  return [new Hideout(ctx), new Defend(ctx), new ArmoredCar(ctx)];
}
