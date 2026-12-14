import * as THREE from 'three';
import { Group, groups, RAPIER, type Physics } from '../physics/Physics';
import { animatePerson, createPersonModel, type PersonModel } from '../render/Models';
import { damp, wrapAngle } from '../core/math';
import type { Vehicle } from './Vehicle';

const HALF_HEIGHT = 0.55;
const RADIUS = 0.35;
const CENTER_Y = HALF_HEIGHT + RADIUS; // capsule center above the feet

/**
 * On-foot player: kinematic capsule driven by Rapier's character controller
 * (slopes, steps, sliding along walls), with a procedurally animated model.
 */
export class Player {
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  readonly controller: RAPIER.KinematicCharacterController;
  readonly model: PersonModel;
  vehicle: Vehicle | null = null;
  health = 100;
  facing = 0; // yaw
  grounded = false;
  private vy = 0;
  private walkPhase = 0;
  private moveAmount = 0;
  private knockback = new THREE.Vector3();

  constructor(private physics: Physics, scene: THREE.Scene, x: number, y: number, z: number, yaw: number) {
    this.body = physics.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(x, y + CENTER_Y, z),
    );
    this.collider = physics.world.createCollider(
      RAPIER.ColliderDesc.capsule(HALF_HEIGHT, RADIUS).setCollisionGroups(groups(Group.CHARACTER, Group.STATIC | Group.VEHICLE | Group.TRAFFIC | Group.PROP)),
      this.body,
    );
    physics.setOwner(this.collider, this);
    this.controller = physics.world.createCharacterController(0.05);
    this.controller.enableAutostep(0.45, 0.2, false);
    this.controller.enableSnapToGround(0.4);
    this.controller.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    this.controller.setApplyImpulsesToDynamicBodies(true);
    this.controller.setCharacterMass(80);
    this.facing = yaw;
    this.model = createPersonModel('#2e86de', '#2d3436', '#c68e6a', '#1b1b1b');
    scene.add(this.model.root);
  }

  get position() {
    const p = this.body.translation();
    return new THREE.Vector3(p.x, p.y - CENTER_Y, p.z);
  }

  get driving() {
    return this.vehicle !== null;
  }

  /**
   * move: desired horizontal direction in world space (length 0..1).
   */
  fixedUpdate(dt: number, move: THREE.Vector2, sprint: boolean, jump: boolean) {
    if (this.vehicle) return;
    const speed = sprint ? 8.5 : 4.6;
    const len = Math.min(1, move.length());
    let dx = move.x * speed, dz = move.y * speed;
    if (len > 0.05) {
      const target = Math.atan2(-move.y, move.x);
      this.facing += wrapAngle(target - this.facing) * damp(12, dt);
    }
    if (this.grounded) {
      this.vy = jump ? 6.2 : -1;
    } else {
      this.vy -= 22 * dt;
    }
    // knockback decays
    dx += this.knockback.x;
    dz += this.knockback.z;
    this.vy += this.knockback.y;
    this.knockback.multiplyScalar(Math.max(0, 1 - dt * 4));
    this.knockback.y = 0;

    const desired = { x: dx * dt, y: this.vy * dt, z: dz * dt };
    this.controller.computeColliderMovement(this.collider, desired, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, groups(0xffff, Group.STATIC | Group.VEHICLE | Group.TRAFFIC | Group.PROP));
    const m = this.controller.computedMovement();
    const p = this.body.translation();
    this.body.setNextKinematicTranslation({ x: p.x + m.x, y: p.y + m.y, z: p.z + m.z });
    this.grounded = this.controller.computedGrounded();
    const horiz = Math.hypot(m.x, m.z) / dt;
    this.moveAmount += (Math.min(1, horiz / 4.5) - this.moveAmount) * damp(10, dt);
    this.walkPhase += horiz * dt * 1.6;
  }

  hit(dirX: number, dirZ: number, strength: number) {
    this.knockback.set(dirX * strength, Math.min(8, strength * 0.4), dirZ * strength);
    this.vy = Math.min(8, strength * 0.4);
    this.grounded = false;
  }

  sync() {
    const p = this.position;
    this.model.root.position.copy(p);
    this.model.root.rotation.y = this.facing;
    this.model.root.visible = !this.vehicle;
    animatePerson(this.model, this.walkPhase, this.grounded ? this.moveAmount : 0.3);
    if (!this.grounded) {
      this.model.legL.rotation.z = 0.5;
      this.model.legR.rotation.z = -0.2;
    }
  }

  /** Find a free spot next to the car and step out. */
  exitVehicle(): boolean {
    const v = this.vehicle;
    if (!v) return false;
    const p = v.position;
    const yaw = v.yaw;
    const fx = Math.cos(yaw), fz = -Math.sin(yaw);
    const rx = -fz, rz = fx; // right side of the car
    const shape = new RAPIER.Capsule(HALF_HEIGHT, RADIUS);
    const rot = { x: 0, y: 0, z: 0, w: 1 };
    const candidates = [
      [-rx * 2.1, -rz * 2.1], [rx * 2.1, rz * 2.1], [-fx * 3.4, -fz * 3.4], [fx * 3.4, fz * 3.4],
    ];
    for (const [ox, oz] of candidates) {
      const pos = { x: p.x + ox, y: p.y + 0.6, z: p.z + oz };
      const hit = this.physics.world.intersectionWithShape(pos, rot, shape, undefined, groups(0xffff, Group.STATIC | Group.VEHICLE | Group.TRAFFIC | Group.PROP));
      if (!hit) {
        this.placeAt(pos.x, pos.y - CENTER_Y + 0.1, pos.z);
        this.facing = Math.atan2(-oz, ox);
        this.vehicle = null;
        this.collider.setEnabled(true);
        v.driver = null;
        v.controls = { throttle: 0, steer: 0, handbrake: true };
        return true;
      }
    }
    // last resort: on the roof
    this.placeAt(p.x, p.y + 1.6, p.z);
    this.vehicle = null;
    this.collider.setEnabled(true);
    v.driver = null;
    v.controls = { throttle: 0, steer: 0, handbrake: true };
    return true;
  }

  enterVehicle(v: Vehicle) {
    this.vehicle = v;
    v.driver = 'player';
    this.collider.setEnabled(false);
    this.vy = 0;
  }

  /** While driving, keep the (disabled) body attached to the car for queries. */
  followVehicle() {
    if (!this.vehicle) return;
    const p = this.vehicle.position;
    this.body.setTranslation({ x: p.x, y: p.y + 0.5, z: p.z }, true);
    this.body.setNextKinematicTranslation({ x: p.x, y: p.y + 0.5, z: p.z });
  }

  placeAt(x: number, y: number, z: number) {
    this.body.setTranslation({ x, y: y + CENTER_Y, z }, true);
    this.body.setNextKinematicTranslation({ x, y: y + CENTER_Y, z });
    this.vy = 0;
    this.knockback.set(0, 0, 0);
  }
}
