import * as THREE from 'three';
import { clamp, damp, wrapAngle } from '../core/math';
import { Group, groups, RAPIER, type Physics } from '../physics/Physics';

/**
 * Third-person camera. On foot it orbits the player with the mouse; in a car
 * it swings behind the direction of travel when the mouse is idle, pulls back
 * and widens FOV with speed, and never clips through buildings.
 */
export class CameraRig {
  yaw = 0; // direction the camera looks (same convention as vehicle yaw)
  pitch = 0.32;
  private dist = 6;
  private target = new THREE.Vector3();
  private shake = 0;
  private fov = 65;
  /** 0..1, sways the camera (bar drinks). */
  drunk = 0;
  /** Inside a building: pull the camera in close. */
  indoor = false;
  private swayT = 0;

  constructor(private camera: THREE.PerspectiveCamera, private physics: Physics) {}

  look(dx: number, dy: number) {
    this.yaw -= dx * 0.0025;
    this.pitch = clamp(this.pitch + dy * 0.0022, -0.25, 1.25);
  }

  addShake(amount: number) {
    this.shake = Math.min(1.2, this.shake + amount);
  }

  update(
    dt: number,
    focus: THREE.Vector3,
    mode: 'foot' | 'car',
    opts: { carYaw?: number; carSpeed?: number; velYaw?: number; mouseIdle: number; lookBack?: boolean },
  ) {
    const speed = Math.abs(opts.carSpeed ?? 0);
    let targetDist = 5.8;
    let height = 1.55;
    let targetFov = 65;
    if (mode === 'car') {
      targetDist = 8.5 + Math.min(speed, 45) * 0.07;
      height = 1.6;
      targetFov = 66 + Math.min(speed, 50) * 0.28;
      if (opts.mouseIdle > 1.2) {
        const desired = speed > 3 && opts.velYaw !== undefined ? opts.velYaw : opts.carYaw ?? this.yaw;
        const d = opts.lookBack ? desired + Math.PI : desired;
        this.yaw += wrapAngle(d - this.yaw) * damp(speed > 3 ? 3.2 : 1.2, dt);
        this.pitch += (0.22 - this.pitch) * damp(1.5, dt);
      }
    }
    if (this.indoor) {
      targetDist = 3.6;
      height = 1.45;
    }
    this.dist += (targetDist - this.dist) * damp(4, dt);
    this.fov += (targetFov - this.fov) * damp(3, dt);
    this.camera.fov = this.fov;
    this.camera.updateProjectionMatrix();

    this.target.lerp(new THREE.Vector3(focus.x, focus.y + height, focus.z), mode === 'car' ? damp(14, dt) : damp(20, dt));
    const fx = Math.cos(this.yaw), fz = -Math.sin(this.yaw);
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const dir = new THREE.Vector3(-fx * cp, sp, -fz * cp); // from target to camera
    // collision: pull the camera in front of walls
    let d = this.dist;
    const ray = new RAPIER.Ray(this.target, dir);
    const hit = this.physics.world.castRay(ray, d, true, undefined, groups(0xffff, Group.STATIC));
    if (hit) d = Math.max(1.2, hit.timeOfImpact - 0.35);
    const pos = this.target.clone().addScaledVector(dir, d);
    pos.y = Math.max(pos.y, focus.y + 0.4);
    if (this.shake > 0.001) {
      pos.x += (Math.random() - 0.5) * this.shake * 0.6;
      pos.y += (Math.random() - 0.5) * this.shake * 0.6;
      this.shake *= Math.exp(-dt * 6);
    }
    this.swayT += dt;
    if (this.drunk > 0.01) {
      const k = this.drunk;
      pos.x += Math.sin(this.swayT * 0.9) * 0.5 * k;
      pos.y += Math.sin(this.swayT * 1.3) * 0.25 * k;
    }
    this.camera.position.copy(pos);
    this.camera.lookAt(this.target);
    if (this.drunk > 0.01) this.camera.rotateZ(Math.sin(this.swayT * 0.7) * 0.12 * this.drunk);
  }
}
