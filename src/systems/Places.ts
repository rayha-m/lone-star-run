import * as THREE from 'three';
import { Group, groups, RAPIER, type Physics } from '../physics/Physics';
import { createBeacon, createPersonModel, type CarStyle, type PersonModel } from '../render/Models';
import { flat, glow } from '../render/Materials';
import type { CityData, Vec2 } from '../world/CityData';
import { pointInPolygon } from '../world/CityData';
import type { RoadGraph } from '../world/RoadGraph';
import type { Player } from '../entities/Player';
import type { Vehicle } from '../entities/Vehicle';
import type { Input } from '../core/Input';
import { rng } from '../core/math';
import { makeLabel } from './Missions';

export type PlaceKind = 'store' | 'bar' | 'gym' | 'house' | 'guns' | 'clothes' | 'barber';

export interface PlayerStats {
  fitness: number; // 0..1 — gym treadmill: more stamina
  strength: number; // 0..1 — gym bench: bigger build, take less damage on foot
  stamina: number; // 0..1 current
  drunk: number; // 0..1
}

/** Everything Places needs from the game. */
export interface PlacesHost {
  scene: THREE.Scene;
  physics: Physics;
  graph: RoadGraph;
  city: CityData;
  player: Player;
  input: Input;
  stats: PlayerStats;
  getCash(): number;
  addCash(n: number): void;
  banner(t: string, s?: string, c?: string): void;
  raiseWanted(level: number): void;
  stars(): number;
  copsCanSee(): boolean;
  clearWanted(): void;
  getTime(): number;
  setTime(t: number): void;
  save(): void;
  fade(seconds: number): void;
  spawnCar(style: CarStyle, x: number, z: number, yaw: number): Vehicle;
  /** Open a shop menu (gun counter, clothes rack, barber chair, store counter, wardrobe). */
  openShop(kind: 'guns' | 'clothes' | 'barber' | 'store' | 'wardrobe'): void;
  removeVehicle(v: Vehicle): void;
}

interface Spot {
  kind: string;
  x: number;
  z: number;
  r: number;
}

interface Interior {
  group: THREE.Group;
  lights: THREE.PointLight[];
  spots: Spot[];
  spawn: { x: number; z: number; yaw: number };
  clerk?: PersonModel;
  camera?: THREE.Object3D;
  name: string;
}

export interface Door {
  id: string;
  kind: PlaceKind;
  name: string;
  x: number; // where the player stands to use the door
  z: number;
  yaw: number; // facing out of the building
  price: number;
  owned: boolean;
  robbedUntil: number; // game-time (days) when the register is full again
  cameraBroken: boolean;
  alarm: number; // stars to add on leaving (robbery / shoplifting)
  interior: Interior;
  garage?: { x: number; z: number; yaw: number };
  sign: THREE.Object3D;
  label: THREE.Sprite;
}

export interface PitStop {
  x: number;
  z: number;
  yaw: number;
}

const ICON: Record<PlaceKind, string> = { store: 'S', bar: 'B', gym: 'G', house: 'H', guns: 'A', clothes: 'C', barber: 'Y' };
const COLOR: Record<PlaceKind, string> = { store: '#2ecc71', bar: '#e056fd', gym: '#ff7f50', house: '#f6e58d', guns: '#e74c3c', clothes: '#00cec9', barber: '#fab1a0' };
const NAMES: Record<PlaceKind, string[]> = {
  store: ['Lone Star 24/7', 'Quik Stop', 'Bluebonnet Mart', 'Armadillo Express'],
  bar: ['The Rusty Spur', 'Neon Coyote', 'Red River Saloon'],
  gym: ['Iron Longhorn Gym', 'Barton Fitness'],
  house: ['Condo on 6th', 'Bungalow on 1st', 'Loft by the Lake'],
  guns: ['Lone Star Arms', 'Hill Country Guns'],
  clothes: ['SoCo Threads', 'Barton Boutique'],
  barber: ['Rainey St Barbers'],
};
const BLURB: Record<PlaceKind, string> = {
  store: 'Snacks · drinks · register', bar: 'Drinks · pool', gym: 'Train stamina & strength', house: '',
  guns: 'Weapons · ammo · armor', clothes: 'New outfits', barber: 'Haircuts & color',
};
const PRICES = [1500, 2500, 4000];

/**
 * Enterable buildings (store, bar, gym, houses) and Pit Stop garages.
 * Interiors are small rooms built far outside the map; going through a door
 * teleports the player there, like the classic GTA games.
 */
export class Places {
  doors: Door[] = [];
  pitStops: PitStop[] = [];
  private pitLabels: THREE.Sprite[] = [];
  inside: Door | null = null;
  private holdT = 0;
  private pool: { el: HTMLElement; bar: HTMLElement; t: number; active: boolean; door: Door } | null = null;
  private storedCar: { house: string; style: CarStyle } | null = null;
  private garageCar: Vehicle | null = null;
  private pitCooldown = 0;
  private interiorIndex = 0;
  private t = 0;
  private shirts = ['#2e86de', '#e74c3c', '#2d3436', '#f1c40f', '#8e44ad', '#ecf0f1'];
  private shirtIdx = 0;

  constructor(private h: PlacesHost, saved?: { owned?: string[]; storedCar?: { house: string; style: CarStyle } | null; shirt?: number }) {
    this.placeDoors();
    this.placePitStops();
    for (const id of saved?.owned ?? []) {
      const d = this.doors.find((x) => x.id === id);
      if (d) this.setOwned(d);
    }
    this.storedCar = saved?.storedCar ?? null;
    if (saved?.shirt !== undefined) this.setShirt(saved.shirt);
  }

  get saveData() {
    return { owned: this.doors.filter((d) => d.owned).map((d) => d.id), storedCar: this.storedCar, shirt: this.shirtIdx };
  }

  /** Where the outside world should "be" while the player is inside (for traffic, peds, map). */
  get focus(): THREE.Vector3 | null {
    return this.inside ? new THREE.Vector3(this.inside.x, 0, this.inside.z) : null;
  }

  // ---------------------------------------------------------------------------
  //  Placement
  // ---------------------------------------------------------------------------
  private placeDoors() {
    const r = rng(2024);
    const city = this.h.city;
    type Cand = { b: (typeof city.buildings)[number]; x: number; z: number; yaw: number; dx: number; dz: number };
    const cands: Cand[] = [];
    for (const b of city.buildings) {
      if (b.height > 45) continue;
      const fp = b.footprint;
      let best: Cand | null = null;
      let bestD = Infinity;
      for (let i = 0; i < fp.length; i++) {
        const [x0, z0] = fp[i], [x1, z1] = fp[(i + 1) % fp.length];
        const len = Math.hypot(x1 - x0, z1 - z0);
        if (len < 6) continue;
        const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
        let nx = -(z1 - z0) / len, nz = (x1 - x0) / len;
        if (pointInPolygon(mx + nx * 0.5, mz + nz * 0.5, fp as Vec2[])) {
          nx = -nx;
          nz = -nz;
        }
        const { edge, dist } = this.h.graph.nearestEdge(mx + nx * 2, mz + nz * 2);
        const gap = dist - edge.width / 2;
        if (gap < bestD) {
          bestD = gap;
          best = { b, x: mx + nx * 1.4, z: mz + nz * 1.4, yaw: Math.atan2(-nz, nx), dx: nx, dz: nz };
        }
      }
      if (best && bestD < 16 && bestD > 2) cands.push(best);
    }
    // shuffle deterministically, then pick spread-out buildings per kind
    for (let i = cands.length - 1; i > 0; i--) {
      const j = Math.floor(r.next() * (i + 1));
      [cands[i], cands[j]] = [cands[j], cands[i]];
    }
    const pois = Object.values(city.pois);
    const taken: Cand[] = [];
    const want: [PlaceKind, number][] = [['store', 4], ['guns', 2], ['clothes', 2], ['bar', 3], ['gym', 2], ['barber', 1], ['house', 3]];
    for (const [kind, n] of want) {
      let count = 0;
      for (const c of cands) {
        if (count >= n) break;
        if (taken.includes(c)) continue;
        if (taken.some((t) => Math.hypot(t.x - c.x, t.z - c.z) < 45)) continue;
        if (pois.some((p) => Math.hypot(p.x - c.x, p.z - c.z) < 20)) continue;
        const sameKind = this.doors.filter((d) => d.kind === kind);
        if (sameKind.some((d) => Math.hypot(d.x - c.x, d.z - c.z) < 140)) continue;
        if (kind === 'house' && c.b.height > 22) continue;
        taken.push(c);
        this.addDoor(kind, count, c);
        count++;
      }
    }
  }

  private addDoor(kind: PlaceKind, i: number, c: { x: number; z: number; yaw: number; dx: number; dz: number }) {
    const name = NAMES[kind][i % NAMES[kind].length];
    const interior = this.buildInterior(kind, name);
    // door + sign on the facade
    const sign = new THREE.Group();
    const fx = c.x - c.dx * 1.35, fz = c.z - c.dz * 1.35;
    sign.position.set(fx, 0, fz);
    sign.rotation.y = c.yaw + Math.PI / 2;
    const door = new THREE.Mesh(new THREE.BoxGeometry(2.2, 3, 0.25), flat('#3d2b1f'));
    door.position.y = 1.5;
    const frame = new THREE.Mesh(new THREE.BoxGeometry(2.6, 3.3, 0.18), glow(COLOR[kind], 0.6));
    frame.position.set(0, 1.6, -0.06);
    const board = new THREE.Mesh(new THREE.BoxGeometry(4.5, 1.1, 0.2), new THREE.MeshStandardMaterial({ map: signTexture(kind === 'house' ? 'FOR SALE' : name.toUpperCase(), COLOR[kind]) }));
    board.position.set(0, 4, 0.05);
    sign.add(frame, door, board);
    this.h.scene.add(sign);
    const label = makeLabel(name, kind === 'house' ? `For sale · $${PRICES[i % 3].toLocaleString()}` : BLURB[kind], COLOR[kind]);
    label.scale.set(0.15, 0.0375, 1);
    label.position.set(c.x, 5.8, c.z);
    this.h.scene.add(label);
    const d: Door = {
      id: `${kind}-${i}`, kind, name, x: c.x, z: c.z, yaw: c.yaw, price: kind === 'house' ? PRICES[i % 3] : 0,
      owned: false, robbedUntil: 0, cameraBroken: false, alarm: 0, interior, sign, label,
    };
    if (kind === 'house') {
      // garage spot: on the street side, 6 m along the facade from the door
      const px = -c.dz, pz = c.dx;
      d.garage = { x: c.x + px * 6 + c.dx * 2.5, z: c.z + pz * 6 + c.dz * 2.5, yaw: Math.atan2(-pz, px) };
    }
    this.doors.push(d);
  }

  private setOwned(d: Door) {
    d.owned = true;
    const board = d.sign.children[2] as THREE.Mesh;
    (board.material as THREE.MeshStandardMaterial).map = signTexture('HOME', COLOR.house);
    const fresh = makeLabel(d.name, 'Your house · sleep & save', COLOR.house);
    d.label.material = fresh.material;
    if (d.garage) {
      const pad = createBeacon('#f6e58d', 2.6);
      pad.position.set(d.garage.x, 0.05, d.garage.z);
      pad.children[1].visible = false;
      this.h.scene.add(pad);
    }
  }

  private placePitStops() {
    const fr: [number, number][] = [[0.2, 0.45], [0.7, 0.25], [0.55, 0.92]];
    for (const [fx, fz] of fr) {
      const s = this.h.graph.sidewalkAt(fx, fz);
      // from the sidewalk back to the road centerline (right-hand vector is (sin, cos) of rot)
      const back = s.width / 2 + 1.6;
      const p = { x: s.x - Math.sin(s.rot) * back, z: s.z - Math.cos(s.rot) * back, yaw: s.rot, half: s.width / 2 + 1.5 };
      if (this.pitStops.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 100)) continue;
      const nodeD = this.h.graph.nearestNode(p.x, p.z);
      if (Math.hypot(nodeD.x - p.x, nodeD.z - p.z) < 14) continue; // not inside an intersection
      this.pitStops.push(p);
      this.buildPitStop(p);
    }
  }

  private buildPitStop(p: PitStop & { half: number }) {
    const g = new THREE.Group();
    g.position.set(p.x, 0, p.z);
    g.rotation.y = p.yaw;
    const m = flat('#27ae60');
    for (const s of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.6, 6, 0.6), m);
      post.position.set(0, 3, s * p.half);
      post.castShadow = true;
      g.add(post);
    }
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, p.half * 2 + 0.6), new THREE.MeshStandardMaterial({ map: signTexture('PIT STOP · REPAIR & RESPRAY', '#27ae60') }));
    roof.position.y = 6.4;
    g.add(roof);
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(8, p.half * 2 - 2), new THREE.MeshBasicMaterial({ color: '#27ae60', transparent: true, opacity: 0.3, depthWrite: false }));
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = 0.1;
    g.add(pad);
    this.h.scene.add(g);
    for (const s of [-1, 1]) {
      const wx = p.x + Math.sin(p.yaw) * s * p.half, wz = p.z + Math.cos(p.yaw) * s * p.half;
      // a post that lands on another street stays visual-only so it never blocks traffic
      const near = this.h.graph.nearestEdge(wx, wz);
      if (near.dist < near.edge.width / 2 + 0.6) continue;
      this.h.physics.world.createCollider(RAPIER.ColliderDesc.cuboid(0.3, 3, 0.3).setTranslation(wx, 3, wz).setCollisionGroups(groups(Group.STATIC, 0xffff)));
    }
    const label = makeLabel('Pit Stop', '$100 · repair + lose the cops', '#27ae60');
    label.scale.set(0.15, 0.0375, 1);
    label.position.set(p.x, 8.5, p.z);
    this.h.scene.add(label);
    this.pitLabels.push(label);
  }

  // ---------------------------------------------------------------------------
  //  Interiors
  // ---------------------------------------------------------------------------
  private buildInterior(kind: PlaceKind, name: string): Interior {
    const origin = new THREE.Vector3(6000 + this.interiorIndex * 70, 0, 6000);
    this.interiorIndex++;
    const group = new THREE.Group();
    group.position.copy(origin);
    group.visible = false;
    this.h.scene.add(group);
    const body = this.h.physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(origin.x, 0, origin.z));
    const solid = (w: number, hgt: number, d: number, x: number, y: number, z: number) =>
      this.h.physics.world.createCollider(
        RAPIER.ColliderDesc.cuboid(w / 2, hgt / 2, d / 2).setTranslation(x, y, z).setCollisionGroups(groups(Group.STATIC, 0xffff)),
        body,
      );
    const box = (w: number, hgt: number, d: number, color: string, x: number, y: number, z: number, collide = true, mat?: THREE.Material) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, hgt, d), mat ?? flat(color));
      m.position.set(x, y + hgt / 2, z);
      m.receiveShadow = true;
      group.add(m);
      if (collide) solid(w, hgt, d, x, y + hgt / 2, z);
      return m;
    };
    const W = kind === 'store' || kind === 'barber' ? 14 : 16, D = kind === 'store' || kind === 'barber' ? 10 : 12, H = 3.6;
    const palette: Record<PlaceKind, [string, string]> = {
      store: ['#d5d8dc', '#f7f1e3'], bar: ['#4a2c2a', '#2c1e1e'], gym: ['#7f8c8d', '#dfe4ea'], house: ['#c8a27c', '#f5efe6'],
      guns: ['#5d4037', '#d7ccc8'], clothes: ['#eceff1', '#fdfdfd'], barber: ['#263238', '#eceff1'],
    };
    const [floorC, wallC] = palette[kind];
    box(W, 0.2, D, floorC, 0, -0.2, 0);
    box(W, 0.2, D, '#f0f0f0', 0, H, 0);
    box(W, H, 0.3, wallC, 0, 0, -D / 2);
    box(0.3, H, D, wallC, -W / 2, 0, 0);
    box(0.3, H, D, wallC, W / 2, 0, 0);
    // front wall with the exit door
    box(W / 2 - 1.2, H, 0.3, wallC, -(W / 4 + 0.6), 0, D / 2);
    box(W / 2 - 1.2, H, 0.3, wallC, W / 4 + 0.6, 0, D / 2);
    box(2.4, 0.8, 0.3, wallC, 0, H - 0.8, D / 2);
    // closed door: solid, so neither the player nor the camera can slip outside the room
    box(2.4, H - 0.8, 0.3, '#3d2b1f', 0, 0, D / 2);
    box(2.6, 0.12, 0.12, COLOR[kind], 0, 2.85, D / 2 - 0.1, false, glow(COLOR[kind], 1));
    const spots: Spot[] = [{ kind: 'exit', x: 0, z: D / 2 - 0.9, r: 1.4 }];
    let clerk: PersonModel | undefined;
    let cam: THREE.Object3D | undefined;
    const person = (shirt: string, x: number, z: number, yaw: number) => {
      const p = createPersonModel(shirt, '#2d3436', '#c68642', '#2b1d14');
      p.root.position.set(x, 0, z);
      p.root.rotation.y = yaw;
      group.add(p.root);
      return p;
    };

    if (kind === 'store') {
      box(5, 1.1, 1, '#8e44ad', -2, 0, -D / 2 + 2.2); // counter
      box(0.6, 0.35, 0.5, '#2d3436', -1, 1.1, -D / 2 + 2.2, false); // register
      clerk = person('#e74c3c', -2, -D / 2 + 1.1, -Math.PI / 2);
      const items = ['#e74c3c', '#f1c40f', '#3498db', '#2ecc71', '#e67e22', '#9b59b6'];
      for (const sx of [-3, 1.5]) {
        box(3.6, 1.8, 0.9, '#bdc3c7', sx + 1.5, 0, 1.2);
        for (let k = 0; k < 10; k++) box(0.3, 0.35, 0.3, items[k % 6], sx + 0.1 + (k % 5) * 0.7, 0.7 + Math.floor(k / 5) * 0.6, 1.2 + (k % 2 ? 0.25 : -0.25), false);
      }
      box(0.9, 2.2, 5, '#dfe6e9', -W / 2 + 0.6, 0, 0, true, new THREE.MeshStandardMaterial({ color: '#a8e6ff', emissive: '#a8e6ff', emissiveIntensity: 0.25 }));
      cam = box(0.4, 0.3, 0.5, '#2d3436', W / 2 - 0.5, H - 0.6, -D / 2 + 0.5, false);
      spots.push(
        { kind: 'snack', x: -3, z: -D / 2 + 3.2, r: 1.3 },
        { kind: 'register', x: -0.6, z: -D / 2 + 3.2, r: 1.2 },
        { kind: 'drink', x: -W / 2 + 1.8, z: 0, r: 1.5 },
        { kind: 'shelf', x: 2.5, z: 2.2, r: 1.3 },
        { kind: 'camera', x: W / 2 - 1.4, z: -D / 2 + 1.4, r: 1.6 },
      );
    } else if (kind === 'guns') {
      box(8, 1.1, 1, '#4e342e', 0, 0, -D / 2 + 2.4);
      box(12, 2.6, 0.3, '#3e2723', 0, 0.4, -D / 2 + 0.3); // pegboard
      for (let k = 0; k < 7; k++) box(1.1, 0.12, 0.12, '#2b2d31', -5 + k * 1.6, 1.4 + (k % 2) * 0.7, -D / 2 + 0.5, false);
      box(1.4, 1.4, 0.05, '#ecf0f1', W / 2 - 0.2, 1, 0, false); // target poster
      clerk = person('#556b2f', 0, -D / 2 + 1.3, -Math.PI / 2);
      spots.push({ kind: 'gunshop', x: 0, z: -D / 2 + 3.5, r: 2 });
    } else if (kind === 'clothes') {
      const cols = ['#e74c3c', '#3498db', '#f1c40f', '#2ecc71', '#9b59b6', '#bf5700', '#2d3436', '#ecf0f1'];
      for (const rz of [-1.5, 1.5]) {
        box(5, 0.06, 0.06, '#bdc3c7', -2, 1.6, rz, false);
        for (let k = 0; k < 8; k++) box(0.45, 0.7, 0.08, cols[k], -4.3 + k * 0.62, 0.9, rz, false);
      }
      box(0.1, 2.2, 1.4, '#dfe6e9', W / 2 - 0.3, 0, -1, true, new THREE.MeshStandardMaterial({ color: '#dfe6e9', metalness: 0.9, roughness: 0.1 }));
      clerk = person('#00cec9', 4, -D / 2 + 1.5, -Math.PI / 2);
      spots.push({ kind: 'clothes', x: -2, z: 0, r: 2.2 });
    } else if (kind === 'barber') {
      for (const cx of [-3, 0, 3]) {
        box(0.8, 0.5, 0.8, '#b71c1c', cx, 0, -D / 2 + 2);
        box(0.8, 0.8, 0.15, '#b71c1c', cx, 0.5, -D / 2 + 1.65);
      }
      box(10, 1.6, 0.05, '#dfe6e9', 0, 0.9, -D / 2 + 0.2, false, new THREE.MeshStandardMaterial({ color: '#dfe6e9', metalness: 0.9, roughness: 0.1 }));
      clerk = person('#ecf0f1', 1.2, -D / 2 + 2.6, Math.PI);
      spots.push({ kind: 'barber', x: 0, z: -D / 2 + 3, r: 1.8 });
    } else if (kind === 'bar') {
      box(9, 1.15, 1, '#6d4c41', -1.5, 0, -D / 2 + 2.4);
      box(9, 2.4, 0.4, '#3e2723', -1.5, 0.3, -D / 2 + 0.4);
      const bottles = ['#16a085', '#c0392b', '#f39c12', '#8e44ad', '#ecf0f1'];
      for (let k = 0; k < 14; k++) box(0.18, 0.4, 0.18, bottles[k % 5], -5.6 + k * 0.6, 1.3 + (k % 2) * 0.7, -D / 2 + 0.7, false, glow(bottles[k % 5], 0.3));
      for (let k = 0; k < 5; k++) box(0.5, 0.75, 0.5, '#8d6e63', -5 + k * 1.8, 0, -D / 2 + 3.4);
      clerk = person('#2d3436', -1.5, -D / 2 + 1.4, -Math.PI / 2);
      box(4.2, 0.85, 2.3, '#1e8449', 3.5, 0, 1.2); // pool table
      box(4.4, 0.1, 2.5, '#5d4037', 3.5, 0.85, 1.2, false);
      box(1, 1.7, 0.7, '#6c3483', -W / 2 + 0.8, 0, 3.5, true, glow('#e056fd', 0.6)); // jukebox
      box(W - 1, 0.08, 0.08, '#ff4fd8', 0, H - 0.3, -D / 2 + 0.3, false, glow('#ff4fd8', 2.5)); // neon
      spots.push(
        { kind: 'beer', x: -1.5, z: -D / 2 + 3.6, r: 1.6 },
        { kind: 'pool', x: 3.5, z: 3.1, r: 1.5 },
        { kind: 'jukebox', x: -W / 2 + 1.9, z: 3.5, r: 1.3 },
      );
    } else if (kind === 'gym') {
      for (const tx of [-5, -2.5]) {
        box(0.9, 0.3, 2.2, '#2d3436', tx, 0, -D / 2 + 2.5);
        box(0.9, 1.2, 0.15, '#2d3436', tx, 0.3, -D / 2 + 1.5);
      }
      for (const bx of [2.5, 5]) {
        box(0.6, 0.5, 2, '#c0392b', bx, 0, -1);
        box(2, 0.08, 0.08, '#bdc3c7', bx, 1.25, -1.9, false);
      }
      box(W - 2, 2.4, 0.05, '#dfe6e9', 0, 0.4, -D / 2 + 0.2, false, new THREE.MeshStandardMaterial({ color: '#dfe6e9', metalness: 0.9, roughness: 0.1 }));
      clerk = person('#ff7f50', 5.5, 3.5, Math.PI);
      spots.push(
        { kind: 'treadmill', x: -3.75, z: -D / 2 + 2.6, r: 1.8 },
        { kind: 'bench', x: 3.75, z: -1, r: 1.9 },
      );
    } else {
      box(2.2, 0.6, 3, '#2980b9', -W / 2 + 1.6, 0, -D / 2 + 2); // bed
      box(2.2, 0.2, 0.8, '#ecf0f1', -W / 2 + 1.6, 0.6, -D / 2 + 1, false);
      box(3, 0.8, 1, '#7f8c8d', 2, 0, 1.5); // couch
      box(2.4, 1.4, 0.2, '#111', 2, 0.8, -D / 2 + 0.4, false, new THREE.MeshStandardMaterial({ color: '#111', emissive: '#3b6cff', emissiveIntensity: 0.4 }));
      box(4, 1, 0.8, '#bdc3c7', W / 2 - 2.4, 0, 3.2); // kitchen
      box(0.9, 2, 0.8, '#ecf0f1', W / 2 - 0.7, 0, 1.6); // fridge
      box(1.6, 2.2, 0.7, '#6d4c41', -W / 2 + 0.6, 0, 2.5); // wardrobe
      box(4, 0.02, 3, '#c0392b', 2, 0, -1, false);
      spots.push(
        { kind: 'bed', x: -W / 2 + 3.2, z: -D / 2 + 2, r: 1.6 },
        { kind: 'tv', x: 2, z: 0.2, r: 1.4 },
        { kind: 'fridge', x: W / 2 - 1.9, z: 1.6, r: 1.3 },
        { kind: 'wardrobe', x: -W / 2 + 1.6, z: 2.5, r: 1.4 },
      );
    }
    const lights: THREE.PointLight[] = [];
    for (const lx of [-W / 4, W / 4]) {
      const l = new THREE.PointLight(kind === 'bar' ? '#ffb38a' : '#fff4e0', kind === 'bar' ? 20 : 14, 22, 1.5);
      l.position.set(lx, H - 0.4, 0);
      group.add(l);
      lights.push(l);
    }
    // spots are stored in world space
    for (const s of spots) {
      s.x += origin.x;
      s.z += origin.z;
    }
    return { group, lights, spots, spawn: { x: origin.x, z: origin.z + D / 2 - 2, yaw: Math.PI / 2 }, clerk, camera: cam, name };
  }

  // ---------------------------------------------------------------------------
  //  Update / interaction
  // ---------------------------------------------------------------------------
  /** Returns a prompt to show. Handles F (doors) itself; returns consumed=true if it used F. */
  update(dt: number, vehicle: Vehicle | null): { prompt: string; consumedF: boolean } {
    this.t += dt;
    this.pitCooldown = Math.max(0, this.pitCooldown - dt);
    const inp = this.h.input;
    const pf = inp.wasPressed('KeyF') || inp.wasPressed('Enter');
    const pe = inp.wasPressed('KeyE');
    const p = this.h.player.position;
    const s = this.h.stats;
    const day = this.h.getTime();

    if (this.pool) return { prompt: this.updatePool(dt, pe), consumedF: false };

    // ------------------------------------------------ inside a building
    if (this.inside) {
      const d = this.inside;
      const it = d.interior;
      const spot = it.spots.find((sp) => Math.hypot(sp.x - p.x, sp.z - p.z) < sp.r);
      const holding = inp.isDown('KeyE') || inp.isDown('KeyG');
      if (!spot) {
        this.holdT = 0;
        if (it.clerk) it.clerk.armL.rotation.x = it.clerk.armR.rotation.x = 0;
        return { prompt: '', consumedF: false };
      }
      if (spot.kind === 'exit') {
        if (pf) {
          this.exit();
          return { prompt: '', consumedF: true };
        }
        return { prompt: 'F — Leave', consumedF: false };
      }
      const cash = this.h.getCash();
      const buy = (cost: number, fn: () => void, msg: string) => {
        if (cash < cost) return this.h.banner('Not enough cash', `Need $${cost}`, '#ff6b6b');
        this.h.addCash(-cost);
        fn();
        this.h.banner(msg, `-$${cost}`, COLOR[d.kind]);
      };
      switch (spot.kind) {
        case 'snack':
        case 'drink':
          if (pe) this.h.openShop('store');
          return { prompt: 'E — Shop (snacks, drinks, first aid)', consumedF: false };
        case 'gunshop':
          if (pe) this.h.openShop('guns');
          return { prompt: 'E — Browse weapons, ammo and armor', consumedF: false };
        case 'clothes':
          if (pe) this.h.openShop('clothes');
          return { prompt: 'E — Try on clothes', consumedF: false };
        case 'barber':
          if (pe) this.h.openShop('barber');
          return { prompt: 'E — Get a haircut', consumedF: false };
        case 'shelf':
          if (pe) {
            this.h.player.health = Math.min(100, this.h.player.health + 10);
            if (Math.random() < (d.cameraBroken ? 0.2 : 0.5)) {
              d.alarm = Math.max(d.alarm, 1);
              this.h.banner('The clerk saw you!', 'Cops are on the way', '#ff6b6b');
            } else this.h.banner('Pocketed a candy bar', 'Nobody noticed', '#aaa');
          }
          return { prompt: 'E — Shoplift a snack (risky)', consumedF: false };
        case 'camera':
          if (d.cameraBroken) return { prompt: 'Camera smashed: no footage', consumedF: false };
          if (pe) {
            d.cameraBroken = true;
            if (it.camera) it.camera.rotation.z = 1.2;
            this.h.banner('Camera smashed', 'No footage of you', '#aaa');
          }
          return { prompt: 'E — Smash the security camera', consumedF: false };
        case 'register': {
          if (d.robbedUntil > day) return { prompt: 'The register is empty. Come back tomorrow.', consumedF: false };
          if (inp.isDown('KeyG')) {
            this.holdT += dt;
            if (it.clerk) it.clerk.armL.rotation.x = it.clerk.armR.rotation.x = -2.8;
            if (this.holdT >= 2.5) {
              const take = 150 + Math.round(Math.random() * 300);
              this.h.addCash(take);
              d.robbedUntil = day + 1;
              d.alarm = d.cameraBroken ? 1 : 2;
              this.holdT = 0;
              this.h.banner(`+$${take}`, d.cameraBroken ? 'Clean getaway… almost' : 'The camera got your face!', '#7ee787');
            }
            return { prompt: `Emptying the register… ${Math.round((this.holdT / 2.5) * 100)}%`, consumedF: false };
          }
          this.holdT = 0;
          return { prompt: `Hold G — Rob the register${d.cameraBroken ? '' : ' (camera is watching)'}`, consumedF: false };
        }
        case 'beer':
          if (pe) buy(8, () => (s.drunk = Math.min(1, s.drunk + 0.28)), 'Cold one');
          return { prompt: 'E — Buy a beer ($8)', consumedF: false };
        case 'jukebox':
          if (pe) this.h.banner('Now playing', ['Texas Flood', 'Honky Tonk Nights', 'Austin City Limits Live'][Math.floor(Math.random() * 3)], '#e056fd');
          return { prompt: 'E — Pick a song', consumedF: false };
        case 'pool':
          if (pe) {
            if (cash < 20) this.h.banner('Not enough cash', 'Need $20', '#ff6b6b');
            else this.startPool(d);
          }
          return { prompt: 'E — Play pool ($20 bet)', consumedF: false };
        case 'treadmill':
        case 'bench': {
          const stat = spot.kind === 'treadmill' ? 'fitness' : 'strength';
          if (holding) {
            this.holdT += dt;
            s.stamina = Math.max(0, s.stamina - dt * 0.05);
            if (this.holdT > 2) {
              this.holdT = 0;
              if (s[stat] >= 1) this.h.banner('Maxed out', '', COLOR.gym);
              else {
                s[stat] = Math.min(1, s[stat] + 0.05);
                this.h.banner(stat === 'fitness' ? 'Stamina up' : 'Strength up', `${Math.round(s[stat] * 100)}%`, COLOR.gym);
                this.h.save();
              }
            }
            this.h.player.model.root.position.y += Math.abs(Math.sin(this.t * 10)) * 0.05;
            return { prompt: `${spot.kind === 'treadmill' ? 'Running' : 'Lifting'}… ${stat} ${Math.round(s[stat] * 100)}%`, consumedF: false };
          }
          this.holdT = 0;
          return { prompt: `Hold E — ${spot.kind === 'treadmill' ? 'Run (stamina)' : 'Lift weights (strength)'} · ${Math.round(s[stat] * 100)}%`, consumedF: false };
        }
        case 'bed':
          if (pe) {
            const now = this.h.getTime();
            this.h.setTime(0.33);
            this.h.player.health = 100;
            s.drunk = 0;
            s.stamina = 1;
            this.h.fade(1.5);
            this.h.save();
            this.h.banner('Game saved', now > 0.33 && now < 0.8 ? 'Slept until morning' : 'Good morning, Austin', COLOR.house);
          }
          return { prompt: 'E — Sleep (save game, heal, skip to 8 AM)', consumedF: false };
        case 'tv':
          if (pe) this.h.banner('KXAN News', ['Traffic backed up on I-35. Again.', 'Bats spotted under Congress Bridge', 'Police chase downtown: suspect still at large'][Math.floor(Math.random() * 3)], '#74b9ff');
          return { prompt: 'E — Watch TV', consumedF: false };
        case 'fridge':
          if (pe) {
            this.h.player.health = 100;
            this.h.banner('Leftover brisket', 'Health full', COLOR.house);
          }
          return { prompt: 'E — Eat from the fridge (heal)', consumedF: false };
        case 'wardrobe':
          if (pe) this.h.openShop('wardrobe');
          return { prompt: 'E — Change outfit (free)', consumedF: false };
      }
      return { prompt: '', consumedF: false };
    }

    // ------------------------------------------------ outside
    // pit stops
    if (vehicle) {
      for (const ps of this.pitStops) {
        if (Math.hypot(ps.x - p.x, ps.z - p.z) > 7) continue;
        if (this.pitCooldown > 0) return { prompt: '', consumedF: false };
        if (this.h.copsCanSee()) return { prompt: 'Pit Stop: the cops can see you!', consumedF: false };
        if (Math.abs(vehicle.speed) > 3) return { prompt: 'Pit Stop: stop the car to get serviced', consumedF: false };
        if (this.h.getCash() < 100) return { prompt: 'Pit Stop: you need $100', consumedF: false };
        this.h.addCash(-100);
        vehicle.health = 100;
        vehicle.onFire = 0;
        const hadStars = this.h.stars() > 0;
        this.h.clearWanted();
        this.recolor(vehicle);
        this.h.fade(1.2);
        this.pitCooldown = 8;
        this.h.banner('Pit Stop', hadStars ? 'Repaired + resprayed: cops lost you' : 'Good as new', '#27ae60');
        return { prompt: '', consumedF: false };
      }
      // garage
      for (const d of this.doors) {
        if (!d.owned || !d.garage) continue;
        if (Math.hypot(d.garage.x - p.x, d.garage.z - p.z) > 5) continue;
        if (Math.abs(vehicle.speed) > 2) return { prompt: 'Garage: stop to store this car', consumedF: false };
        if (pe) {
          this.storedCar = { house: d.id, style: { ...vehicle.style } };
          this.h.player.exitVehicle();
          this.h.removeVehicle(vehicle);
          this.garageCar = null;
          this.h.save();
          this.h.banner('Car stored', 'It will be here when you come back', COLOR.house);
        }
        return { prompt: 'E — Store this car in your garage', consumedF: false };
      }
      return { prompt: '', consumedF: false };
    }

    // stored car appears when you walk up to your house
    if (this.storedCar && !this.garageCar) {
      const d = this.doors.find((x) => x.id === this.storedCar!.house);
      if (d?.garage && Math.hypot(d.garage.x - p.x, d.garage.z - p.z) < 60) {
        this.garageCar = this.h.spawnCar(this.storedCar.style, d.garage.x, d.garage.z, d.garage.yaw);
        this.garageCar.tags.add('parked');
      }
    }

    // doors
    for (const d of this.doors) {
      if (Math.hypot(d.x - p.x, d.z - p.z) > 2.2) continue;
      if (d.kind === 'house' && !d.owned) {
        if (pe || pf) {
          if (this.h.getCash() < d.price) this.h.banner('Not enough cash', `This place costs $${d.price.toLocaleString()}`, '#ff6b6b');
          else {
            this.h.addCash(-d.price);
            this.setOwned(d);
            this.h.save();
            this.h.banner('Property purchased', d.name, COLOR.house);
          }
          return { prompt: '', consumedF: true };
        }
        return { prompt: `E — Buy ${d.name} ($${d.price.toLocaleString()})`, consumedF: false };
      }
      if (this.h.stars() > 0) return { prompt: 'Lose the cops before going inside', consumedF: false };
      if (pf || pe) {
        this.enter(d);
        return { prompt: '', consumedF: true };
      }
      return { prompt: `F — Enter ${d.name}`, consumedF: false };
    }
    return { prompt: '', consumedF: false };
  }

  private enter(d: Door) {
    this.inside = d;
    const it = d.interior;
    it.group.visible = true;
    this.h.fade(0.6);
    this.h.player.placeAt(it.spawn.x, 0.05, it.spawn.z);
    this.h.player.facing = it.spawn.yaw;
    d.alarm = 0;
  }

  exit() {
    const d = this.inside;
    if (!d) return;
    d.interior.group.visible = false;
    this.inside = null;
    this.holdT = 0;
    this.h.fade(0.6);
    this.h.player.placeAt(d.x + Math.cos(d.yaw) * 0.8, 0.1, d.z - Math.sin(d.yaw) * 0.8);
    this.h.player.facing = d.yaw;
    if (d.alarm > 0) {
      this.h.raiseWanted(d.alarm);
      this.h.banner('Alarm!', 'The store called the cops', '#ff6b6b');
      d.alarm = 0;
    }
    d.cameraBroken = false; // a new camera gets installed
  }

  private setShirt(i: number) {
    this.shirtIdx = ((i % this.shirts.length) + this.shirts.length) % this.shirts.length;
    const pl = this.h.player;
    pl.setAppearance({ ...pl.model.appearance, topColor: this.shirts[this.shirtIdx] });
  }

  private recolor(v: Vehicle) {
    const colors = ['#c0392b', '#2e86de', '#16a085', '#f1c40f', '#ecf0f1', '#2d3436', '#8e44ad'];
    const c = colors[Math.floor(Math.random() * colors.length)];
    v.style.color = c;
    v.model.paint.color.set(c);
  }

  // ---------------------------------------------------------------- pool mini-game
  private startPool(d: Door) {
    const el = document.createElement('div');
    el.className = 'pool';
    el.innerHTML = '<div class="pool-title">Line up your shot. Press E when the marker is in the green.</div><div class="pool-track"><div class="pool-zone"></div><div class="pool-mark"></div></div>';
    document.getElementById('ui')!.appendChild(el);
    this.pool = { el, bar: el.querySelector('.pool-mark') as HTMLElement, t: 0, active: true, door: d };
  }

  private updatePool(dt: number, pressed: boolean) {
    const pool = this.pool!;
    pool.t += dt;
    const x = (Math.sin(pool.t * 3.2) + 1) / 2; // 0..1
    pool.bar.style.left = `${x * 100}%`;
    if (pressed && pool.t > 0.2) {
      const win = Math.abs(x - 0.5) < 0.12;
      this.h.addCash(win ? 20 : -20);
      this.h.banner(win ? 'You sank the 8-ball!' : 'Scratched it', win ? '+$20' : '-$20', win ? '#7ee787' : '#ff6b6b');
      pool.el.remove();
      this.pool = null;
    }
    return '';
  }

  /** Lights only matter for the room you're in; signs' floating labels only show up close. */
  syncLights() {
    const p = this.h.player.position;
    for (const d of this.doors) {
      for (const l of d.interior.lights) l.visible = this.inside === d;
      d.label.visible = !this.inside && Math.hypot(d.x - p.x, d.z - p.z) < 60;
    }
    this.pitStops.forEach((ps, i) => (this.pitLabels[i].visible = !this.inside && Math.hypot(ps.x - p.x, ps.z - p.z) < 120));
  }

  /** Blips for the minimap. */
  get blips() {
    const out: { x: number; z: number; color: string; letter: string }[] = this.doors.map((d) => ({ x: d.x, z: d.z, color: COLOR[d.kind], letter: d.kind === 'house' && !d.owned ? '$' : ICON[d.kind] }));
    for (const p of this.pitStops) out.push({ x: p.x, z: p.z, color: '#27ae60', letter: 'P' });
    return out;
  }
}

function signTexture(text: string, color: string) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#15171c';
  g.fillRect(0, 0, 512, 128);
  g.strokeStyle = color;
  g.lineWidth = 8;
  g.strokeRect(6, 6, 500, 116);
  g.fillStyle = color;
  g.font = `bold ${text.length > 16 ? 40 : 60}px Trebuchet MS, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 256, 66);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
