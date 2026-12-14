import { rng, yawFromDir } from '../core/math';
import type { AreaDef, BuildingDef, CityData, PropDef, RoadEdge, RoadKind, RoadNode, Vec2 } from './CityData';

/**
 * Procedural stand-in for downtown Austin: a street grid north of a river
 * ("Lady Bird Lake"), a capitol at the north end of Congress Ave, bridges,
 * and a lower-density south side with a park full of ramps.
 *
 * Street names follow the real layout loosely; geometry is fictional.
 * Phase 2 replaces this with an OpenStreetMap import producing the same CityData.
 */
export function buildTestCity(seed = 1836): CityData {
  const r = rng(seed);
  const nodes: RoadNode[] = [];
  const edges: RoadEdge[] = [];
  const buildings: BuildingDef[] = [];
  const areas: AreaDef[] = [];
  const props: PropDef[] = [];
  const key = (x: number, z: number) => `${x},${z}`;
  const index = new Map<string, number>();

  const node = (x: number, z: number) => {
    const k = key(x, z);
    if (!index.has(k)) {
      index.set(k, nodes.length);
      nodes.push({ id: nodes.length, x, z });
    }
    return index.get(k)!;
  };
  const road = (x1: number, z1: number, x2: number, z2: number, kind: RoadKind, name: string, width = 12) => {
    edges.push({ a: node(x1, z1), b: node(x2, z2), kind, name, width, speed: kind === 'avenue' ? 15 : 12 });
  };

  // --- north (downtown) grid --------------------------------------------
  const XN = [-270, -180, -90, 0, 90, 180, 270];
  const ZN = [-270, -180, -90, 0, 90];
  const xNames: Record<number, string> = {
    [-270]: 'Lamar Blvd', [-180]: 'Guadalupe St', [-90]: 'Lavaca St', 0: 'Congress Ave',
    90: 'Brazos St', 180: 'Red River St', 270: 'I-35 Frontage Rd',
  };
  const zNames: Record<number, string> = {
    [-270]: '15th St', [-180]: '11th St', [-90]: '6th St', 0: '4th St', 90: 'Cesar Chavez St',
  };
  for (const x of XN)
    for (let i = 0; i < ZN.length - 1; i++)
      road(x, ZN[i], x, ZN[i + 1], x === 0 ? 'avenue' : 'street', xNames[x], x === 0 ? 14 : 12);
  for (const z of ZN)
    for (let i = 0; i < XN.length - 1; i++) road(XN[i], z, XN[i + 1], z, 'street', zNames[z]);

  // --- bridges over the river --------------------------------------------
  const RIVER_Z0 = 125, RIVER_Z1 = 195;
  const ZS = [230, 320];
  const XS = [-180, -90, 0, 90, 180];
  road(0, 90, 0, 230, 'bridge', 'Congress Ave Bridge', 14);
  road(-180, 90, -180, 230, 'bridge', 'Lamar Bridge');
  road(180, 90, 180, 230, 'bridge', 'I-35 Bridge');

  // --- south grid ----------------------------------------------------------
  const xsNames: Record<number, string> = {
    [-180]: 'Barton Springs Rd', [-90]: 'S 1st St', 0: 'S Congress Ave', 90: 'East Side Dr', 180: 'S Pleasant Valley Rd',
  };
  for (const x of XS) road(x, ZS[0], x, ZS[1], x === 0 ? 'avenue' : 'street', xsNames[x], x === 0 ? 14 : 12);
  for (const z of ZS)
    for (let i = 0; i < XS.length - 1; i++)
      road(XS[i], z, XS[i + 1], z, 'street', z === 230 ? 'Riverside Dr' : 'Oltorf St');

  // capitol drive: Congress continues north into the capitol loop
  road(0, -270, 0, -300, 'avenue', 'Congress Ave', 14);

  // --- river --------------------------------------------------------------
  areas.push({
    kind: 'water',
    polygon: [[-460, RIVER_Z0], [460, RIVER_Z0 - 6], [460, RIVER_Z1 + 4], [-460, RIVER_Z1]],
  });

  // --- capitol grounds ------------------------------------------------------
  areas.push({ kind: 'park', polygon: rect(-75, -420, 75, -300) });
  props.push({ type: 'capitol', x: 0, z: -360, rot: 0 });
  for (let i = 0; i < 26; i++) {
    const x = r.range(-70, 70), z = r.range(-415, -305);
    if (Math.abs(x) < 40 && z < -320) continue;
    props.push({ type: 'tree', x, z, scale: r.range(0.9, 1.4) });
  }

  // --- blocks --------------------------------------------------------------
  const INSET = 13;
  const special: Record<string, 'park' | 'lot' | 'skip'> = {
    [key(-180, 0)]: 'park', // Republic Square
    [key(90, -90)]: 'lot',
    [key(-90, 230)]: 'lot',
    [key(-180, 230)]: 'park', // ramp park
  };
  const fillBlocks = (xs: number[], zs: number[], south: boolean) => {
    for (let i = 0; i < xs.length - 1; i++)
      for (let j = 0; j < zs.length - 1; j++) {
        const x0 = xs[i] + INSET, x1 = xs[i + 1] - INSET, z0 = zs[j] + INSET, z1 = zs[j + 1] - INSET;
        const kind = special[key(xs[i], zs[j])];
        if (kind === 'park') {
          areas.push({ kind: 'park', polygon: rect(x0, z0, x1, z1) });
          const ramps = xs[i] === -180 && south;
          const n = ramps ? 10 : 18;
          for (let t = 0; t < n; t++)
            props.push({ type: 'tree', x: r.range(x0 + 3, x1 - 3), z: r.range(z0 + 3, z1 - 3), scale: r.range(0.8, 1.5) });
          if (ramps) {
            props.push({ type: 'ramp', x: (x0 + x1) / 2, z: z0 + 25, rot: yawFromDir(0, 1) });
            props.push({ type: 'ramp', x: x0 + 15, z: (z0 + z1) / 2 + 10, rot: yawFromDir(1, 0), scale: 1.4 });
            props.push({ type: 'ramp', x: x1 - 15, z: z1 - 18, rot: yawFromDir(-1, 0) });
          }
          continue;
        }
        if (kind === 'lot') {
          areas.push({ kind: 'lot', polygon: rect(x0, z0, x1, z1) });
          const colors = ['#c0392b', '#2e86de', '#f5f6fa', '#222831', '#e1b12c', '#16a085', '#8e44ad'];
          for (let row = 0; row < 3; row++)
            for (let col = 0; col < 6; col++) {
              if (!r.chance(0.45)) continue;
              props.push({
                type: 'parkedCar', x: x0 + 8 + col * 10.5, z: z0 + 12 + row * 22,
                rot: yawFromDir(0, row % 2 ? 1 : -1), color: r.pick(colors),
              });
            }
          continue;
        }
        fillLots(x0, z0, x1, z1, south);
      }
  };

  const fillLots = (x0: number, z0: number, x1: number, z1: number, south: boolean) => {
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    // "downtown-ness": tall near Congress Ave and the river
    const d = Math.hypot(cx / 220, (cz - 20) / 160);
    const core = south ? 0 : Math.exp(-d * d * 1.6);
    const nx = r.int(1, 3), nz = r.int(1, 3);
    const w = (x1 - x0) / nx, h = (z1 - z0) / nz;
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < nz; j++) {
        const lx0 = x0 + i * w + 1.5, lx1 = x0 + (i + 1) * w - 1.5;
        const lz0 = z0 + j * h + 1.5, lz1 = z0 + (j + 1) * h - 1.5;
        const s = r.range(0, 3);
        const fp = rect(lx0 + r.range(0, s), lz0 + r.range(0, s), lx1 - r.range(0, s), lz1 - r.range(0, s));
        let height: number;
        let kind: BuildingDef['kind'];
        if (south) {
          height = r.range(5, 11);
          kind = 'shop';
        } else if (core > 0.45 && r.chance(0.7)) {
          height = r.range(40, 70) + core * r.range(20, 80);
          kind = 'tower';
        } else {
          height = r.range(8, 18) + core * r.range(5, 30);
          kind = 'office';
        }
        const palette =
          kind === 'tower'
            ? ['#9fb8c8', '#7d97ab', '#b9c6cf', '#6e8796', '#c8d3d9', '#8aa1a8']
            : kind === 'shop'
              ? ['#e8b67a', '#d97b5f', '#7fb3a6', '#f0d9a8', '#c98fb5', '#9cc0e0']
              : ['#d9c9a8', '#c7a27c', '#b5654b', '#a7a39b', '#d1bfa0', '#8f7a66'];
        buildings.push({ footprint: fp, height: Math.round(height), color: r.pick(palette), kind });
      }
  };

  fillBlocks(XN, ZN, false);
  fillBlocks(XS, ZS, true);

  // --- street trees and lamps ---------------------------------------------
  for (const e of edges) {
    if (e.kind === 'bridge') continue;
    const a = nodes[e.a], b = nodes[e.b];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const dx = (b.x - a.x) / len, dz = (b.z - a.z) / len;
    const off = e.width / 2 + 2.2;
    for (let t = 18; t < len - 18; t += 22) {
      for (const side of [-1, 1]) {
        const x = a.x + dx * t - dz * off * side, z = a.z + dz * t + dx * off * side;
        if (r.chance(0.55)) props.push({ type: 'tree', x, z, scale: r.range(0.7, 1.0) });
        else if (r.chance(0.5)) props.push({ type: 'lamp', x, z, rot: yawFromDir(dz * side, -dx * side) });
      }
    }
  }

  // parked car right next to the player spawn so driving starts immediately
  props.push({ type: 'parkedCar', x: 5.2, z: 40, rot: yawFromDir(0, -1), color: '#e24b4a' });
  props.push({ type: 'parkedCar', x: -5.2, z: -30, rot: yawFromDir(0, 1), color: '#f1c40f' });

  return {
    name: 'Austin (test grid)',
    bounds: { minX: -460, maxX: 460, minZ: -460, maxZ: 460 },
    nodes,
    edges,
    buildings,
    areas,
    props,
    spawns: {
      player: { x: 9, z: 46, rot: yawFromDir(0, -1) },
      hospital: { x: 98.5, z: -150, rot: yawFromDir(0, -1), label: 'Hospital' },
      policeStation: { x: -81.5, z: -230, rot: yawFromDir(1, 0), label: 'APD HQ' },
    },
    pois: {
      tacoTruck: { x: -81.5, z: 262, rot: 0, label: 'Taco truck' },
      dropOffNorth: { x: 188.5, z: -240, rot: 0, label: 'Drop-off' },
      garage: { x: 188.5, z: 290, rot: 0, label: 'Chop shop' },
      raceStart: { x: 3.5, z: 280, rot: yawFromDir(0, -1), label: 'Street race' },
      sportsCar: { x: 261.5, z: -60, rot: yawFromDir(0, 1), label: 'Hot wheels' },
      deliveryStart: { x: 9, z: 70, rot: 0, label: 'Taco run' },
    },
  };
}

function rect(x0: number, z0: number, x1: number, z1: number): Vec2[] {
  return [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
}
