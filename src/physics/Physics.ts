import RAPIER from '@dimforge/rapier3d-compat';

export { RAPIER };

/** Collision group bits (membership << 16 | filter). */
export const Group = {
  STATIC: 1 << 0,
  VEHICLE: 1 << 1,
  CHARACTER: 1 << 2,
  TRAFFIC: 1 << 3,
  PROP: 1 << 4, // breakable trees / lamps
  DEBRIS: 1 << 5, // knocked-over props
} as const;

export function groups(member: number, filter: number) {
  return (member << 16) | filter;
}

export interface ContactHit {
  a: number; // collider handle
  b: number;
  force: number;
}

/**
 * Thin wrapper around the Rapier world: fixed-step stepping, contact-force
 * events, and a collider-handle → game-entity lookup.
 */
export class Physics {
  readonly world: RAPIER.World;
  readonly events: RAPIER.EventQueue;
  readonly owners = new Map<number, unknown>();
  readonly fixedDt = 1 / 60;
  contacts: ContactHit[] = [];

  static async create() {
    await RAPIER.init();
    return new Physics();
  }

  private constructor() {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = this.fixedDt;
    this.events = new RAPIER.EventQueue(true);
  }

  step() {
    this.world.step(this.events);
    this.events.drainContactForceEvents((e) => {
      this.contacts.push({ a: e.collider1(), b: e.collider2(), force: e.totalForceMagnitude() });
    });
    this.events.drainCollisionEvents(() => {});
  }

  /** Returns and clears contact events collected since the last call. */
  takeContacts() {
    const c = this.contacts;
    this.contacts = [];
    return c;
  }

  setOwner(c: RAPIER.Collider, owner: unknown) {
    this.owners.set(c.handle, owner);
  }

  ownerOf(handle: number) {
    return this.owners.get(handle);
  }

  removeCollider(c: RAPIER.Collider) {
    this.owners.delete(c.handle);
  }

  /** Distance down to the first solid surface below (x, y, z), or null. */
  groundY(x: number, y: number, z: number, maxDist = 200, filterGroups?: number) {
    const ray = new RAPIER.Ray({ x, y, z }, { x: 0, y: -1, z: 0 });
    const hit = this.world.castRay(ray, maxDist, true, undefined, filterGroups);
    return hit ? y - hit.timeOfImpact : null;
  }

  /** Horizontal ray against static geometry (debug/AI helper). */
  castLevel(x: number, y: number, z: number, dx: number, dz: number, len: number) {
    const ray = new RAPIER.Ray({ x, y, z }, { x: dx, y: 0, z: dz });
    const hit = this.world.castRay(ray, len, true, undefined, groups(0xffff, Group.STATIC));
    if (!hit) return null;
    const o = this.ownerOf(hit.collider.handle);
    return { t: hit.timeOfImpact, owner: typeof o === 'string' ? o : (hit.collider.shape.type as unknown as string) };
  }

  /** True if nothing static blocks the segment between two points. */
  lineOfSight(ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.01) return true;
    const ray = new RAPIER.Ray({ x: ax, y: ay, z: az }, { x: dx / len, y: dy / len, z: dz / len });
    const hit = this.world.castRay(ray, len, true, undefined, groups(0xffff, Group.STATIC));
    return !hit;
  }
}
