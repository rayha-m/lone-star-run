import * as THREE from 'three';

export type WeaponId = 'fists' | 'pistol' | 'smg' | 'shotgun' | 'rifle';
export type ItemId = 'snack' | 'energy' | 'medkit' | 'armor';

export interface WeaponDef {
  id: WeaponId;
  name: string;
  damage: number; // per pellet
  pellets: number;
  interval: number; // seconds between shots
  auto: boolean; // hold to fire
  mag: number;
  spread: number; // radians (hip fire; aiming halves it)
  range: number;
  reload: number; // seconds
  price: number;
  ammoPrice: number; // per magazine
  noise: number; // how far (m) people hear it
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  fists: { id: 'fists', name: 'Fists', damage: 12, pellets: 1, interval: 0.45, auto: false, mag: 0, spread: 0, range: 1.8, reload: 0, price: 0, ammoPrice: 0, noise: 0 },
  pistol: { id: 'pistol', name: 'Pistol', damage: 26, pellets: 1, interval: 0.26, auto: false, mag: 12, spread: 0.02, range: 120, reload: 1.2, price: 350, ammoPrice: 30, noise: 70 },
  smg: { id: 'smg', name: 'SMG', damage: 15, pellets: 1, interval: 0.075, auto: true, mag: 30, spread: 0.05, range: 90, reload: 1.6, price: 950, ammoPrice: 60, noise: 80 },
  shotgun: { id: 'shotgun', name: 'Shotgun', damage: 13, pellets: 8, interval: 0.85, auto: false, mag: 6, spread: 0.1, range: 40, reload: 2.2, price: 1200, ammoPrice: 50, noise: 90 },
  rifle: { id: 'rifle', name: 'Assault Rifle', damage: 30, pellets: 1, interval: 0.11, auto: true, mag: 30, spread: 0.025, range: 220, reload: 1.9, price: 2600, ammoPrice: 90, noise: 100 },
};

export const WEAPON_ORDER: WeaponId[] = ['fists', 'pistol', 'smg', 'shotgun', 'rifle'];

export interface ItemDef {
  id: ItemId;
  name: string;
  desc: string;
  price: number;
}

export const ITEMS: Record<ItemId, ItemDef> = {
  snack: { id: 'snack', name: 'Breakfast taco', desc: '+25 health', price: 6 },
  energy: { id: 'energy', name: 'Energy drink', desc: 'Full stamina', price: 5 },
  medkit: { id: 'medkit', name: 'First-aid kit', desc: 'Full health', price: 120 },
  armor: { id: 'armor', name: 'Body armor', desc: '+100 armor', price: 400 },
};

/** Everything one character carries. Serialized into the save game. */
export class Arsenal {
  owned = new Set<WeaponId>(['fists']);
  mag: Partial<Record<WeaponId, number>> = {};
  reserve: Partial<Record<WeaponId, number>> = {};
  current: WeaponId = 'fists';
  items: Record<ItemId, number> = { snack: 0, energy: 0, medkit: 0, armor: 0 };
  armor = 0;
  reloadT = 0;
  cooldown = 0;

  get def() {
    return WEAPONS[this.current];
  }

  give(id: WeaponId, mags = 3) {
    const d = WEAPONS[id];
    if (!this.owned.has(id)) {
      this.owned.add(id);
      this.mag[id] = d.mag;
      mags -= 1;
    }
    this.reserve[id] = (this.reserve[id] ?? 0) + d.mag * mags;
  }

  /** Cycle to the next/previous owned weapon. */
  cycle(dir: number) {
    const owned = WEAPON_ORDER.filter((w) => this.owned.has(w));
    const i = owned.indexOf(this.current);
    this.current = owned[(i + dir + owned.length) % owned.length];
    this.reloadT = 0;
  }

  select(id: WeaponId) {
    if (this.owned.has(id)) {
      this.current = id;
      this.reloadT = 0;
    }
  }

  startReload() {
    const d = this.def;
    if (d.mag === 0 || this.reloadT > 0) return false;
    if ((this.mag[d.id] ?? 0) >= d.mag || (this.reserve[d.id] ?? 0) <= 0) return false;
    this.reloadT = d.reload;
    return true;
  }

  update(dt: number) {
    this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.reloadT > 0) {
      this.reloadT -= dt;
      if (this.reloadT <= 0) {
        const d = this.def;
        const need = d.mag - (this.mag[d.id] ?? 0);
        const take = Math.min(need, this.reserve[d.id] ?? 0);
        this.mag[d.id] = (this.mag[d.id] ?? 0) + take;
        this.reserve[d.id] = (this.reserve[d.id] ?? 0) - take;
      }
    }
  }

  /** Try to fire; returns false if empty / cooling down / reloading. */
  tryFire() {
    const d = this.def;
    if (this.cooldown > 0 || this.reloadT > 0) return false;
    if (d.mag > 0) {
      if ((this.mag[d.id] ?? 0) <= 0) {
        this.startReload();
        return false;
      }
      this.mag[d.id] = (this.mag[d.id] ?? 0) - 1;
    }
    this.cooldown = d.interval;
    return true;
  }

  get ammoText() {
    const d = this.def;
    if (d.mag === 0) return '';
    return `${this.mag[d.id] ?? 0} / ${this.reserve[d.id] ?? 0}${this.reloadT > 0 ? ' · reloading' : ''}`;
  }

  toJSON() {
    return { owned: [...this.owned], mag: this.mag, reserve: this.reserve, current: this.current, items: this.items, armor: this.armor };
  }

  static from(o: unknown) {
    const a = new Arsenal();
    if (o && typeof o === 'object') {
      const j = o as ReturnType<Arsenal['toJSON']>;
      for (const w of j.owned ?? []) if (w in WEAPONS) a.owned.add(w as WeaponId);
      Object.assign(a.mag, j.mag ?? {});
      Object.assign(a.reserve, j.reserve ?? {});
      Object.assign(a.items, j.items ?? {});
      a.armor = Number(j.armor) || 0;
      if (j.current && a.owned.has(j.current as WeaponId)) a.current = j.current as WeaponId;
    }
    return a;
  }
}

const gunMat = new THREE.MeshStandardMaterial({ color: '#2b2d31', metalness: 0.7, roughness: 0.35 });
const gripMat = new THREE.MeshStandardMaterial({ color: '#4a3b2c', roughness: 0.8 });

/** Small gun mesh held in the right hand, barrel along +X (forward when the arm is raised). */
export function createGunModel(id: WeaponId) {
  const g = new THREE.Group();
  if (id === 'fists') return g;
  const box = (w: number, h: number, d: number, x: number, y: number, m = gunMat) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    b.position.set(x, y, 0);
    b.castShadow = true;
    g.add(b);
  };
  // the hand is at the end of a raised arm pointing down its local -Y; guns point along -Y here
  if (id === 'pistol') {
    box(0.04, 0.2, 0.04, 0, -0.08);
    box(0.08, 0.04, 0.035, 0.03, 0.0, gripMat);
  } else if (id === 'smg') {
    box(0.05, 0.32, 0.05, 0, -0.12);
    box(0.1, 0.04, 0.04, 0.04, 0.0, gripMat);
    box(0.08, 0.04, 0.03, 0.05, -0.12);
  } else if (id === 'shotgun') {
    box(0.05, 0.6, 0.05, 0, -0.2);
    box(0.06, 0.2, 0.06, 0.02, 0.12, gripMat);
    box(0.06, 0.18, 0.055, -0.01, -0.3, gripMat);
  } else {
    box(0.05, 0.7, 0.05, 0, -0.22);
    box(0.07, 0.22, 0.06, 0.03, 0.14, gunMat);
    box(0.12, 0.04, 0.035, 0.07, -0.05);
    box(0.05, 0.12, 0.03, 0.04, 0.03, gripMat);
  }
  return g;
}
