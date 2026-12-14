import * as THREE from 'three';
import type { CityData, Vec2 } from './CityData';
import { distToPolygonEdge, distToSegment, pointInPolygon } from './CityData';
import { Group, groups, RAPIER, type Physics } from '../physics/Physics';
import { FACADE, flat, glow, Palette } from '../render/Materials';
import { facade, textures, worldUV, type FacadeKind } from '../render/Textures';
import { createCapitol, lampGeometries, rampGeometry, treeGeometries } from '../render/Models';
import { rng } from '../core/math';

export const WATER_LEVEL = -0.9;

export interface Breakable {
  kind: 'tree' | 'lamp';
  x: number;
  y: number;
  z: number;
  scale: number;
  yaw: number;
  index: number; // instance index in its InstancedMesh
  color?: THREE.Color;
  colliders: RAPIER.Collider[];
  broken: boolean;
}
const STATIC_GROUPS = groups(Group.STATIC, 0xffff);

/**
 * Turns CityData into meshes (merged per material for few draw calls)
 * and static Rapier colliders.
 */
export class CityBuilder {
  readonly group = new THREE.Group();
  /** Materials whose emissive intensity follows night (windows, street lamps). */
  readonly nightGlow: { mat: THREE.MeshStandardMaterial; max: number }[] = [];
  private heights!: Float32Array;
  private hf = { minX: 0, minZ: 0, cell: 4, cols: 0, rows: 0 };
  private poolMat?: THREE.MeshBasicMaterial;
  /** Water materials whose normal map scrolls (see animate). */
  private waterMats: THREE.MeshStandardMaterial[] = [];
  /** Breakable street furniture keyed by its sensor collider handle. */
  readonly breakables = new Map<number, Breakable>();
  private treeMeshes: THREE.InstancedMesh[] = [];
  private lampMeshes: THREE.InstancedMesh[] = [];

  constructor(private city: CityData, private physics: Physics) {}

  build() {
    this.buildTerrain();
    this.buildAreas();
    this.buildRoads();
    this.buildBuildings();
    this.buildProps();
    return this.group;
  }

  /** Terrain height (no buildings) at a point, bilinear. */
  terrainHeight(x: number, z: number) {
    const { minX, minZ, cell, cols, rows } = this.hf;
    const fx = (x - minX) / cell, fz = (z - minZ) / cell;
    const i = Math.max(0, Math.min(cols - 1, Math.floor(fx)));
    const j = Math.max(0, Math.min(rows - 1, Math.floor(fz)));
    const tx = Math.max(0, Math.min(1, fx - i)), tz = Math.max(0, Math.min(1, fz - j));
    const h = (ii: number, jj: number) => this.heights[jj * (cols + 1) + ii];
    return (
      h(i, j) * (1 - tx) * (1 - tz) + h(i + 1, j) * tx * (1 - tz) + h(i, j + 1) * (1 - tx) * tz + h(i + 1, j + 1) * tx * tz
    );
  }

  isWater(x: number, z: number) {
    return this.city.areas.some((a) => a.kind === 'water' && pointInPolygon(x, z, a.polygon));
  }

  // ---------------------------------------------------------------------------
  private buildTerrain() {
    const b = this.city.bounds;
    // ~4 m cells for small maps; coarser for big real-world maps to bound vertex count
    const cell = Math.max(4, Math.ceil(Math.max(b.maxX - b.minX, b.maxZ - b.minZ) / 280));
    const cols = Math.ceil((b.maxX - b.minX) / cell), rows = Math.ceil((b.maxZ - b.minZ) / cell);
    this.hf = { minX: b.minX, minZ: b.minZ, cell, cols, rows };
    const water = this.city.areas.filter((a) => a.kind === 'water');
    const rb = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    for (const n of this.city.nodes) {
      rb.minX = Math.min(rb.minX, n.x);
      rb.maxX = Math.max(rb.maxX, n.x);
      rb.minZ = Math.min(rb.minZ, n.z);
      rb.maxZ = Math.max(rb.maxZ, n.z);
    }
    const H = new Float32Array((cols + 1) * (rows + 1));
    const colors: number[] = [];
    const pos: number[] = [];
    const r = rng(42);
    const grass = new THREE.Color(Palette.grass), grassDark = new THREE.Color(Palette.grassDark);
    const sand = new THREE.Color(Palette.sand), dirt = new THREE.Color(Palette.dirt);
    for (let j = 0; j <= rows; j++)
      for (let i = 0; i <= cols; i++) {
        const x = b.minX + i * cell, z = b.minZ + j * cell;
        let h = 0;
        let shore = Infinity;
        for (const w of water) {
          const d = distToPolygonEdge(x, z, w.polygon);
          if (pointInPolygon(x, z, w.polygon)) h = Math.min(h, -Math.min(4.5, 0.4 + d * 0.3));
          shore = Math.min(shore, d);
        }
        // gentle hills beyond the road network (keeps the horizon from looking flat
        // without ever raising ground under a street)
        const outside = Math.max(rb.minX - x, x - rb.maxX, rb.minZ - z, z - rb.maxZ);
        const edge = Math.max(0, outside - 15);
        if (h === 0 && edge > 0) h += Math.min(edge * 0.1, 9) * (0.6 + 0.4 * Math.sin(x * 0.03) * Math.cos(z * 0.025));
        H[j * (cols + 1) + i] = h;
        pos.push(x, h, z);
        // the grass texture carries the color; vertex colors only tint (white = untinted)
        const c = h < -0.2 || shore < 5
          ? sand.clone().lerp(dirt, r.next() * 0.3).lerp(new THREE.Color('#ffffff'), 0.1).multiplyScalar(1.35)
          : grass.clone().lerp(grassDark, r.next() * 0.45).lerp(new THREE.Color('#ffffff'), 0.72);
        colors.push(c.r, c.g, c.b);
      }
    this.heights = H;
    const idx: number[] = [];
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const a = j * (cols + 1) + i, b2 = a + 1, c = a + cols + 1, d = c + 1;
        idx.push(a, c, b2, b2, c, d);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const T = textures();
    worldUV(g, T.grass.scale);
    const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, map: T.grass.map, normalMap: T.grass.normalMap }));
    mesh.receiveShadow = true;
    this.group.add(mesh);

    // physics heightfield: rows run along Z, cols along X, column-major heights
    const hf = new Float32Array((rows + 1) * (cols + 1));
    for (let c = 0; c <= cols; c++) for (let rr = 0; rr <= rows; rr++) hf[rr + c * (rows + 1)] = H[rr * (cols + 1) + c];
    const desc = RAPIER.ColliderDesc.heightfield(rows, cols, hf, { x: cols * cell, y: 1, z: rows * cell })
      .setTranslation(b.minX + (cols * cell) / 2, 0, b.minZ + (rows * cell) / 2)
      .setFriction(0.9)
      .setCollisionGroups(STATIC_GROUPS);
    this.physics.setOwner(this.physics.world.createCollider(desc), 'ground');

    // water surface
    for (const w of water) {
      const shape = new THREE.Shape(w.polygon.map(([x, z]) => new THREE.Vector2(x, -z)));
      const geo = new THREE.ShapeGeometry(shape);
      geo.rotateX(-Math.PI / 2);
      worldUV(geo, T.water.scale);
      const wmat = new THREE.MeshStandardMaterial({
        color: '#2f7fae', roughness: 0.06, metalness: 0.2, transparent: true, opacity: 0.9,
        normalMap: T.water.normalMap, normalScale: new THREE.Vector2(0.35, 0.35), envMapIntensity: 1.4,
      });
      this.waterMats.push(wmat);
      const m = new THREE.Mesh(geo, wmat);
      m.position.y = WATER_LEVEL;
      m.receiveShadow = true;
      this.group.add(m);
    }
  }

  private buildAreas() {
    const colors: Record<string, string> = { park: '#6fae4f', lot: Palette.lot, plaza: Palette.plaza };
    const byKind = new Map<string, THREE.BufferGeometry[]>();
    for (const a of this.city.areas) {
      if (a.kind === 'water') continue;
      const shape = new THREE.Shape(a.polygon.map(([x, z]) => new THREE.Vector2(x, -z)));
      const geo = new THREE.ShapeGeometry(shape);
      geo.rotateX(-Math.PI / 2);
      geo.translate(0, 0.04, 0);
      if (!byKind.has(a.kind)) byKind.set(a.kind, []);
      byKind.get(a.kind)!.push(geo);
      if (a.kind === 'lot') {
        // parking stripes
        const [x0, z0] = a.polygon[0], [x1, z1] = a.polygon[2];
        for (let x = x0 + 3; x < x1 - 2; x += 10.5)
          for (let row = 0; row < 3; row++) {
            const s = new THREE.PlaneGeometry(0.2, 7);
            s.rotateX(-Math.PI / 2);
            s.translate(x - 2.6, 0.05, z0 + 12 + row * 22);
            if (z0 + 12 + row * 22 < z1) {
              if (!byKind.has('stripe')) byKind.set('stripe', []);
              byKind.get('stripe')!.push(s);
            }
          }
      }
    }
    colors.stripe = Palette.laneWhite;
    for (const [kind, geos] of byKind) {
      const merged = mergeGeometries(geos);
      const T2 = textures();
      const set = kind === 'park' ? T2.grass : kind === 'lot' ? T2.asphalt : kind === 'plaza' ? T2.concrete : null;
      if (set) worldUV(merged, set.scale);
      const mat = set
        ? new THREE.MeshStandardMaterial({ color: kind === 'park' ? '#d8f0c8' : '#ffffff', map: set.map, normalMap: set.normalMap, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -1 })
        : flat(colors[kind], { flatShading: false, polygonOffset: true, polygonOffsetFactor: -1 });
      const mesh = new THREE.Mesh(merged, mat);
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
  }

  private buildRoads() {
    const { nodes, edges } = this.city;
    const road: number[] = [], walk: number[] = [], yellow: number[] = [], white: number[] = [];
    const maxW = new Map<number, number>();
    const deg = new Map<number, number>();
    for (const e of edges) {
      maxW.set(e.a, Math.max(maxW.get(e.a) ?? 0, e.width));
      maxW.set(e.b, Math.max(maxW.get(e.b) ?? 0, e.width));
      deg.set(e.a, (deg.get(e.a) ?? 0) + 1);
      deg.set(e.b, (deg.get(e.b) ?? 0) + 1);
    }
    // only real intersections (3+ roads) get trimmed corners and crosswalks;
    // degree-2 nodes are just bends in a curved road (common in OSM data)
    const trim = (id: number) => ((deg.get(id) ?? 0) >= 3 ? maxW.get(id)! / 2 : 0);
    const SW = 3; // sidewalk width
    const bridgeMat = flat(Palette.roadBridge);
    const railMat = flat('#9a9a94');
    const pillarMat = flat('#8c8a84');
    for (const e of edges) {
      const a = nodes[e.a], b = nodes[e.b];
      const dx = b.x - a.x, dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      const ux = dx / len, uz = dz / len;
      const rx = -uz, rz = ux;
      const hw = e.width / 2;
      quadStrip(road, a.x, a.z, b.x, b.z, -hw, hw, 0.07);
      const ta = trim(e.a), tb = len - trim(e.b);
      if (e.kind !== 'bridge') {
        for (const side of [-1, 1]) {
          const o0 = side * hw, o1 = side * (hw + SW);
          quadStrip(walk, a.x + ux * ta, a.z + uz * ta, a.x + ux * tb, a.z + uz * tb, Math.min(o0, o1), Math.max(o0, o1), 0.05);
        }
      }
      // dashed center line
      for (let t = ta + 2; t < tb - 2; t += 7) {
        const t1 = Math.min(t + 3.5, tb - 2);
        quadStrip(yellow, a.x + ux * t, a.z + uz * t, a.x + ux * t1, a.z + uz * t1, -0.12, 0.12, 0.08);
      }
      // crosswalks at intersection ends
      for (const [t0, dir, id] of [[ta + 0.5, 1, e.a], [tb - 0.5, -1, e.b]] as const) {
        if ((deg.get(id) ?? 0) < 3 || len < 20) continue;
        for (let o = -hw + 0.6; o < hw - 0.4; o += 1.2) {
          const cx = a.x + ux * (t0 + dir * 1.6) + rx * o, cz = a.z + uz * (t0 + dir * 1.6) + rz * o;
          quadStrip(white, cx - ux * 1.5, cz - uz * 1.5, cx + ux * 1.5, cz + uz * 1.5, -0.3, 0.3, 0.08);
        }
      }
      // Only bridges over water get a deck and railings. OSM also tags highway
      // overpasses as bridges; at street level their railings would wall off
      // the streets underneath, so those are drawn as plain road.
      if (e.kind === 'bridge' && this.isWater((a.x + b.x) / 2, (a.z + b.z) / 2)) this.buildBridge(a, b, e.width, bridgeMat, railMat, pillarMat);
    }
    // intersections
    for (const [id, w] of maxW) {
      const n = nodes[id];
      const h = w / 2;
      const d = deg.get(id) ?? 0;
      if (d >= 3) {
        quadStrip(road, n.x - h, n.z, n.x + h, n.z, -h, h, 0.075);
        const s = h + SW;
        quadStrip(walk, n.x - s, n.z, n.x + s, n.z, -s, s, 0.05);
      } else if (d === 2) {
        // round joint fills the wedge gap at a bend
        disc(road, n.x, n.z, h, 0.072);
        disc(walk, n.x, n.z, h + SW, 0.05);
      }
    }
    const add = (arr: number[], mat: THREE.Material, uvScale = 0) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      g.computeVertexNormals();
      if (uvScale) worldUV(g, uvScale);
      const m = new THREE.Mesh(g, mat);
      m.receiveShadow = true;
      this.group.add(m);
    };
    const T = textures();
    add(walk, new THREE.MeshStandardMaterial({ map: T.concrete.map, normalMap: T.concrete.normalMap, roughness: 0.9 }), T.concrete.scale);
    add(road, new THREE.MeshStandardMaterial({ map: T.asphalt.map, normalMap: T.asphalt.normalMap, roughness: 0.92 }), T.asphalt.scale);
    add(yellow, flat(Palette.laneYellow, { flatShading: false }));
    add(white, flat(Palette.laneWhite, { flatShading: false }));
  }

  private buildBridge(
    a: { x: number; z: number }, b: { x: number; z: number }, width: number,
    deckMat: THREE.Material, railMat: THREE.Material, pillarMat: THREE.Material,
  ) {
    const dx = b.x - a.x, dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    const yaw = Math.atan2(-dz, dx);
    const cx = (a.x + b.x) / 2, cz = (a.z + b.z) / 2;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const W = width + 3;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(len, 0.8, W), deckMat);
    deck.position.set(cx, -0.36, cz);
    deck.quaternion.copy(q);
    deck.receiveShadow = deck.castShadow = true;
    this.group.add(deck);
    const body = this.physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(cx, 0, cz).setRotation(q));
    const col = (hx: number, hy: number, hz: number, x: number, y: number, z: number) =>
      this.physics.world.createCollider(
        RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setCollisionGroups(STATIC_GROUPS).setFriction(0.9),
        body,
      );
    col(len / 2, 0.4, W / 2, 0, -0.33, 0);
    // Railings are built in 4 m pieces, and only where that piece is over water
    // and at least 18 m from either end. Railings that ran the full length used to
    // stick out into the intersections and wall off the cross street.
    const PIECE = 4;
    for (const s of [-1, 1]) {
      for (let t = -len / 2 + 18; t + PIECE <= len / 2 - 18 + 0.01; t += PIECE) {
        const local = new THREE.Vector3(t + PIECE / 2, 0, s * (W / 2 - 0.2)).applyQuaternion(q);
        const rx = cx + local.x, rz = cz + local.z;
        if (!this.isWater(rx, rz)) continue;
        // never put a railing across another road that passes under/near the bridge
        const crosses = this.city.edges.some((e) => {
          const ea = this.city.nodes[e.a], eb = this.city.nodes[e.b];
          if ((ea === a || ea === b) && (eb === a || eb === b)) return false;
          return distToSegment(rx, rz, ea.x, ea.z, eb.x, eb.z) < e.width / 2 + 1;
        });
        if (crosses) continue;
        const rail = new THREE.Mesh(new THREE.BoxGeometry(PIECE + 0.02, 1.0, 0.35), railMat);
        rail.position.set(cx + local.x, 0.5, cz + local.z);
        rail.quaternion.copy(q);
        rail.castShadow = true;
        this.group.add(rail);
        col(PIECE / 2, 0.6, 0.18, t + PIECE / 2, 0.5, s * (W / 2 - 0.2));
      }
    }
    for (let t = -len / 2 + 20; t < len / 2 - 10; t += 25) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(2.2, 6, W - 2), pillarMat);
      p.position.set(cx, -3.6, cz).add(new THREE.Vector3(t, 0, 0).applyQuaternion(q));
      p.quaternion.copy(q);
      this.group.add(p);
    }
  }

  private buildBuildings() {
    // one merged mesh per facade style (glass towers, limestone, brick, stucco)
    const kinds: FacadeKind[] = ['glass', 'limestone', 'brick', 'stucco'];
    const walls = new Map<FacadeKind, { pos: number[]; uv: number[]; col: number[] }>(kinds.map((k) => [k, { pos: [], uv: [], col: [] }]));
    const roofMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
    const roof = { pos: [] as number[], col: [] as number[] };
    const tileW = FACADE.BAY_W * FACADE.BAYS, tileH = FACADE.BAY_H * FACADE.BAYS;
    const r = rng(9);
    const extra: THREE.BufferGeometry[] = [];
    for (const bd of this.city.buildings) {
      const fp = ensureCCW(bd.footprint);
      const style: FacadeKind =
        bd.kind === 'tower' || bd.height > 40 ? 'glass' : bd.kind === 'shop' ? r.pick(['brick', 'stucco'] as const) : r.pick(['limestone', 'limestone', 'brick', 'stucco', 'glass'] as const);
      const wall = walls.get(style)!;
      // facade textures carry the material; the building color only tints them a little
      const c = new THREE.Color(bd.color).lerp(new THREE.Color('#ffffff'), style === 'glass' ? 0.55 : 0.7);
      const roofC = c.clone().multiplyScalar(0.72);
      const base = Math.min(...fp.map(([x, z]) => this.terrainHeight(x, z))) - 0.5;
      const top = Math.max(0, base) + bd.height;
      let u = r.next() * tileW; // random facade offset so buildings don't line up
      for (let i = 0; i < fp.length; i++) {
        const [x0, z0] = fp[i], [x1, z1] = fp[(i + 1) % fp.length];
        const l = Math.hypot(x1 - x0, z1 - z0);
        const u0 = u / tileW, u1 = (u + l) / tileW;
        const v0 = 0, v1 = (top - base) / tileH;
        // two triangles, outward-facing for CCW (viewed from above, x right z down) footprints
        wall.pos.push(x0, base, z0, x1, base, z1, x1, top, z1, x0, base, z0, x1, top, z1, x0, top, z0);
        wall.uv.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1);
        for (let k = 0; k < 6; k++) wall.col.push(c.r, c.g, c.b);
        u += l;
      }
      // roof (triangulated footprint)
      const tris = THREE.ShapeUtils.triangulateShape(fp.map(([x, z]) => new THREE.Vector2(x, z)), []);
      for (const t of tris)
        for (const k of [t[0], t[2], t[1]]) {
          roof.pos.push(fp[k][0], top, fp[k][1]);
          roof.col.push(roofC.r, roofC.g, roofC.b);
        }
      // rooftop clutter on bigger buildings
      if (bd.height > 14 && fp.length === 4) {
        const cx = (fp[0][0] + fp[2][0]) / 2, cz = (fp[0][1] + fp[2][1]) / 2;
        const n = r.int(1, 3);
        for (let k = 0; k < n; k++) {
          const g = new THREE.BoxGeometry(r.range(2, 5), r.range(1.2, 3), r.range(2, 5));
          g.translate(cx + r.range(-4, 4), top + 0.8, cz + r.range(-4, 4));
          extra.push(g);
        }
        if (bd.kind === 'tower' && r.chance(0.4)) {
          const g = new THREE.CylinderGeometry(0.15, 0.15, 10, 4);
          g.translate(cx, top + 5, cz);
          extra.push(g);
        }
      }
      // physics: convex footprints use a convex hull (fast); concave ones (L/U-shaped,
      // common in real OSM data) use an exact triangle mesh so the hull doesn't
      // bulge out over the street.
      let desc: RAPIER.ColliderDesc | null;
      if (isConvex(fp)) {
        const pts: number[] = [];
        for (const [x, z] of fp) pts.push(x, base, z, x, top, z);
        desc = RAPIER.ColliderDesc.convexHull(new Float32Array(pts));
      } else {
        const n = fp.length;
        const verts: number[] = [];
        for (const [x, z] of fp) verts.push(x, base, z);
        for (const [x, z] of fp) verts.push(x, top, z);
        const idx: number[] = [];
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          idx.push(i, j, n + j, i, n + j, n + i);
        }
        for (const t of tris) idx.push(n + t[0], n + t[1], n + t[2], t[0], t[2], t[1]);
        desc = RAPIER.ColliderDesc.trimesh(new Float32Array(verts), new Uint32Array(idx));
      }
      if (desc) this.physics.setOwner(this.physics.world.createCollider(desc.setCollisionGroups(STATIC_GROUPS)), 'building');
    }
    for (const [kind, wall] of walls) {
      if (!wall.pos.length) continue;
      const f = facade(kind);
      const mat = new THREE.MeshStandardMaterial({
        map: f.map, normalMap: f.normalMap, vertexColors: true, roughness: f.roughness, metalness: f.metalness,
        emissiveMap: f.emissiveMap, emissive: 0xffffff, emissiveIntensity: 0, envMapIntensity: kind === 'glass' ? 0.85 : 0.5,
      });
      this.nightGlow.push({ mat, max: 0.55 });
      const wg = new THREE.BufferGeometry();
      wg.setAttribute('position', new THREE.Float32BufferAttribute(wall.pos, 3));
      wg.setAttribute('uv', new THREE.Float32BufferAttribute(wall.uv, 2));
      wg.setAttribute('color', new THREE.Float32BufferAttribute(wall.col, 3));
      wg.computeVertexNormals();
      const wm = new THREE.Mesh(wg, mat);
      wm.castShadow = wm.receiveShadow = true;
      this.group.add(wm);
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.Float32BufferAttribute(roof.pos, 3));
    rg.setAttribute('color', new THREE.Float32BufferAttribute(roof.col, 3));
    rg.computeVertexNormals();
    const rm = new THREE.Mesh(rg, roofMat);
    rm.castShadow = rm.receiveShadow = true;
    const em = new THREE.Mesh(mergeGeometries(extra), flat('#8d9196'));
    em.castShadow = true;
    this.group.add(rm, em);
  }

  private buildProps() {
    const props = this.city.props;
    const trees = props.filter((p) => p.type === 'tree');
    const lamps = props.filter((p) => p.type === 'lamp');
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const r = rng(5);

    const tg = treeGeometries();
    const trunk = new THREE.InstancedMesh(tg.trunk, flat(Palette.trunk), trees.length);
    const crown = new THREE.InstancedMesh(tg.crown, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 }), trees.length);
    trees.forEach((t, i) => {
      const y = this.terrainHeight(t.x, t.z);
      q.setFromAxisAngle(up, r.next() * 6.28);
      const sc = t.scale ?? 1;
      m.compose(p.set(t.x, y, t.z), q, s.set(sc, sc, sc));
      trunk.setMatrixAt(i, m);
      crown.setMatrixAt(i, m);
      const color = new THREE.Color(r.pick(Palette.leaves));
      crown.setColorAt(i, color);
      this.addBreakable({ kind: 'tree', x: t.x, y, z: t.z, scale: sc, yaw: 0, index: i, color }, 0.25 * sc, 1.2);
    });
    trunk.castShadow = crown.castShadow = true;
    crown.receiveShadow = true;
    this.group.add(trunk, crown);
    this.treeMeshes = [trunk, crown];

    const lg = lampGeometries();
    const poleMat = flat('#3b3f45');
    const bulbMat = glow('#fff3c4', 0.05);
    this.nightGlow.push({ mat: bulbMat, max: 3 });
    const meshes = [new THREE.InstancedMesh(lg.pole, poleMat, lamps.length), new THREE.InstancedMesh(lg.arm, poleMat, lamps.length), new THREE.InstancedMesh(lg.bulb, bulbMat, lamps.length)];
    lamps.forEach((l, i) => {
      q.setFromAxisAngle(up, l.rot ?? 0);
      m.compose(p.set(l.x, 0, l.z), q, s.set(1, 1, 1));
      for (const im of meshes) im.setMatrixAt(i, m);
      this.addBreakable({ kind: 'lamp', x: l.x, y: 0, z: l.z, scale: 1, yaw: l.rot ?? 0, index: i }, 0.15, 3);
    });
    meshes[0].castShadow = true;
    this.group.add(...meshes);
    this.lampMeshes = meshes;

    // fake light pools under each lamp (additive decals, fade in at night)
    const poolGeo = new THREE.PlaneGeometry(13, 13);
    poolGeo.rotateX(-Math.PI / 2);
    this.poolMat = new THREE.MeshBasicMaterial({
      map: radialTexture(), color: '#ffc477', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const pools = new THREE.InstancedMesh(poolGeo, this.poolMat, lamps.length);
    lamps.forEach((l, i) => {
      const yaw = l.rot ?? 0;
      m.makeTranslation(l.x + Math.cos(yaw) * 1.3, 0.1, l.z - Math.sin(yaw) * 1.3);
      pools.setMatrixAt(i, m);
    });
    pools.renderOrder = 2;
    this.group.add(pools);
    this.lampMeshes.push(pools);

    for (const pr of props) {
      if (pr.type === 'ramp') {
        const sc = pr.scale ?? 1;
        const { geometry, points } = rampGeometry(12 * sc, 7, 2.4 * sc);
        const mesh = new THREE.Mesh(geometry, flat('#c2873e'));
        mesh.position.set(pr.x, 0.02, pr.z);
        mesh.rotation.y = pr.rot ?? 0;
        mesh.castShadow = mesh.receiveShadow = true;
        this.group.add(mesh);
        const body = this.physics.world.createRigidBody(
          RAPIER.RigidBodyDesc.fixed().setTranslation(pr.x, 0.02, pr.z).setRotation(mesh.quaternion),
        );
        const desc = RAPIER.ColliderDesc.convexHull(new Float32Array(points));
        if (desc) this.physics.world.createCollider(desc.setCollisionGroups(STATIC_GROUPS).setFriction(0.6), body);
      } else if (pr.type === 'capitol') {
        const cap = createCapitol();
        cap.position.set(pr.x, 0, pr.z);
        cap.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).receiveShadow = true;
        });
        this.group.add(cap);
        const add = (hx: number, hy: number, hz: number, x: number, y: number, z: number) =>
          this.physics.world.createCollider(
            RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(pr.x + x, y, pr.z + z).setCollisionGroups(STATIC_GROUPS),
          );
        add(45, 8, 17, 0, 8, 0);
        add(15, 10, 26, 0, 10, 0);
        add(16, 15, 28, 0, 15, 0);
      }
    }
  }

  /**
   * Trees and lamps get two colliders: a solid one that only blocks people on foot,
   * and a sensor that cars overlap. Cars snap breakables off instead of hitting a
   * wall (see Game.updateBreakables).
   */
  private addBreakable(p: Omit<Breakable, 'colliders' | 'broken'>, radius: number, halfH: number) {
    const solid = this.physics.world.createCollider(
      RAPIER.ColliderDesc.cylinder(halfH, radius).setTranslation(p.x, p.y + halfH, p.z).setCollisionGroups(groups(Group.PROP, Group.CHARACTER)),
    );
    const sensor = this.physics.world.createCollider(
      RAPIER.ColliderDesc.cylinder(halfH, radius + 0.15).setTranslation(p.x, p.y + halfH, p.z).setSensor(true)
        .setCollisionGroups(groups(Group.PROP, Group.VEHICLE)),
    );
    const b: Breakable = { ...p, colliders: [solid, sensor], broken: false };
    this.breakables.set(sensor.handle, b);
  }

  /** Remove a tree/lamp from the world; returns false if it was already gone. */
  breakProp(b: Breakable) {
    if (b.broken) return false;
    b.broken = true;
    for (const c of b.colliders) this.physics.world.removeCollider(c, false);
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (const im of b.kind === 'tree' ? this.treeMeshes : this.lampMeshes) {
      im.setMatrixAt(b.index, zero);
      im.instanceMatrix.needsUpdate = true;
    }
    return true;
  }

  /** Per-frame: scroll the water's ripples. */
  animate(t: number) {
    for (const m of this.waterMats) if (m.normalMap) m.normalMap.offset.set(t * 0.012, t * 0.007);
  }

  /** Night factor 0..1 → glow on windows and lamps. */
  setNight(n: number) {
    const k = THREE.MathUtils.smoothstep(n, 0.25, 0.8);
    for (const g of this.nightGlow) g.mat.emissiveIntensity = k * g.max;
    if (this.poolMat) this.poolMat.opacity = k * 0.6;
  }
}

/** Appends a horizontal quad following segment (ax,az)->(bx,bz), offset across [o0, o1] at height y. */
function quadStrip(out: number[], ax: number, az: number, bx: number, bz: number, o0: number, o1: number, y: number) {
  const dx = bx - ax, dz = bz - az;
  const len = Math.hypot(dx, dz) || 1;
  const rx = -dz / len, rz = dx / len;
  const p = [
    [ax + rx * o0, az + rz * o0], [bx + rx * o0, bz + rz * o0],
    [bx + rx * o1, bz + rz * o1], [ax + rx * o1, az + rz * o1],
  ];
  // wind so the normal points up (+Y)
  const tri = (i: number, j: number, k: number) => {
    const [x1, z1] = p[i], [x2, z2] = p[j], [x3, z3] = p[k];
    const cross = (x2 - x1) * (z3 - z1) - (z2 - z1) * (x3 - x1);
    if (cross < 0) out.push(x1, y, z1, x2, y, z2, x3, y, z3);
    else out.push(x1, y, z1, x3, y, z3, x2, y, z2);
  };
  tri(0, 1, 2);
  tri(0, 2, 3);
}

/** Upward-facing 12-sided disc. */
function disc(out: number[], x: number, z: number, r: number, y: number) {
  const n = 12;
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
    // (center, p1, p0) winds counter-clockwise seen from above → normal +Y
    out.push(x, y, z, x + Math.cos(a1) * r, y, z + Math.sin(a1) * r, x + Math.cos(a0) * r, y, z + Math.sin(a0) * r);
  }
}

/** Footprint winding such that walls (p0 → p1, upward) face outward. */
function ensureCCW(fp: Vec2[]): Vec2[] {
  let area = 0;
  for (let i = 0; i < fp.length; i++) {
    const [x0, z0] = fp[i], [x1, z1] = fp[(i + 1) % fp.length];
    area += x0 * z1 - x1 * z0;
  }
  // In (x, z) with z pointing "down" on a map, wall quad (p0,p1,top) is
  // outward-facing when the signed area is negative.
  return area > 0 ? [...fp].reverse() : fp;
}

export function mergeGeometries(geos: THREE.BufferGeometry[]) {
  const parts = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  let n = 0;
  for (const g of parts) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
  let o = 0;
  for (const g of parts) {
    if (!g.attributes.normal) g.computeVertexNormals();
    pos.set(g.attributes.position.array as Float32Array, o * 3);
    nor.set(g.attributes.normal.array as Float32Array, o * 3);
    o += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  return out;
}

function radialTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.4, 'rgba(255,255,255,0.45)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** True if the polygon has no reflex corners. */
function isConvex(poly: Vec2[]) {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, z0] = poly[i], [x1, z1] = poly[(i + 1) % poly.length], [x2, z2] = poly[(i + 2) % poly.length];
    const cross = (x1 - x0) * (z2 - z1) - (z1 - z0) * (x2 - x1);
    if (Math.abs(cross) < 1e-6) continue;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}
