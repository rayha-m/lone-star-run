import * as THREE from 'three';
import type { CityData } from './CityData';
import { pointInPolygon } from './CityData';
import type { RoadGraph } from './RoadGraph';
import { Group, groups, RAPIER, type Physics } from '../physics/Physics';
import { rng } from '../core/math';

export interface District {
  name: string;
  x: number;
  z: number;
  r: number;
}

export interface FoodTruck {
  x: number;
  z: number;
  name: string;
}

/**
 * The stuff that makes it feel like Austin: Sixth Street neon and string
 * lights, the moonlight towers, Congress Avenue bridge bats at dusk, food
 * trucks, murals, bluebonnets, Texas flags, and district names.
 */
export class Atmosphere {
  readonly group = new THREE.Group();
  districts: District[] = [];
  trucks: FoodTruck[] = [];
  private neonMats: THREE.MeshStandardMaterial[] = [];
  private bulbMat = new THREE.MeshStandardMaterial({ color: '#fff1c4', emissive: '#ffd98a', emissiveIntensity: 0.2 });
  private towerMat = new THREE.MeshStandardMaterial({ color: '#fff7e0', emissive: '#fff2cc', emissiveIntensity: 0.1 });
  private bats: THREE.InstancedMesh | null = null;
  private batData: { x: number; y: number; z: number; vx: number; vz: number; ph: number }[] = [];
  private batOrigin = new THREE.Vector3();
  private flags: THREE.Mesh[] = [];
  private r = rng(512);

  constructor(private city: CityData, private graph: RoadGraph, private physics: Physics, private groundY: (x: number, z: number) => number) {
    this.districts = this.makeDistricts();
    this.sixthStreet();
    this.moonlightTowers();
    this.foodTrucks();
    this.murals();
    this.bluebonnets();
    this.texasFlags();
    this.prepareBats();
  }

  // ---------------------------------------------------------------- districts
  private makeDistricts(): District[] {
    const named = (this.city as CityData & { districts?: District[] }).districts;
    if (named?.length) return named;
    // procedural map: derive districts from where streets are
    const b = this.graph.roadBounds;
    const at = (fx: number, fz: number, name: string, r: number) => ({ name, x: b.minX + (b.maxX - b.minX) * fx, z: b.minZ + (b.maxZ - b.minZ) * fz, r });
    return [
      at(0.5, 0.05, 'Capitol', 160), at(0.55, 0.35, 'Sixth Street', 130), at(0.25, 0.45, 'Warehouse District', 140),
      at(0.85, 0.5, 'East Austin', 170), at(0.5, 0.62, 'Lady Bird Lake', 120), at(0.5, 0.9, 'South Congress', 170), at(0.15, 0.85, 'Zilker', 160),
    ];
  }

  districtAt(x: number, z: number) {
    let best: District | null = null;
    let bd = Infinity;
    for (const d of this.districts) {
      const dd = Math.hypot(d.x - x, d.z - z) / d.r;
      if (dd < 1 && dd < bd) {
        bd = dd;
        best = d;
      }
    }
    return best?.name ?? 'Downtown Austin';
  }

  // ---------------------------------------------------------------- Sixth Street
  private sixthStreet() {
    const isSixth = (n?: string) => !!n && /(^|\s)(east |e )?6th (st|street)/i.test(n);
    let edges = this.city.edges.filter((e) => isSixth(e.name) && e.kind !== 'bridge');
    // in real Austin "Dirty Sixth" is the stretch east of Congress; keep it to the district if known
    const d6 = this.districts.find((d) => d.name === 'Sixth Street');
    if (d6) edges = edges.filter((e) => {
      const a = this.city.nodes[e.a], b = this.city.nodes[e.b];
      return Math.hypot((a.x + b.x) / 2 - d6.x, (a.z + b.z) / 2 - d6.z) < d6.r * 1.6;
    });
    const words = ['LIVE MUSIC', 'BAR', 'BLUES', 'TACOS', 'SALOON', 'KARAOKE', 'BEER', 'HONKY TONK', 'COCKTAILS', 'DANCE HALL', 'ROCK', 'COUNTRY'];
    const colors = ['#ff3fa4', '#36d7ff', '#ffe24a', '#ff6b3d', '#8dff5a', '#c77dff'];
    const bulbs: THREE.Vector3[] = [];
    for (const e of edges) {
      const a = this.city.nodes[e.a], b = this.city.nodes[e.b];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < 20) continue;
      const ux = (b.x - a.x) / len, uz = (b.z - a.z) / len;
      const rx = -uz, rz = ux;
      const off = e.width / 2 + 3.4;
      let prevL: THREE.Vector3 | null = null, prevR: THREE.Vector3 | null = null;
      for (let t = 10; t < len - 8; t += 9) {
        for (const side of [-1, 1]) {
          const x = a.x + ux * t + rx * off * side, z = a.z + uz * t + rz * off * side;
          if (this.r.chance(0.75)) this.neonSign(x, z, Math.atan2(-uz, ux), words[this.r.int(0, words.length - 1)], colors[this.r.int(0, colors.length - 1)], side);
          // string-light anchor points zig-zag across the street
          const anchor = new THREE.Vector3(x - rx * side * 0.6, 6.2, z - rz * side * 0.6);
          if (side === -1) {
            if (prevR) bulbs.push(...catenary(anchor, prevR, 9));
            prevL = anchor;
          } else {
            if (prevL) bulbs.push(...catenary(prevL, anchor, 9));
            prevR = anchor;
          }
        }
      }
    }
    if (bulbs.length) {
      const im = new THREE.InstancedMesh(new THREE.SphereGeometry(0.06, 6, 4), this.bulbMat, bulbs.length);
      const m = new THREE.Matrix4();
      bulbs.forEach((p, i) => im.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z)));
      this.group.add(im);
    }
  }

  private neonSign(x: number, z: number, roadYaw: number, text: string, color: string, side: number) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    // blade sign: perpendicular to the street, readable by traffic
    g.rotation.y = roadYaw + Math.PI / 2;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 4, 6), new THREE.MeshStandardMaterial({ color: '#2d3436' }));
    pole.position.y = 2;
    g.add(pole);
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 512;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#120814';
    ctx.fillRect(0, 0, 128, 512);
    ctx.strokeStyle = color;
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, 112, 496);
    ctx.fillStyle = color;
    ctx.font = 'bold 54px Trebuchet MS, sans-serif';
    ctx.textAlign = 'center';
    const letters = text.replace(' ', '').slice(0, 8).split('');
    const step = 470 / Math.max(letters.length, 4);
    letters.forEach((ch, i) => ctx.fillText(ch, 64, 70 + i * step));
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: '#ffffff', emissiveIntensity: 0.4 });
    this.neonMats.push(mat);
    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.15, 3.2, 0.8), mat);
    panel.position.set(0, 4.4, -side * 0.0);
    g.add(panel);
    this.group.add(g);
  }

  // ---------------------------------------------------------------- moonlight towers
  private moonlightTowers() {
    // Austin still has its 1890s "moonlight towers": 165 ft lattice towers with a crown of lamps.
    const nodes = [...this.graph.nodes.values()].filter((n) => this.graph.neighbours(n.id).length >= 4);
    const b = this.graph.roadBounds;
    const picks: { x: number; z: number }[] = [];
    for (const [fx, fz] of [[0.3, 0.3], [0.62, 0.22], [0.45, 0.5], [0.78, 0.45], [0.25, 0.65], [0.6, 0.85]]) {
      const tx = b.minX + (b.maxX - b.minX) * fx, tz = b.minZ + (b.maxZ - b.minZ) * fz;
      const n = nodes.sort((p, q) => Math.hypot(p.x - tx, p.z - tz) - Math.hypot(q.x - tx, q.z - tz))[0];
      if (!n || picks.some((p) => Math.hypot(p.x - n.x, p.z - n.z) < 150)) continue;
      const w = Math.max(...this.graph.neighbours(n.id).map((l) => l.edge.width));
      picks.push({ x: n.x + w / 2 + 2.5, z: n.z + w / 2 + 2.5 }); // on the corner, off the road
    }
    const H = 50;
    const legMat = new THREE.MeshStandardMaterial({ color: '#5d6d7e', metalness: 0.6, roughness: 0.5 });
    for (const p of picks) {
      const g = new THREE.Group();
      g.position.set(p.x, this.groundY(p.x, p.z), p.z);
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * 0.9, 0, Math.sin(a) * 0.9));
      }
      for (const q of pts) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, H, 5), legMat);
        leg.position.set(q.x, H / 2, q.z);
        g.add(leg);
      }
      // cross bracing every 3 m
      const brace: number[] = [];
      for (let y = 1; y < H; y += 3)
        for (let k = 0; k < 3; k++) {
          const a = pts[k], c = pts[(k + 1) % 3];
          brace.push(a.x, y, a.z, c.x, y + 3, c.z);
        }
      const bg = new THREE.BufferGeometry();
      bg.setAttribute('position', new THREE.Float32BufferAttribute(brace, 3));
      g.add(new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ color: '#4d5b69' })));
      // crown of six lamps
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.6, 0.08, 6, 18), legMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = H;
      g.add(ring);
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.35, 10, 8), this.towerMat);
        lamp.position.set(Math.cos(a) * 1.6, H + 0.4, Math.sin(a) * 1.6);
        g.add(lamp);
      }
      this.group.add(g);
      this.physics.world.createCollider(RAPIER.ColliderDesc.cylinder(H / 2, 1).setTranslation(p.x, H / 2, p.z).setCollisionGroups(groups(Group.STATIC, 0xffff)));
    }
  }

  // ---------------------------------------------------------------- food trucks
  private foodTrucks() {
    const names = ['TACOS', 'BBQ', 'KOLACHES', 'QUESO', 'BRISKET', 'DONUTS', 'PHO', 'ELOTE'];
    const colors = ['#ff6b6b', '#feca57', '#48dbfb', '#1dd1a1', '#ff9ff3', '#f368e0', '#ff9f43'];
    const rainey = this.districts.find((d) => d.name.includes('Rainey')) ?? this.districts.find((d) => d.name.includes('South Congress')) ?? this.districts[0];
    // trucks park nose-to-tail along the curb of the nearest long street
    const spots: { x: number; z: number; yaw: number }[] = [];
    const sorted = [...this.city.edges].filter((e) => e.kind !== 'bridge').map((e) => {
      const a = this.city.nodes[e.a], b = this.city.nodes[e.b];
      return { e, a, b, len: Math.hypot(b.x - a.x, b.z - a.z), d: Math.hypot((a.x + b.x) / 2 - rainey.x, (a.z + b.z) / 2 - rainey.z) };
    }).filter((x) => x.len > 45).sort((p, q) => p.d - q.d);
    for (const s of sorted.slice(0, 2)) {
      const ux = (s.b.x - s.a.x) / s.len, uz = (s.b.z - s.a.z) / s.len;
      const off = s.e.width / 2 - 1.3;
      for (let t = 14; t < s.len - 12 && spots.length < 6; t += 8.5)
        spots.push({ x: s.a.x + ux * t - uz * off, z: s.a.z + uz * t + ux * off, yaw: Math.atan2(-uz, ux) });
    }
    spots.forEach((sp, i) => {
      const name = names[i % names.length];
      this.truck(sp.x, sp.z, sp.yaw, name, colors[i % colors.length]);
      this.trucks.push({ x: sp.x, z: sp.z, name });
    });
  }

  private truck(x: number, z: number, yaw: number, name: string, color: string) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    const paint = new THREE.MeshPhysicalMaterial({ color, clearcoat: 0.6, roughness: 0.45 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(6, 2.6, 2.3), paint);
    body.position.y = 1.75;
    body.castShadow = true;
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.8, 2.2), paint);
    cab.position.set(3.6, 1.35, 0);
    const win = new THREE.Mesh(new THREE.BoxGeometry(3, 1, 0.05), new THREE.MeshStandardMaterial({ color: '#ffe8b0', emissive: '#ffcc66', emissiveIntensity: 0.6 }));
    win.position.set(-0.3, 2.1, 1.17); // serving window on the sidewalk side
    const awning = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.06, 1), new THREE.MeshStandardMaterial({ color: '#ecf0f1' }));
    awning.position.set(-0.3, 2.85, 1.6);
    awning.rotation.x = -0.25;
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 512, 128);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 84px Trebuchet MS, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(name, 256, 96);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 1.1), new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(c) }));
    (sign.material as THREE.MeshStandardMaterial).map!.colorSpace = THREE.SRGBColorSpace;
    sign.position.set(-0.3, 2.75, 1.16);
    sign.position.y = 1.1;
    for (const w of [-2, 2.8]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 2.3, 12), new THREE.MeshStandardMaterial({ color: '#111' }));
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(w, 0.45, 0);
      g.add(wheel);
    }
    g.add(body, cab, win, awning, sign);
    this.group.add(g);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const rb = this.physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, 0, z).setRotation(q));
    this.physics.world.createCollider(RAPIER.ColliderDesc.cuboid(3.6, 1.6, 1.15).setTranslation(0.6, 1.6, 0).setCollisionGroups(groups(Group.STATIC, 0xffff)), rb);
  }

  // ---------------------------------------------------------------- murals
  private murals() {
    const designs = [
      { title: 'HOWDY', sub: 'FROM AUSTIN', bg: ['#ff7e5f', '#feb47b'], fg: '#1b2a4a' },
      { title: 'LIVE MUSIC', sub: 'CAPITAL', bg: ['#3a1c71', '#d76d77'], fg: '#ffe9a8' },
      { title: 'ATX', sub: 'STAY WEIRD Y’ALL', bg: ['#11998e', '#38ef7d'], fg: '#fffbe6' },
    ];
    const picks: { x: number; z: number; yaw: number; len: number }[] = [];
    for (const b of this.city.buildings) {
      if (picks.length >= designs.length) break;
      if (b.height < 7 || b.height > 40) continue;
      const fp = b.footprint;
      for (let i = 0; i < fp.length; i++) {
        const [x0, z0] = fp[i], [x1, z1] = fp[(i + 1) % fp.length];
        const len = Math.hypot(x1 - x0, z1 - z0);
        if (len < 16) continue;
        const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
        let nx = -(z1 - z0) / len, nz = (x1 - x0) / len;
        if (pointInPolygon(mx + nx, mz + nz, fp)) {
          nx = -nx;
          nz = -nz;
        }
        const ne = this.graph.nearestEdge(mx + nx * 3, mz + nz * 3);
        if (ne.dist - ne.edge.width / 2 > 14 || ne.dist - ne.edge.width / 2 < 3) continue;
        if (picks.some((p) => Math.hypot(p.x - mx, p.z - mz) < 250)) continue;
        if (this.r.next() < 0.7) continue;
        picks.push({ x: mx + nx * 0.08, z: mz + nz * 0.08, yaw: Math.atan2(-nz, nx), len });
        break;
      }
    }
    picks.forEach((p, i) => {
      const d = designs[i];
      const c = document.createElement('canvas');
      c.width = 1024;
      c.height = 384;
      const g = c.getContext('2d')!;
      const grd = g.createLinearGradient(0, 0, 1024, 384);
      grd.addColorStop(0, d.bg[0]);
      grd.addColorStop(1, d.bg[1]);
      g.fillStyle = grd;
      g.fillRect(0, 0, 1024, 384);
      // sunburst rays + bluebonnet dots: an original Texas-postcard feel
      g.globalAlpha = 0.18;
      g.fillStyle = '#fff';
      for (let k = 0; k < 16; k++) {
        g.beginPath();
        g.moveTo(512, 384);
        g.arc(512, 384, 700, Math.PI + (k / 16) * Math.PI, Math.PI + ((k + 0.5) / 16) * Math.PI);
        g.fill();
      }
      g.globalAlpha = 1;
      for (let k = 0; k < 70; k++) {
        g.fillStyle = k % 5 ? '#3f5bd8' : '#ffffff';
        g.beginPath();
        g.arc(Math.random() * 1024, 330 + Math.random() * 50, 6 + Math.random() * 6, 0, Math.PI * 2);
        g.fill();
      }
      g.fillStyle = d.fg;
      g.textAlign = 'center';
      g.font = 'italic 900 150px Georgia, serif';
      g.strokeStyle = '#ffffffaa';
      g.lineWidth = 8;
      g.strokeText(d.title, 512, 190);
      g.fillText(d.title, 512, 190);
      g.font = 'bold 56px Trebuchet MS, sans-serif';
      g.fillText(d.sub, 512, 280);
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      const w = Math.min(p.len - 2, 15);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 0.375), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -2 }));
      m.position.set(p.x, 0.6 + w * 0.19, p.z);
      m.rotation.y = p.yaw + Math.PI / 2;
      this.group.add(m);
    });
  }

  // ---------------------------------------------------------------- bluebonnets
  private bluebonnets() {
    const parks = this.city.areas.filter((a) => a.kind === 'park');
    const pts: [number, number][] = [];
    for (const pk of parks) {
      const xs = pk.polygon.map((p) => p[0]), zs = pk.polygon.map((p) => p[1]);
      const area = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...zs) - Math.min(...zs));
      const n = Math.min(400, area / 25);
      for (let i = 0; i < n * 3 && pts.length < 6000; i++) {
        const x = this.r.range(Math.min(...xs), Math.max(...xs)), z = this.r.range(Math.min(...zs), Math.max(...zs));
        if (!pointInPolygon(x, z, pk.polygon)) continue;
        // clumps: several flowers per patch
        for (let k = 0; k < 5; k++) pts.push([x + this.r.range(-0.8, 0.8), z + this.r.range(-0.8, 0.8)]);
        i += 4;
      }
    }
    if (!pts.length) return;
    const geo = new THREE.ConeGeometry(0.07, 0.32, 5);
    geo.translate(0, 0.2, 0);
    const im = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.8 }), pts.length);
    const m = new THREE.Matrix4();
    const blue = new THREE.Color('#3657d6'), white = new THREE.Color('#f4f6ff');
    pts.forEach(([x, z], i) => {
      const s = this.r.range(0.7, 1.3);
      m.makeScale(s, s, s).setPosition(x, this.groundY(x, z), z);
      im.setMatrixAt(i, m);
      im.setColorAt(i, this.r.chance(0.12) ? white : blue);
    });
    this.group.add(im);
  }

  // ---------------------------------------------------------------- flags
  private texasFlags() {
    const c = document.createElement('canvas');
    c.width = 300;
    c.height = 200;
    const g = c.getContext('2d')!;
    // the Lone Star flag (state flag, public domain)
    g.fillStyle = '#002868';
    g.fillRect(0, 0, 100, 200);
    g.fillStyle = '#ffffff';
    g.fillRect(100, 0, 200, 100);
    g.fillStyle = '#bf0a30';
    g.fillRect(100, 100, 200, 100);
    g.fillStyle = '#ffffff';
    g.beginPath();
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + (k * Math.PI) / 5;
      const rr = k % 2 ? 13 : 32;
      g.lineTo(50 + Math.cos(a) * rr, 100 + Math.sin(a) * rr);
    }
    g.fill();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide });
    const cap = this.city.props.find((p) => p.type === 'capitol');
    const spots: [number, number, number][] = cap ? [[cap.x + 18, cap.z + 34, 62]] : [];
    // flags on a few tall buildings' roofs
    const towers = this.city.buildings.filter((b) => b.height > 30).sort(() => this.r.next() - 0.5).slice(0, 6);
    for (const t of towers) {
      const cx = t.footprint.reduce((s, p) => s + p[0], 0) / t.footprint.length, cz = t.footprint.reduce((s, p) => s + p[1], 0) / t.footprint.length;
      spots.push([cx, cz, t.height]);
    }
    for (const [x, z, base] of spots) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 8, 6), new THREE.MeshStandardMaterial({ color: '#dfe6e9', metalness: 0.8, roughness: 0.3 }));
      pole.position.set(x, base + 4, z);
      const geo = new THREE.PlaneGeometry(3, 2, 12, 1);
      geo.translate(1.5, 0, 0);
      const flag = new THREE.Mesh(geo, mat);
      flag.position.set(x, base + 7, z);
      flag.userData.base = geo.attributes.position.array.slice();
      this.flags.push(flag);
      this.group.add(pole, flag);
    }
  }

  // ---------------------------------------------------------------- bats
  private prepareBats() {
    // 1.5 million Mexican free-tailed bats live under the Congress Avenue bridge
    const bridge = this.city.edges.find((e) => e.kind === 'bridge' && /congress/i.test(e.name ?? '')) ?? this.city.edges.find((e) => e.kind === 'bridge');
    if (!bridge) return;
    const a = this.city.nodes[bridge.a], b = this.city.nodes[bridge.b];
    this.batOrigin.set((a.x + b.x) / 2, -1, (a.z + b.z) / 2);
    const N = 600;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-0.25, 0, 0, 0.25, 0, 0, 0, 0, 0.18], 3));
    geo.computeVertexNormals();
    this.bats = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ color: '#141018', side: THREE.DoubleSide }), N);
    this.bats.frustumCulled = false;
    this.bats.visible = false;
    for (let i = 0; i < N; i++) this.batData.push({ x: 0, y: 0, z: 0, vx: 0, vz: 0, ph: Math.random() * 6 });
    this.resetBats();
    this.group.add(this.bats);
  }

  private resetBats() {
    for (const d of this.batData) {
      d.x = this.batOrigin.x + (Math.random() - 0.5) * 30;
      d.z = this.batOrigin.z + (Math.random() - 0.5) * 8;
      d.y = -1 - Math.random() * 30; // staggered emergence (below = still under the bridge)
      d.vx = 6 + Math.random() * 4;
      d.vz = (Math.random() - 0.5) * 3;
    }
  }

  // ---------------------------------------------------------------- per frame
  update(dt: number, timeOfDay: number, night: number, t: number) {
    const glow = THREE.MathUtils.smoothstep(night, 0.15, 0.7);
    for (const m of this.neonMats) m.emissiveIntensity = 0.4 + glow * 2.6;
    this.bulbMat.emissiveIntensity = 0.2 + glow * 1.2;
    this.towerMat.emissiveIntensity = 0.1 + glow * 4;
    // waving flags
    for (const f of this.flags) {
      const pos = f.geometry.attributes.position as THREE.BufferAttribute;
      const base = f.userData.base as Float32Array;
      for (let i = 0; i < pos.count; i++) {
        const x = base[i * 3];
        pos.setZ(i, Math.sin(x * 2.2 - t * 5) * 0.18 * (x / 3));
      }
      pos.needsUpdate = true;
    }
    // bat emergence at dusk (about 7:45–9:00 PM)
    if (!this.bats) return;
    const dusk = timeOfDay > 0.82 && timeOfDay < 0.875;
    if (dusk && !this.bats.visible) this.resetBats();
    this.bats.visible = dusk;
    if (!dusk) return;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3(), e = new THREE.Euler();
    this.batData.forEach((d, i) => {
      if (d.y < 0) d.y += dt * 4; // waiting under the bridge
      else {
        d.y = Math.min(d.y + dt * 3, 25 + Math.sin(d.ph) * 10);
        d.x += d.vx * dt;
        d.z += (d.vz + Math.sin(t * 2 + d.ph) * 2) * dt;
      }
      d.ph += dt * 20;
      e.set(Math.sin(d.ph) * 0.8, Math.atan2(-d.vz, d.vx), 0);
      q.setFromEuler(e);
      p.set(d.x, Math.max(-1, d.y), d.z);
      im(this.bats!, i, m.compose(p, q, s));
    });
    this.bats.instanceMatrix.needsUpdate = true;
  }

  /** Food truck the player is standing at, if any. */
  truckNear(x: number, z: number) {
    return this.trucks.find((t) => Math.hypot(t.x - x, t.z - z) < 4.5) ?? null;
  }
}

function im(mesh: THREE.InstancedMesh, i: number, m: THREE.Matrix4) {
  mesh.setMatrixAt(i, m);
}

/** Points along a sagging wire between two anchors. */
function catenary(a: THREE.Vector3, b: THREE.Vector3, n: number) {
  const out: THREE.Vector3[] = [];
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const p = a.clone().lerp(b, t);
    p.y -= Math.sin(t * Math.PI) * 1.2;
    out.push(p);
  }
  return out;
}
