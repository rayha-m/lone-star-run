import * as THREE from 'three';
import { Group, groups, RAPIER, type Physics } from '../physics/Physics';
import { carDims, createCarModel, wheelLayout, type CarModel, type CarStyle } from '../render/Models';
import { clamp, yawFromQuat } from '../core/math';

export interface DriveControls {
  throttle: number; // -1 (reverse) .. 1
  steer: number; // -1 (right) .. 1 (left)
  handbrake: boolean;
}

interface Tuning {
  engine: number; // N per driven wheel
  topSpeed: number; // m/s
  maxSteer: number; // rad at low speed
  grip: number; // wheel friction slip
  awd: boolean;
}

const TUNING: Record<NonNullable<CarStyle['kind']>, Tuning> = {
  sedan: { engine: 4800, topSpeed: 44, maxSteer: 0.6, grip: 2.4, awd: false },
  taxi: { engine: 4600, topSpeed: 42, maxSteer: 0.6, grip: 2.4, awd: false },
  police: { engine: 4200, topSpeed: 50, maxSteer: 0.6, grip: 2.7, awd: true },
  sports: { engine: 5200, topSpeed: 62, maxSteer: 0.55, grip: 3.0, awd: true },
  van: { engine: 5200, topSpeed: 36, maxSteer: 0.55, grip: 2.2, awd: false },
};

const SUSPENSION_REST = 0.35;
const WHEEL_RADIUS = 0.4;
const CONN_Y = -0.15;

let nextId = 1;

/**
 * Physically simulated car: a dynamic chassis plus Rapier's raycast vehicle
 * controller for suspension, tire grip and steering. Used for the player's
 * car, parked cars and police (AI fills in `controls`).
 */
export class Vehicle {
  readonly id = nextId++;
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  readonly controller: RAPIER.DynamicRayCastVehicleController;
  readonly model: CarModel;
  readonly tuning: Tuning;
  controls: DriveControls = { throttle: 0, steer: 0, handbrake: true };
  driver: 'player' | 'ai' | null = null;
  health = 100;
  onFire = 0; // seconds burning before exploding
  wrecked = false;
  sirenOn = false;
  /** Tags used by gameplay (e.g. 'mission-target'). */
  tags = new Set<string>();
  private steerSmoothed = 0;
  private sputterT = 0;
  /** True while a badly damaged engine is cutting out (HUD shows it). */
  sputtering = false;
  private pullDir = Math.random() < 0.5 ? -1 : 1;
  private sirenT = 0;
  private headlightOn = false;

  constructor(
    private physics: Physics,
    private scene: THREE.Scene,
    readonly style: CarStyle,
    x: number, y: number, z: number, yaw: number,
  ) {
    const kind = style.kind ?? 'sedan';
    this.tuning = TUNING[kind];
    const d = carDims(kind);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.body = physics.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(x, y, z)
        .setRotation(q)
        .setLinearDamping(0.05)
        .setAngularDamping(0.8)
        .setCanSleep(true)
        .setCcdEnabled(true),
    );
    this.collider = physics.world.createCollider(
      RAPIER.ColliderDesc.cuboid(d.hx, d.hy, d.hz)
        .setDensity(90)
        .setFriction(0.3)
        .setRestitution(0.1)
        .setCollisionGroups(groups(Group.VEHICLE, 0xffff))
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(100000),
      this.body,
    );
    // ballast low in the chassis keeps the car from rolling over too easily
    physics.world.createCollider(
      RAPIER.ColliderDesc.cuboid(d.hx * 0.6, 0.05, d.hz * 0.6)
        .setTranslation(0, -d.hy - 0.05, 0)
        .setDensity(1400)
        .setCollisionGroups(groups(0, 0)),
      this.body,
    );
    physics.setOwner(this.collider, this);

    this.controller = physics.world.createVehicleController(this.body);
    for (const [wx, wz] of wheelLayout(kind)) {
      this.controller.addWheel({ x: wx, y: CONN_Y, z: wz }, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 1 }, SUSPENSION_REST, WHEEL_RADIUS);
    }
    for (let i = 0; i < 4; i++) {
      this.controller.setWheelSuspensionStiffness(i, 32);
      this.controller.setWheelSuspensionCompression(i, 2.6);
      this.controller.setWheelSuspensionRelaxation(i, 3.2);
      this.controller.setWheelMaxSuspensionTravel(i, 0.3);
      this.controller.setWheelMaxSuspensionForce(i, 60000);
      this.controller.setWheelFrictionSlip(i, this.tuning.grip);
      this.controller.setWheelSideFrictionStiffness(i, 1.0);
    }

    this.model = createCarModel(style);
    scene.add(this.model.root);
    this.sync();
  }

  get position() {
    return this.body.translation();
  }

  get yaw() {
    return yawFromQuat(this.body.rotation());
  }

  /** Signed forward speed in m/s. */
  get speed() {
    return this.controller.currentVehicleSpeed();
  }

  get forward(): [number, number] {
    const y = this.yaw;
    return [Math.cos(y), -Math.sin(y)];
  }

  /** No wheel touching the ground. */
  get airborne() {
    for (let i = 0; i < 4; i++) if (this.controller.wheelIsInContact(i)) return false;
    return true;
  }

  get upright() {
    const q = this.body.rotation();
    // local +Y in world: y component
    return 1 - 2 * (q.x * q.x + q.z * q.z);
  }

  fixedUpdate(dt: number) {
    const t = this.tuning;
    const c = this.controls;
    const speed = this.speed;
    const absSpeed = Math.abs(speed);
    const dead = this.health <= 0 || this.wrecked;
    let engine = 0, brake = 0;
    // Damage hurts performance: power and top speed fall with health, and a badly
    // damaged engine sputters (random power cuts) and the car pulls to one side.
    const hp = clamp(this.health / 100, 0, 1);
    const power = 0.4 + 0.6 * hp;
    const top = t.topSpeed * (0.5 + 0.5 * hp);
    if (hp < 0.35) {
      this.sputterT -= dt;
      if (this.sputterT <= 0) {
        this.sputtering = Math.random() < 0.35 * (1 - hp / 0.35) + 0.1;
        this.sputterT = 0.15 + Math.random() * 0.5;
      }
    } else this.sputtering = false;
    if (!dead) {
      if (c.throttle > 0) {
        if (speed < -1) brake = 40 * c.throttle;
        else engine = (this.sputtering ? 0.15 : 1) * power * t.engine * c.throttle * clamp(1 - speed / top, 0, 1);
      } else if (c.throttle < 0) {
        if (speed > 1) brake = 40 * -c.throttle;
        else engine = t.engine * 0.6 * c.throttle * clamp(1 + speed / 14, 0, 1);
      } else {
        brake = this.driver ? 1.2 : 3; // rolling resistance / parked
      }
    } else brake = 6;
    if (c.handbrake) brake = Math.max(brake, this.driver ? 25 : 60);

    // steering softens with speed
    const pull = hp < 0.6 && this.driver ? (0.6 - hp) * 0.25 * this.pullDir : 0; // bent alignment
    const steerTarget = clamp(c.steer + pull, -1, 1) * t.maxSteer * (1 / (1 + absSpeed * 0.045));
    this.steerSmoothed += (steerTarget - this.steerSmoothed) * Math.min(1, dt * 10);

    for (let i = 0; i < 4; i++) {
      const front = i < 2;
      const driven = t.awd || !front;
      this.controller.setWheelEngineForce(i, driven ? engine * (t.awd ? 0.5 : 1) : 0);
      this.controller.setWheelSteering(i, front ? this.steerSmoothed : 0);
      // handbrake locks rear wheels → lower rear grip for drifting
      this.controller.setWheelBrake(i, c.handbrake && front ? brake * 0.2 : brake);
      this.controller.setWheelFrictionSlip(i, c.handbrake && !front && absSpeed > 6 ? t.grip * 0.45 : t.grip);
    }
    if (engine !== 0 || c.steer !== 0) this.body.wakeUp();
    this.controller.updateVehicle(dt, undefined, groups(0xffff, Group.STATIC | Group.VEHICLE | Group.TRAFFIC));

    // simple aerodynamic downforce + air stabilisation
    const contact = [0, 1, 2, 3].some((i) => this.controller.wheelIsInContact(i));
    if (contact) {
      const df = absSpeed * absSpeed * 1.2;
      this.body.applyImpulse({ x: 0, y: -df * dt, z: 0 }, true);
    } else {
      const av = this.body.angvel();
      this.body.setAngvel({ x: av.x * 0.985, y: av.y * 0.99, z: av.z * 0.985 }, true);
    }

    if (this.health <= 0 && !this.wrecked) this.onFire += dt;
  }

  /** Copy physics transform to the model. Call once per rendered frame. */
  sync(dt = 0) {
    const p = this.body.translation(), q = this.body.rotation();
    this.model.root.position.set(p.x, p.y, p.z);
    this.model.root.quaternion.set(q.x, q.y, q.z, q.w);
    for (let i = 0; i < 4; i++) {
      const w = this.model.wheels[i];
      const len = this.controller.wheelSuspensionLength(i) ?? SUSPENSION_REST;
      w.position.y = CONN_Y - len;
      w.rotation.y = i < 2 ? this.steerSmoothed : 0;
      const spin = w.children[0];
      spin.rotation.z = -(this.controller.wheelRotation(i) ?? 0);
    }
    const braking = this.driver !== null && (this.controls.handbrake || (this.controls.throttle < 0 && this.speed > 1));
    this.model.brakeLights.emissiveIntensity = braking ? 2.2 : this.headlightOn ? 0.6 : 0.15;
    if (this.model.siren) {
      this.sirenT += dt;
      const on = this.sirenOn;
      const ph = Math.floor(this.sirenT * 6) % 2;
      this.model.siren.red.emissiveIntensity = on && ph ? 4 : 0;
      this.model.siren.blue.emissiveIntensity = on && !ph ? 4 : 0;
    }
  }

  setHeadlights(on: boolean) {
    if (on === this.headlightOn) return;
    this.headlightOn = on;
    for (const h of this.model.headlights) (h.material as THREE.MeshStandardMaterial).emissiveIntensity = on ? 3 : 0.4;
  }

  damage(amount: number) {
    if (this.wrecked) return;
    this.health = Math.max(0, this.health - amount);
  }

  /** Put the car back on its wheels. */
  flip() {
    const p = this.body.translation();
    const yaw = this.yaw;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.body.setTranslation({ x: p.x, y: p.y + 1.5, z: p.z }, true);
    this.body.setRotation(q, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  teleport(x: number, y: number, z: number, yaw: number) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.body.setTranslation({ x, y, z }, true);
    this.body.setRotation(q, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  markWrecked() {
    this.wrecked = true;
    this.sirenOn = false;
    const burnt = new THREE.MeshStandardMaterial({ color: '#1c1a18', roughness: 1, flatShading: true });
    this.model.body.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.material = burnt;
    });
  }

  dispose() {
    this.scene.remove(this.model.root);
    this.physics.removeCollider(this.collider);
    this.physics.world.removeVehicleController(this.controller);
    this.physics.world.removeRigidBody(this.body);
  }
}
