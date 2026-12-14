import * as THREE from 'three';

interface Particle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  max: number;
  grow: number;
  active: boolean;
}

/**
 * Pooled low-poly particles: smoke, fire, sparks, explosions.
 */
export class Effects {
  private pool: Particle[] = [];
  private geo = new THREE.IcosahedronGeometry(0.5, 0);
  private flash: THREE.PointLight;
  private flashT = 0;

  constructor(scene: THREE.Scene) {
    for (let i = 0; i < 260; i++) {
      const mesh = new THREE.Mesh(
        this.geo,
        new THREE.MeshStandardMaterial({ color: '#888', transparent: true, opacity: 1, flatShading: true, depthWrite: false }),
      );
      mesh.visible = false;
      scene.add(mesh);
      this.pool.push({ mesh, vel: new THREE.Vector3(), life: 0, max: 1, grow: 1, active: false });
    }
    this.flash = new THREE.PointLight('#ffaa55', 0, 60, 1.5);
    scene.add(this.flash);
  }

  emit(pos: THREE.Vector3, vel: THREE.Vector3, color: string, size: number, life: number, grow = 1.5, emissive = 0) {
    const p = this.pool.find((x) => !x.active);
    if (!p) return;
    p.active = true;
    p.life = life;
    p.max = life;
    p.grow = grow;
    p.vel.copy(vel);
    p.mesh.position.copy(pos);
    p.mesh.scale.setScalar(size);
    p.mesh.rotation.set(Math.random() * 3, Math.random() * 3, 0);
    const m = p.mesh.material as THREE.MeshStandardMaterial;
    m.color.set(color);
    m.emissive.set(color);
    m.emissiveIntensity = emissive;
    m.opacity = 0.9;
    p.mesh.visible = true;
  }

  smoke(pos: THREE.Vector3, dark = false) {
    const v = new THREE.Vector3((Math.random() - 0.5) * 0.8, 1.5 + Math.random(), (Math.random() - 0.5) * 0.8);
    this.emit(pos, v, dark ? '#2b2b2b' : '#9a9a9a', 0.5 + Math.random() * 0.4, 2.2, 2.2);
  }

  fire(pos: THREE.Vector3) {
    const v = new THREE.Vector3((Math.random() - 0.5) * 1.2, 2 + Math.random() * 2, (Math.random() - 0.5) * 1.2);
    this.emit(pos, v, Math.random() < 0.5 ? '#ff7b1c' : '#ffc93c', 0.6 + Math.random() * 0.5, 0.7, 0.4, 2.5);
  }

  sparks(pos: THREE.Vector3, n = 6) {
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3((Math.random() - 0.5) * 8, Math.random() * 5, (Math.random() - 0.5) * 8);
      this.emit(pos, v, '#ffd27a', 0.12, 0.4, 0.2, 3);
    }
  }

  explosion(pos: THREE.Vector3) {
    for (let i = 0; i < 40; i++) {
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.9, Math.random() - 0.5).normalize();
      this.emit(pos.clone().addScaledVector(dir, 0.5), dir.multiplyScalar(6 + Math.random() * 10), i % 3 ? '#ff8a2a' : '#ffd34d', 1 + Math.random(), 0.9, 1.8, 3);
    }
    for (let i = 0; i < 22; i++) {
      const dir = new THREE.Vector3(Math.random() - 0.5, 0.5 + Math.random(), Math.random() - 0.5);
      this.emit(pos, dir.multiplyScalar(4), '#3a3a3a', 1.2 + Math.random(), 3.5, 2.5);
    }
    this.flash.position.copy(pos).add(new THREE.Vector3(0, 2, 0));
    this.flash.intensity = 400;
    this.flashT = 0.5;
  }

  update(dt: number) {
    for (const p of this.pool) {
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }
      p.vel.multiplyScalar(Math.exp(-dt * 1.5));
      p.mesh.position.addScaledVector(p.vel, dt);
      const k = 1 - p.life / p.max;
      p.mesh.scale.multiplyScalar(1 + p.grow * dt);
      (p.mesh.material as THREE.MeshStandardMaterial).opacity = 0.9 * (1 - k * k);
    }
    if (this.flashT > 0) {
      this.flashT -= dt;
      this.flash.intensity = Math.max(0, (this.flashT / 0.5) * 400);
    }
  }
}
