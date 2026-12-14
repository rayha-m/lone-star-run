import * as THREE from 'three';

/**
 * Tire marks left on the road while a car slides, drifts or burns out.
 * One ring buffer of quads in a single draw call; each wheel continues its
 * own strip while it keeps skidding, and the oldest marks are reused.
 */
const MAX = 3000;
const HALF_W = 0.13;

export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private pos = new Float32Array(MAX * 4 * 3);
  private alpha = new Float32Array(MAX * 4);
  private next = 0;
  private last = new Map<string, THREE.Vector3>();
  private geo: THREE.BufferGeometry;

  constructor(scene: THREE.Scene) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    const idx = new Uint32Array(MAX * 6);
    for (let i = 0; i < MAX; i++) idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.geo = geo;
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      vertexShader: `attribute float alpha; varying float vA;
        void main(){ vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `varying float vA; void main(){ gl_FragColor = vec4(0.04,0.04,0.045, vA * 0.75); }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
  }

  /**
   * Continue (or start) the mark for wheel `key` at ground point `p`.
   * `strength` 0..1 sets how dark it is; 0 ends the strip.
   */
  add(key: string, p: THREE.Vector3, strength: number) {
    const prev = this.last.get(key);
    if (strength <= 0.05) {
      this.last.delete(key);
      return;
    }
    if (!prev) {
      this.last.set(key, p.clone());
      return;
    }
    const dx = p.x - prev.x, dz = p.z - prev.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.35) return;
    if (len > 4) {
      prev.copy(p);
      return;
    }
    const nx = (-dz / len) * HALF_W, nz = (dx / len) * HALF_W;
    const i = this.next;
    this.next = (this.next + 1) % MAX;
    const y0 = prev.y + 0.03, y1 = p.y + 0.03;
    this.pos.set([prev.x + nx, y0, prev.z + nz, prev.x - nx, y0, prev.z - nz, p.x + nx, y1, p.z + nz, p.x - nx, y1, p.z - nz], i * 12);
    const a = Math.min(1, strength);
    this.alpha.set([a, a, a, a], i * 4);
    (this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.alpha as THREE.BufferAttribute).needsUpdate = true;
    prev.copy(p);
  }

  get segments() {
    let n = 0;
    for (let i = 0; i < MAX; i++) if (this.alpha[i * 4] > 0) n++;
    return n;
  }
}
