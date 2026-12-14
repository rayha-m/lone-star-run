import * as THREE from 'three';
import { createBeacon } from '../render/Models';
import { dist, near, type Mission, type MissionContext } from './MissionBase';
import { createMissions } from './missionList';

export type { MissionContext } from './MissionBase';

/** Floating text label that stays the same size on screen and shows through walls. */
export function makeLabel(text: string, sub: string, color: string) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(10,12,16,0.78)';
  g.beginPath();
  g.roundRect(8, 14, 496, 100, 20);
  g.fill();
  g.fillStyle = color;
  g.fillRect(8, 14, 14, 100);
  g.font = 'bold 44px Trebuchet MS, sans-serif';
  g.fillStyle = '#fff';
  g.fillText(text, 38, 62);
  g.font = '28px Trebuchet MS, sans-serif';
  g.fillStyle = color;
  g.fillText(sub, 38, 100);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, sizeAttenuation: false, fog: false }));
  s.scale.set(0.22, 0.055, 1);
  s.renderOrder = 10;
  return s;
}

/**
 * Mission markers in the world, start/stop logic, pass/fail handling and
 * persistence of completed missions.
 */
export class MissionManager {
  readonly missions: Mission[];
  active: Mission | null = null;
  completed = new Set<string>();
  private markers = new Map<string, { beacon: THREE.Group; label: THREE.Sprite }>();
  private waypointBeacon: THREE.Group;
  private cooldown = 0;
  private t = 0;
  /** Missions whose marker the player is currently standing in (must leave before it re-triggers). */
  private inside = new Set<string>();
  /** Mission picked in the mission list for the GPS when idle. */
  tracked: string | null = null;

  constructor(scene: THREE.Scene, private ctx: MissionContext) {
    this.missions = createMissions(ctx);
    try {
      const saved = JSON.parse(localStorage.getItem('lsr.completed') ?? '[]');
      if (Array.isArray(saved)) saved.forEach((s) => this.completed.add(String(s)));
    } catch {
      /* storage unavailable */
    }
    for (const m of this.missions) {
      const beacon = createBeacon(m.color, 3.2);
      beacon.scale.set(1, 1.6, 1);
      beacon.position.set(m.start.x, 0.1, m.start.z);
      scene.add(beacon);
      const label = makeLabel(m.title, `${m.pay}${this.completed.has(m.id) ? '  ✓ done' : ''}`, m.color);
      label.position.set(m.start.x, 7, m.start.z);
      scene.add(label);
      this.markers.set(m.id, { beacon, label });
    }
    this.waypointBeacon = createBeacon('#ffd34d', 4.5);
    this.waypointBeacon.scale.set(1, 1.6, 1);
    this.waypointBeacon.visible = false;
    scene.add(this.waypointBeacon);
    // the player spawns standing still: don't auto-start anything they spawn inside
    const p = ctx.playerPos();
    for (const m of this.missions) if (near(p, m.start.x, m.start.z, 5)) this.inside.add(m.id);
  }

  /** Story-chained missions stay hidden until the previous one is done. */
  locked(m: Mission) {
    return !!m.requires && !this.completed.has(m.requires);
  }

  get byId() {
    return new Map(this.missions.map((m) => [m.id, m]));
  }

  /** Start markers visible to the player (for the minimap). */
  get startMarkers() {
    return this.active ? [] : this.missions.filter((m) => !this.locked(m)).map((m) => ({ x: m.start.x, z: m.start.z, color: m.color, done: this.completed.has(m.id), id: m.id }));
  }

  nearestStart(p: { x: number; z: number }) {
    if (this.active) return null;
    if (this.tracked) {
      const m = this.byId.get(this.tracked);
      if (m) return { m, d: dist(p, m.start.x, m.start.z) };
    }
    let best: { m: Mission; d: number } | null = null;
    for (const m of this.missions) {
      if (this.locked(m)) continue;
      const d = dist(p, m.start.x, m.start.z);
      // prefer missions not done yet
      const score = d + (this.completed.has(m.id) ? 600 : 0);
      if (!best || score < best.d + (this.completed.has(best.m.id) ? 600 : 0)) best = { m, d };
    }
    return best;
  }

  update(dt: number) {
    this.t += dt;
    const p = this.ctx.playerPos();
    for (const m of this.missions) {
      const mk = this.markers.get(m.id)!;
      const hidden = !!this.active || this.locked(m);
      mk.beacon.visible = !hidden;
      const d = dist(p, m.start.x, m.start.z);
      mk.label.visible = !hidden && d < 200;
      mk.beacon.rotation.y += dt * 0.8;
      mk.beacon.children[0].scale.y = 1 + Math.sin(this.t * 3) * 0.12;
      mk.label.position.y = 7 + Math.sin(this.t * 2 + m.start.x) * 0.3;
    }
    this.cooldown = Math.max(0, this.cooldown - dt);
    // start a mission when the player ENTERS its marker (not while standing in it)
    for (const m of this.missions) {
      const isIn = near(p, m.start.x, m.start.z, 4.5);
      if (isIn && !this.inside.has(m.id)) {
        this.inside.add(m.id);
        if (!this.active && this.cooldown <= 0 && !this.locked(m)) this.begin(m);
      } else if (!isIn && !near(p, m.start.x, m.start.z, 7)) this.inside.delete(m.id);
    }
    if (this.active) {
      const status = this.active.update(dt, this.ctx);
      const wp = this.active.waypoint;
      this.waypointBeacon.visible = !!wp;
      if (wp) {
        this.waypointBeacon.position.set(wp.x, 0.1, wp.z);
        for (const c of this.waypointBeacon.children) ((c as THREE.Mesh).material as THREE.MeshBasicMaterial).color.set(wp.color ?? '#ffd34d');
      }
      if (status === 'passed') {
        this.ctx.addCash(this.active.reward);
        this.ctx.banner('Mission passed', `+$${this.active.reward.toLocaleString()}`, '#ffd34d');
        this.completed.add(this.active.id);
        const unlocked = this.missions.find((x) => x.requires === this.active!.id);
        if (unlocked) setTimeout(() => this.ctx.banner('New mission unlocked', unlocked.title, unlocked.color), 3500);
        this.refreshLabel(this.active);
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

  private refreshLabel(m: Mission) {
    const mk = this.markers.get(m.id)!;
    const fresh = makeLabel(m.title, `${m.pay}  ✓ done`, m.color);
    mk.label.material.map?.dispose();
    mk.label.material = fresh.material;
  }

  private begin(m: Mission) {
    this.active = m;
    this.tracked = null;
    m.timer = null;
    m.waypoint = null;
    m.targets = [];
    m.info = '';
    m.failReason = '';
    m.reward = 0;
    m.begin(this.ctx);
    this.ctx.banner(m.title, m.blurb.split('.')[0] + '.', m.color);
  }

  /** Abort (busted / wasted / player quit). */
  abort(reason: string) {
    if (!this.active) return;
    this.ctx.banner('Mission failed', reason, '#ff5050');
    this.end();
  }

  private end() {
    this.active?.cleanup(this.ctx);
    if (this.active) this.active.targets = [];
    this.active = null;
    this.cooldown = 4;
    this.waypointBeacon.visible = false;
  }
}
