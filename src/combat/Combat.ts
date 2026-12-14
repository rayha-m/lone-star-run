import * as THREE from 'three';
import { Group, groups, RAPIER, type Physics } from '../physics/Physics';
import { createPerson, animatePerson, randomAppearance, type Appearance, type PersonModel } from '../render/People';
import type { Effects } from '../render/Effects';
import type { Ragdolls } from '../render/Ragdolls';
import type { Vehicle } from '../entities/Vehicle';
import type { Ped } from '../ai/Pedestrians';
import { createGunModel, WEAPONS, type WeaponDef, type WeaponId } from './Weapons';
import { wrapAngle, yawFromDir } from '../core/math';

export type Team = 'cop' | 'gang';

export interface Combatant {
  team: Team;
  model: PersonModel;
  weapon: WeaponId;
  pos: THREE.Vector3;
  yaw: number;
  health: number;
  maxHealth: number;
  dead: boolean;
  deadT: number;
  fall: number;
  cover: { x: number; z: number } | null;
  coverT: number;
  burst: number;
  shotT: number;
  thinkT: number;
  phase: number;
  moving: number;
  /** Mission tag so missions can count their enemies. */
  tag?: string;
  hostile: boolean;
}

/** What combat needs from the game. */
export interface CombatHost {
  physics: Physics;
  scene: THREE.Scene;
  effects: Effects;
  groundY(x: number, z: number): number;
  peds(): Ped[];
  vehicles(): Vehicle[];
  playerPos(): THREE.Vector3;
  playerVehicle(): Vehicle | null;
  playerMoving(): boolean;
  damagePlayer(amount: number, fromX: number, fromZ: number): void;
  /** A crime the player committed (shot someone, fired near people...). */
  crime(kind: 'shots' | 'pedShot' | 'copShot' | 'gangShot', witnessed: boolean): void;
  knockPed(p: Ped, dx: number, dz: number): void;
  promoteTrafficAt(handle: number): Vehicle | null;
  stars(): number;
  hitMarker(kill: boolean): void;
}

interface Tracer {
  line: THREE.Line;
  life: number;
}

const COP_LOOK: Partial<Appearance> = { top: 'jacket', topColor: '#1e2a44', legs: 'jeans', legsColor: '#1e2a44', hat: 'cap', hatColor: '#1e2a44', shoes: '#111' };
const GANG_COLORS = ['#8e44ad', '#c0392b', '#2d3436'];

/**
 * Gunplay: hitscan shots from the player and from AI shooters, tracers,
 * muzzle flashes, and on-foot cops / gang members who move between cover
 * (parked cars) and fire in bursts.
 */
export class Combat {
  /** Set by the game: the dead go limp as physics ragdolls. */
  ragdolls?: Ragdolls;
  /** An AI gun went off (for sound). */
  onShot?: (weapon: WeaponId, at: THREE.Vector3) => void;
  combatants: Combatant[] = [];
  private tracers: Tracer[] = [];
  private flash: THREE.PointLight;
  private flashT = 0;

  constructor(private h: CombatHost) {
    for (let i = 0; i < 40; i++) {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, 1)]);
      const line = new THREE.Line(g, new THREE.LineBasicMaterial({ color: '#ffe9a8', transparent: true, opacity: 0.9 }));
      line.visible = false;
      line.frustumCulled = false;
      h.scene.add(line);
      this.tracers.push({ line, life: 0 });
    }
    this.flash = new THREE.PointLight('#ffcf80', 0, 8, 2);
    h.scene.add(this.flash);
  }

  // ---------------------------------------------------------------------------
  //  Spawning
  // ---------------------------------------------------------------------------
  spawn(team: Team, x: number, z: number, weapon: WeaponId, opts: { tag?: string; health?: number; hostile?: boolean } = {}) {
    const look = randomAppearance();
    const a: Appearance = team === 'cop'
      ? { ...look, ...COP_LOOK, hat: weapon === 'rifle' ? 'beanie' : 'cap' }
      : { ...look, top: Math.random() < 0.5 ? 'hoodie' : 'tank', topColor: GANG_COLORS[Math.floor(Math.random() * GANG_COLORS.length)], hat: Math.random() < 0.4 ? 'cap' : 'none', hatColor: '#111' };
    const model = createPerson(a);
    const gun = createGunModel(weapon);
    model.hand.add(gun);
    this.h.scene.add(model.root);
    const hp = opts.health ?? (team === 'cop' ? (weapon === 'rifle' ? 120 : 80) : 70);
    const c: Combatant = {
      team, model, weapon, pos: new THREE.Vector3(x, this.h.groundY(x, z), z), yaw: 0, health: hp, maxHealth: hp,
      dead: false, deadT: 0, fall: 0, cover: null, coverT: 0, burst: 0, shotT: Math.random(), thinkT: 0, phase: Math.random() * 6,
      moving: 0, tag: opts.tag, hostile: opts.hostile ?? true,
    };
    this.combatants.push(c);
    return c;
  }

  remove(c: Combatant) {
    this.h.scene.remove(c.model.root);
    this.combatants = this.combatants.filter((x) => x !== c);
  }

  clearTeam(team: Team) {
    for (const c of [...this.combatants]) if (c.team === team && !c.tag) this.remove(c);
  }

  // ---------------------------------------------------------------------------
  //  Player shooting
  // ---------------------------------------------------------------------------
  /**
   * Fire the player's weapon from `muzzle` toward `aim` (a world point under the
   * crosshair). Returns true if anything living was hit.
   */
  playerShoot(def: WeaponDef, muzzle: THREE.Vector3, aim: THREE.Vector3, aiming: boolean) {
    let hitSomething = false;
    const base = aim.clone().sub(muzzle).normalize();
    const spread = def.spread * (aiming ? 0.45 : 1) * (this.h.playerMoving() ? 1.6 : 1);
    for (let i = 0; i < def.pellets; i++) {
      const dir = jitter(base, spread);
      const res = this.trace(muzzle, dir, def.range, 'player');
      this.tracer(muzzle, res.point);
      if (res.human) {
        hitSomething = true;
        this.damageHuman(res.human, def.damage, dir, true);
      } else if (res.vehicle) {
        res.vehicle.damage(def.damage * 0.3);
        this.h.effects.sparks(res.point, 3);
      } else if (res.collider !== null) {
        const promoted = this.h.promoteTrafficAt(res.collider);
        if (promoted) promoted.damage(def.damage * 0.3);
        this.h.effects.sparks(res.point, 2);
      }
    }
    this.muzzleFlash(muzzle);
    // gunfire scares people and draws attention
    const p = this.h.playerPos();
    const witnessed = this.h.peds().some((ped) => ped.state !== 'down' && ped.pos.distanceTo(p) < def.noise * 0.5) ||
      this.combatants.some((c) => c.team === 'cop' && !c.dead && c.pos.distanceTo(p) < def.noise);
    this.h.crime('shots', witnessed);
    return hitSomething;
  }

  /** Punch whatever is right in front of the player. */
  playerPunch(origin: THREE.Vector3, yaw: number) {
    const fx = Math.cos(yaw), fz = -Math.sin(yaw);
    let best: Ped | Combatant | null = null;
    let bd = 1.9;
    const consider = (x: number, z: number, o: Ped | Combatant) => {
      const dx = x - origin.x, dz = z - origin.z;
      const along = dx * fx + dz * fz;
      if (along < 0.2) return;
      const d = Math.hypot(dx, dz);
      if (d < bd && Math.abs(-dx * fz + dz * fx) < 0.8) {
        bd = d;
        best = o;
      }
    };
    for (const ped of this.h.peds()) if (ped.state !== 'down') consider(ped.pos.x, ped.pos.z, ped);
    for (const c of this.combatants) if (!c.dead) consider(c.pos.x, c.pos.z, c);
    if (best) this.damageHuman(best, WEAPONS.fists.damage, new THREE.Vector3(fx, 0, fz), true);
    return !!best;
  }

  private damageHuman(t: Ped | Combatant, dmg: number, dir: THREE.Vector3, byPlayer: boolean) {
    const pos = t.pos.clone().setY(t.pos.y + 1.2);
    this.h.effects.emit(pos, new THREE.Vector3(dir.x * 2, 1, dir.z * 2), '#8b1a1a', 0.12, 0.35, 0.6);
    if ('team' in t) {
      t.health -= dmg;
      t.hostile = true;
      if (byPlayer) {
        this.h.crime(t.team === 'cop' ? 'copShot' : 'gangShot', true);
        this.h.hitMarker(t.health <= 0);
      }
      if (t.health <= 0 && !t.dead) {
        t.dead = true;
        t.deadT = 25;
        t.fall = 0;
        this.ragdolls?.spawn(t.model, new THREE.Vector3(dir.x * 3.5, 1.2, dir.z * 3.5), 3);
      }
    } else {
      this.h.knockPed(t, dir.x * 3, dir.z * 3);
      if (byPlayer) {
        this.h.crime('pedShot', true);
        this.h.hitMarker(true);
      }
    }
  }

  /** Ray against the world + people. `shooter` is excluded from human hits. */
  private trace(from: THREE.Vector3, dir: THREE.Vector3, range: number, shooter: 'player' | Combatant) {
    const ray = new RAPIER.Ray(from, dir);
    const pv = this.h.playerVehicle();
    const hit = this.h.physics.world.castRay(ray, range, true, undefined, groups(0xffff, Group.STATIC | Group.VEHICLE | Group.TRAFFIC), undefined,
      shooter === 'player' && pv ? pv.body : undefined);
    let maxT = hit ? hit.timeOfImpact : range;
    let human: Ped | Combatant | null = null;
    const test = (o: Ped | Combatant, x: number, y: number, z: number) => {
      const t = rayCapsule(from, dir, x, y + 0.3, y + 1.75, z, 0.32);
      if (t !== null && t < maxT) {
        maxT = t;
        human = o;
      }
    };
    for (const ped of this.h.peds()) if (ped.state !== 'down') test(ped, ped.pos.x, ped.pos.y, ped.pos.z);
    for (const c of this.combatants) if (!c.dead && c !== shooter) test(c, c.pos.x, c.pos.y, c.pos.z);
    const point = from.clone().addScaledVector(dir, maxT);
    let vehicle: Vehicle | null = null;
    let collider: number | null = null;
    if (!human && hit) {
      const owner = this.h.physics.ownerOf(hit.collider.handle);
      vehicle = this.h.vehicles().find((v) => v === owner) ?? null;
      if (!vehicle && (hit.collider.collisionGroups() >> 16) & Group.TRAFFIC) collider = hit.collider.handle;
    }
    return { point, human: human as Ped | Combatant | null, vehicle, collider };
  }

  private tracer(a: THREE.Vector3, b: THREE.Vector3) {
    const t = this.tracers.find((x) => x.life <= 0) ?? this.tracers[0];
    const pos = t.line.geometry.attributes.position as THREE.BufferAttribute;
    pos.setXYZ(0, a.x, a.y, a.z);
    pos.setXYZ(1, b.x, b.y, b.z);
    pos.needsUpdate = true;
    t.life = 0.06;
    t.line.visible = true;
  }

  private muzzleFlash(at: THREE.Vector3) {
    this.flash.position.copy(at);
    this.flash.intensity = 25;
    this.flashT = 0.05;
    this.h.effects.emit(at, new THREE.Vector3(), '#ffd27a', 0.18, 0.05, 2, 4);
  }

  // ---------------------------------------------------------------------------
  //  AI
  // ---------------------------------------------------------------------------
  fixedUpdate(dt: number) {
    const p = this.h.playerPos();
    const pv = this.h.playerVehicle();
    const target = pv ? new THREE.Vector3(pv.position.x, pv.position.y, pv.position.z) : p;
    const stars = this.h.stars();
    for (const c of [...this.combatants]) {
      if (c.dead) {
        c.deadT -= dt;
        c.fall = Math.min(1, c.fall + dt * 3);
        if (c.deadT <= 0) this.remove(c);
        continue;
      }
      const hostile = c.hostile && (c.team === 'gang' || stars >= 3);
      if (c.team === 'cop' && stars === 0 && !c.tag) {
        // stand down and go away once the heat is off
        c.hostile = false;
        if (c.pos.distanceTo(target) > 90) {
          this.remove(c);
          continue;
        }
      }
      const toX = target.x - c.pos.x, toZ = target.z - c.pos.z;
      const d = Math.hypot(toX, toZ);
      c.thinkT -= dt;
      const eye = c.pos.clone().setY(c.pos.y + 1.5);
      const los = d < 70 && this.h.physics.lineOfSight(eye.x, eye.y, eye.z, target.x, target.y + 1, target.z);
      let moveTo: { x: number; z: number } | null = null;
      let shoot = false;
      if (!hostile) {
        c.moving = 0;
      } else if (c.cover && c.coverT > 0) {
        c.coverT -= dt;
        moveTo = c.cover;
        // shoot from cover when in position
        if (Math.hypot(c.cover.x - c.pos.x, c.cover.z - c.pos.z) < 0.8) shoot = los && Math.sin(c.coverT * 2.2) > -0.2;
      } else if (!los || d > 38) {
        moveTo = { x: target.x, z: target.z };
      } else {
        shoot = true;
        if (c.thinkT <= 0) {
          c.thinkT = 2 + Math.random() * 2;
          c.cover = this.findCover(c, target);
          c.coverT = c.cover ? 4 + Math.random() * 4 : 0;
        }
        if (d < 7) moveTo = { x: c.pos.x - toX, z: c.pos.z - toZ }; // back off a little
      }
      // movement with simple obstacle sidestepping
      if (moveTo) {
        const mx = moveTo.x - c.pos.x, mz = moveTo.z - c.pos.z;
        const md = Math.hypot(mx, mz);
        if (md > 0.6) {
          let ang = Math.atan2(mz, mx);
          for (const off of [0, 0.7, -0.7, 1.4, -1.4]) {
            const a2 = ang + off;
            if (!this.h.physics.castLevel(c.pos.x, c.pos.y + 0.8, c.pos.z, Math.cos(a2), Math.sin(a2), 1.6)) {
              ang = a2;
              break;
            }
          }
          const sp = (c.team === 'cop' ? 4.2 : 3.8) * (shoot ? 0.5 : 1);
          c.pos.x += Math.cos(ang) * sp * dt;
          c.pos.z += Math.sin(ang) * sp * dt;
          c.pos.y = this.h.groundY(c.pos.x, c.pos.z);
          c.phase += sp * dt * 2.4;
          c.moving = 1;
          if (!shoot) c.yaw = yawFromDir(Math.cos(ang), Math.sin(ang));
        } else c.moving = 0;
      } else c.moving = 0;
      // keep combatants from stacking on one spot
      for (const o of this.combatants) {
        if (o === c || o.dead) continue;
        const sx = c.pos.x - o.pos.x, sz = c.pos.z - o.pos.z;
        const sd = Math.hypot(sx, sz);
        if (sd < 1 && sd > 0.001) {
          c.pos.x += (sx / sd) * (1 - sd) * 0.5;
          c.pos.z += (sz / sd) * (1 - sd) * 0.5;
        }
      }
      if (shoot && hostile) {
        c.yaw += wrapAngle(yawFromDir(toX, toZ) - c.yaw) * Math.min(1, dt * 10);
        this.aiFire(c, dt, target, d, !!pv);
      }
    }
    for (const t of this.tracers) {
      if (t.life > 0) {
        t.life -= dt;
        if (t.life <= 0) t.line.visible = false;
      }
    }
    if (this.flashT > 0) {
      this.flashT -= dt;
      if (this.flashT <= 0) this.flash.intensity = 0;
    }
  }

  private findCover(c: Combatant, target: THREE.Vector3) {
    let best: { x: number; z: number } | null = null;
    let bd = 14;
    for (const v of this.h.vehicles()) {
      if (v === this.h.playerVehicle()) continue;
      const vp = v.position;
      const d = Math.hypot(vp.x - c.pos.x, vp.z - c.pos.z);
      if (d >= bd) continue;
      const ax = vp.x - target.x, az = vp.z - target.z;
      const al = Math.hypot(ax, az) || 1;
      bd = d;
      best = { x: vp.x + (ax / al) * 2.3, z: vp.z + (az / al) * 2.3 };
    }
    return best;
  }

  private aiFire(c: Combatant, dt: number, target: THREE.Vector3, d: number, inCar: boolean) {
    const def = WEAPONS[c.weapon];
    c.shotT -= dt;
    if (c.shotT > 0) return;
    if (c.burst <= 0) {
      c.burst = def.auto ? 3 + Math.floor(Math.random() * 4) : 1 + Math.floor(Math.random() * 2);
      c.shotT = 0.6 + Math.random() * 0.9; // pause between bursts
      return;
    }
    c.burst--;
    c.shotT = Math.max(def.interval, 0.12);
    const muzzle = c.pos.clone().add(new THREE.Vector3(Math.cos(c.yaw) * 0.6, 1.45, -Math.sin(c.yaw) * 0.6));
    const accuracy = (c.team === 'cop' ? 0.42 : 0.3) * Math.max(0.15, 1 - d / 55) * (this.h.playerMoving() ? 0.6 : 1) * (inCar ? 0.8 : 1);
    const hit = Math.random() < accuracy;
    const aimPt = target.clone().setY(target.y + (inCar ? 0.5 : 1.2));
    if (!hit) aimPt.add(new THREE.Vector3((Math.random() - 0.5) * 2.5, (Math.random() - 0.3) * 1.5, (Math.random() - 0.5) * 2.5));
    this.tracer(muzzle, aimPt);
    this.muzzleFlash(muzzle);
    this.onShot?.(c.weapon, muzzle);
    if (hit) {
      const dmg = def.damage * def.pellets * 0.32;
      const pv = this.h.playerVehicle();
      if (pv) {
        pv.damage(dmg * 0.5);
        this.h.damagePlayer(dmg * 0.25, c.pos.x, c.pos.z);
      } else this.h.damagePlayer(dmg, c.pos.x, c.pos.z);
    } else this.h.effects.sparks(aimPt, 1);
  }

  sync() {
    const cam = this.h.playerPos();
    for (const c of this.combatants) {
      const m = c.model;
      m.root.visible = c.pos.distanceToSquared(cam) < 160 * 160;
      if (this.ragdolls?.owns(m)) continue;
      m.root.position.copy(c.pos);
      if (c.dead) {
        m.root.rotation.set(0, c.yaw, (Math.PI / 2) * c.fall, 'YXZ');
        animatePerson(m, 0, 0);
        continue;
      }
      m.root.rotation.set(0, c.yaw, 0);
      const crouch = c.cover && c.coverT > 0 && Math.hypot(c.cover.x - c.pos.x, c.cover.z - c.pos.z) < 0.8 && Math.sin(c.coverT * 2.2) <= -0.2;
      m.root.scale.y = crouch ? 0.62 : 1;
      animatePerson(m, c.phase, c.moving, c.hostile && !c.moving);
    }
  }

  /** Living enemies with a mission tag. */
  countTag(tag: string) {
    return this.combatants.filter((c) => c.tag === tag && !c.dead).length;
  }
}

/** Ray vs vertical capsule (segment y0..y1 at x,z with radius r). Returns distance or null. */
function rayCapsule(o: THREE.Vector3, d: THREE.Vector3, x: number, y0: number, y1: number, z: number, r: number) {
  // treat as a vertical cylinder; good enough at gameplay scale
  const ox = o.x - x, oz = o.z - z;
  const a = d.x * d.x + d.z * d.z;
  if (a < 1e-8) return null;
  const b = 2 * (ox * d.x + oz * d.z);
  const c = ox * ox + oz * oz - r * r;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  if (t < 0) return null;
  const y = o.y + d.y * t;
  return y >= y0 && y <= y1 ? t : null;
}

function jitter(dir: THREE.Vector3, spread: number) {
  if (spread <= 0) return dir.clone();
  const r = new THREE.Vector3((Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2).multiplyScalar(spread);
  return dir.clone().add(r).normalize();
}
