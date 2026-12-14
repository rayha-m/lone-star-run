import type { CityData, RoadEdge, RoadNode } from './CityData';
import { distToSegment } from './CityData';

export interface Link {
  to: number;
  edge: RoadEdge;
  len: number;
}

/**
 * Directed view of the road network used by traffic, pedestrians and police:
 * neighbour lookup, nearest-node queries, lane offsets and A* pathfinding.
 */
export class RoadGraph {
  readonly nodes = new Map<number, RoadNode>();
  readonly links = new Map<number, Link[]>();
  readonly edges: RoadEdge[];

  constructor(city: CityData) {
    this.edges = city.edges;
    for (const n of city.nodes) {
      this.nodes.set(n.id, n);
      this.links.set(n.id, []);
    }
    for (const e of city.edges) {
      const a = this.nodes.get(e.a)!, b = this.nodes.get(e.b)!;
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      this.links.get(e.a)!.push({ to: e.b, edge: e, len });
      this.links.get(e.b)!.push({ to: e.a, edge: e, len });
    }
  }

  node(id: number) {
    return this.nodes.get(id)!;
  }

  neighbours(id: number) {
    return this.links.get(id) ?? [];
  }

  nearestNode(x: number, z: number, exclude?: (n: RoadNode) => boolean) {
    let best: RoadNode | null = null;
    let bd = Infinity;
    for (const n of this.nodes.values()) {
      if (exclude?.(n)) continue;
      const d = (n.x - x) ** 2 + (n.z - z) ** 2;
      if (d < bd) {
        bd = d;
        best = n;
      }
    }
    return best!;
  }

  /** Distance from a point to the nearest road centerline, plus that edge. */
  nearestEdge(x: number, z: number) {
    let best: RoadEdge | null = null;
    let bd = Infinity;
    for (const e of this.edges) {
      const a = this.nodes.get(e.a)!, b = this.nodes.get(e.b)!;
      const d = distToSegment(x, z, a.x, a.z, b.x, b.z);
      if (d < bd) {
        bd = d;
        best = e;
      }
    }
    return { edge: best!, dist: bd };
  }

  /** Extent of the road network (tighter than the map bounds, which include terrain margin). */
  get roadBounds() {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const n of this.nodes.values()) {
      minX = Math.min(minX, n.x);
      maxX = Math.max(maxX, n.x);
      minZ = Math.min(minZ, n.z);
      maxZ = Math.max(maxZ, n.z);
    }
    return { minX, maxX, minZ, maxZ };
  }

  /**
   * A spot on the sidewalk of the road nearest to (x, z), plus a heading along
   * that road. Used to place mission markers, passengers and pickups on any map.
   */
  sidewalkNear(x: number, z: number, side = 1, avoidBridges = true) {
    let best = { x, z, rot: 0, d: Infinity, width: 12 };
    for (const e of this.edges) {
      if (avoidBridges && e.kind === 'bridge') continue;
      const a = this.nodes.get(e.a)!, b = this.nodes.get(e.b)!;
      const dx = b.x - a.x, dz = b.z - a.z;
      const l2 = dx * dx + dz * dz || 1;
      const len = Math.sqrt(l2);
      if (len < 25) continue;
      const t = Math.max(0.25, Math.min(0.75, ((x - a.x) * dx + (z - a.z) * dz) / l2));
      const px = a.x + dx * t, pz = a.z + dz * t;
      const d = Math.hypot(px - x, pz - z);
      if (d < best.d) {
        const off = side * (e.width / 2 + 1.6);
        best = { x: px - (dz / len) * off, z: pz + (dx / len) * off, rot: Math.atan2(-dz, dx), d, width: e.width };
      }
    }
    return { x: best.x, z: best.z, rot: best.rot, width: best.width };
  }

  /** Point on the sidewalk at a fraction (0..1) of the road network's extent. */
  sidewalkAt(fx: number, fz: number, side = 1) {
    const b = this.roadBounds;
    return this.sidewalkNear(b.minX + (b.maxX - b.minX) * fx, b.minZ + (b.maxZ - b.minZ) * fz, side);
  }

  /** A random node at least minD and at most maxD from (x, z). */
  randomNodeBetween(x: number, z: number, minD: number, maxD: number, rand = Math.random) {
    const all = [...this.nodes.values()].filter((n) => {
      const d = Math.hypot(n.x - x, n.z - z);
      return d >= minD && d <= maxD && this.neighbours(n.id).length > 0;
    });
    if (!all.length) return this.nearestNode(x, z);
    return all[Math.floor(rand() * all.length)];
  }

  /** Point on the right-hand lane when driving from node a toward node b. */
  lanePoint(a: RoadNode, b: RoadNode, t: number, offset: number): [number, number] {
    const dx = b.x - a.x, dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    // right-hand vector of a heading (dx, dz) with Y up is (-dz, dx)
    const rx = -dz / len, rz = dx / len;
    return [a.x + dx * t + rx * offset, a.z + dz * t + rz * offset];
  }

  /** A* shortest path between two nodes. Returns node ids including start and goal. */
  findPath(start: number, goal: number): number[] {
    if (start === goal) return [start];
    const goalN = this.node(goal);
    const h = (id: number) => {
      const n = this.node(id);
      return Math.hypot(n.x - goalN.x, n.z - goalN.z);
    };
    const open = new MinHeap();
    const g = new Map<number, number>([[start, 0]]);
    const came = new Map<number, number>();
    open.push(start, h(start));
    const closed = new Set<number>();
    while (open.size) {
      const cur = open.pop()!;
      if (cur === goal) break;
      if (closed.has(cur)) continue;
      closed.add(cur);
      for (const l of this.neighbours(cur)) {
        const ng = g.get(cur)! + l.len;
        if (ng < (g.get(l.to) ?? Infinity)) {
          g.set(l.to, ng);
          came.set(l.to, cur);
          open.push(l.to, ng + h(l.to));
        }
      }
    }
    if (!came.has(goal)) return [start];
    const path = [goal];
    let c = goal;
    while (came.has(c)) {
      c = came.get(c)!;
      path.push(c);
    }
    return path.reverse();
  }
}

/** Small binary heap keyed by priority, for A*. */
class MinHeap {
  private ids: number[] = [];
  private pri: number[] = [];
  get size() {
    return this.ids.length;
  }
  push(id: number, p: number) {
    this.ids.push(id);
    this.pri.push(p);
    let i = this.ids.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.pri[parent] <= this.pri[i]) break;
      this.swap(i, parent);
      i = parent;
    }
  }
  pop() {
    if (!this.ids.length) return undefined;
    const top = this.ids[0];
    const lastId = this.ids.pop()!, lastP = this.pri.pop()!;
    if (this.ids.length) {
      this.ids[0] = lastId;
      this.pri[0] = lastP;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < this.ids.length && this.pri[l] < this.pri[m]) m = l;
        if (r < this.ids.length && this.pri[r] < this.pri[m]) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number) {
    [this.ids[a], this.ids[b]] = [this.ids[b], this.ids[a]];
    [this.pri[a], this.pri[b]] = [this.pri[b], this.pri[a]];
  }
}
