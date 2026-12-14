/**
 * Engine-agnostic description of a city. The procedural test city and the
 * (upcoming) OpenStreetMap pipeline both produce this exact shape, so the
 * renderer, physics and AI never care where the map came from.
 *
 * Coordinates are meters. +X = east, +Z = south, Y = up. Origin is map center.
 */
export type Vec2 = [number, number];

export interface RoadNode {
  id: number;
  x: number;
  z: number;
}

export type RoadKind = 'street' | 'avenue' | 'bridge';

export interface RoadEdge {
  a: number;
  b: number;
  width: number;
  kind: RoadKind;
  name?: string;
  /** Speed limit for AI traffic, m/s. */
  speed?: number;
}

export interface BuildingDef {
  footprint: Vec2[]; // counter-clockwise or clockwise, closed implicitly
  height: number;
  color: string;
  kind?: 'office' | 'tower' | 'shop' | 'house' | 'landmark';
}

export interface AreaDef {
  polygon: Vec2[];
  kind: 'park' | 'water' | 'plaza' | 'lot';
}

export type PropType = 'tree' | 'ramp' | 'lamp' | 'parkedCar' | 'capitol';

export interface PropDef {
  type: PropType;
  x: number;
  z: number;
  rot?: number;
  scale?: number;
  color?: string;
}

export interface SpawnPoint {
  x: number;
  z: number;
  rot: number;
  label?: string;
}

export interface CityData {
  name: string;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  nodes: RoadNode[];
  edges: RoadEdge[];
  buildings: BuildingDef[];
  areas: AreaDef[];
  props: PropDef[];
  spawns: {
    player: SpawnPoint;
    hospital: SpawnPoint;
    policeStation: SpawnPoint;
  };
  /** Named points of interest used by missions. */
  pois: Record<string, SpawnPoint>;
}

export function pointInPolygon(x: number, z: number, poly: Vec2[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function distToPolygonEdge(x: number, z: number, poly: Vec2[]) {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    best = Math.min(best, distToSegment(x, z, poly[j][0], poly[j][1], poly[i][0], poly[i][1]));
  }
  return best;
}

export function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}
