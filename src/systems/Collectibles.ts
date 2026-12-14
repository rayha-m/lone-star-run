import * as THREE from 'three';
import type { RoadGraph } from '../world/RoadGraph';
import { rng } from '../core/math';

/**
 * 25 hidden golden armadillos scattered around town (the city's unofficial
 * mascot). $100 each, $5,000 bonus for all of them. Positions are seeded from
 * the road network, so every map gets its own set.
 */
export class Collectibles {
  readonly total = 25;
  found = new Set<number>();
  private items: { x: number; y: number; z: number; mesh: THREE.Group }[] = [];
  private t = 0;

  constructor(scene: THREE.Scene, graph: RoadGraph, groundY: (x: number, z: number) => number, saved: number[] = []) {
    const r = rng(25);
    const gold = new THREE.MeshPhysicalMaterial({ color: '#f5c542', metalness: 1, roughness: 0.25, emissive: '#5a3d00', emissiveIntensity: 0.4 });
    const b = graph.roadBounds;
    for (let i = 0; i < this.total; i++) {
      // tucked a few meters off the sidewalk, behind the curb line
      const s = graph.sidewalkNear(r.range(b.minX, b.maxX), r.range(b.minZ, b.maxZ), r.chance(0.5) ? 1 : -1);
      const x = s.x + Math.sin(s.rot) * 1.2, z = s.z + Math.cos(s.rot) * 1.2;
      const g = new THREE.Group();
      const body = new THREE.Mesh(new THREE.SphereGeometry(0.28, 14, 10), gold);
      body.scale.set(1.4, 0.8, 0.9);
      g.add(body);
      for (let k = -2; k <= 2; k++) {
        const band = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.025, 6, 16, Math.PI), gold);
        band.position.x = k * 0.1;
        band.rotation.y = Math.PI / 2;
        g.add(band);
      }
      const head = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.3, 8), gold);
      head.rotation.z = -Math.PI / 2;
      head.position.set(0.48, -0.05, 0);
      const tail = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.4, 6), gold);
      tail.rotation.z = Math.PI / 2;
      tail.position.set(-0.55, -0.08, 0);
      g.add(head, tail);
      const y = groundY(x, z) + 0.6;
      g.position.set(x, y, z);
      scene.add(g);
      this.items.push({ x, y, z, mesh: g });
      if (saved.includes(i)) {
        this.found.add(i);
        g.visible = false;
      }
    }
  }

  /** Returns the index picked up this frame, or -1. */
  update(dt: number, px: number, pz: number) {
    this.t += dt;
    let got = -1;
    this.items.forEach((it, i) => {
      if (this.found.has(i)) return;
      it.mesh.rotation.y += dt * 1.5;
      it.mesh.position.y = it.y + Math.sin(this.t * 2 + i) * 0.12;
      if (Math.hypot(it.x - px, it.z - pz) < 2) {
        this.found.add(i);
        it.mesh.visible = false;
        got = i;
      }
    });
    return got;
  }
}
