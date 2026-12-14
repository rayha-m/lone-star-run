import * as THREE from 'three';

interface Particle {
  mesh: THREE.Sprite;
  vel: THREE.Vector3;
  life: number;
  max: number;
  grow: number;
  active: boolean;
  glow: boolean;
  base: THREE.Color;
  spin: number;
}

/** A soft, slightly lumpy puff, drawn once into a canvas. */
function puffTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const blob = (x: number, y: number, r: number, a: number) => {
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(255,255,255,${a})`);
    grad.addColorStop(0.5, `rgba(255,255,255,${a * 0.45})`);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
  };
  blob(64, 64, 60, 0.75);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    blob(64 + Math.cos(a) * 22, 64 + Math.sin(a) * 22, 30, 0.35);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Pooled soft particles (camera-facing sprites): smoke, tire smoke, dust,
 * fire, sparks and explosions. Glowing particles blend additively.
 */
export class Effects {
  private pool: Particle[] = [];
  private flash: THREE.PointLight;
  private flashT = 0;
  /** 1 in daylight, lower at night so smoke doesn't glow in the dark. */
  lightLevel = 1;

  constructor(scene: THREE.Scene) {
    const tex = puffTexture();
    for (let i = 0; i < 320; i++) {
      const mesh = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: '#888', transparent: true, opacity: 1, depthWrite: false }));
      mesh.visible = false;
      scene.add(mesh);
      this.pool.push({ mesh, vel: new THREE.Vector3(), life: 0, max: 1, grow: 1, active: false, glow: false, base: new THREE.Color(), spin: 0 });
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
    // sprites are drawn at full size; the old meshes were radius 0.5 × size
    p.mesh.scale.setScalar(size * (emissive > 0 ? 1.1 : 1.6));
    p.glow = emissive > 0;
    p.base.set(color);
    if (p.glow) p.base.multiplyScalar(1 + emissive * 0.6);
    p.spin = (Math.random() - 0.5) * 1.5;
    const m = p.mesh.material;
    m.rotation = Math.random() * Math.PI * 2;
    m.blending = p.glow ? THREE.AdditiveBlending : THREE.NormalBlending;
    m.color.copy(p.base);
    if (!p.glow) m.color.multiplyScalar(this.lightLevel);
    m.opacity = p.glow ? 1 : 0.75;
    m.needsUpdate = true;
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
      const m = p.mesh.material;
      m.rotation += p.spin * dt;
      // fade in quickly, out slowly
      const fadeIn = Math.min(1, k * 8);
      m.opacity = (p.glow ? 1 : 0.7) * fadeIn * (1 - k * k);
    }
    if (this.flashT > 0) {
      this.flashT -= dt;
      this.flash.intensity = Math.max(0, (this.flashT / 0.5) * 400);
    }
  }
}
