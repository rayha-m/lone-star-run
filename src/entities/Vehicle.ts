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
  /** Sideways speed (m/s, + = sliding toward local +Z). */
  lateral = 0;
  /** 0..1 how hard the tires are sliding / spinning (skid marks, smoke, screech). */
  skid = 0;
  /** In a handbrake-started drift: rear grip stays low until the car straightens. */
  drifting = false;
  /** Vertical speed of the last landing (set for one step after touching down). */
  landImpact = 0;
  /** Velocity before the latest physics step (crash direction). */
  prevVel = { x: 0, y: 0, z: 0 };
  private wasAirborne = false;
  private accLong = 0;
  private accLat = 0;
  private lastFwd = 0;
  private roll = 0;
  private pitch = 0;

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

    // sideways slide (local +Z is the axle direction)
    const lv = this.body.linvel();
    const yaw = this.yaw;
    const fwdV = lv.x * Math.cos(yaw) - lv.z * Math.sin(yaw);
    this.lateral = lv.x * Math.sin(yaw) + lv.z * Math.cos(yaw);
    // weight transfer for the body-lean visual
    this.accLong += ((fwdV - this.lastFwd) / dt - this.accLong) * Math.min(1, dt * 6);
    this.lastFwd = fwdV;
    // centripetal acceleration ≈ yaw rate × speed (+ = toward local -Z, the inside of a left turn)
    this.accLat += (this.body.angvel().y * fwdV - this.accLat) * Math.min(1, dt * 6);
    const isPlayer = this.driver === 'player';
    // drift: pulling the handbrake while turning at speed kicks the tail out; the
    // slide continues (rear grip stays low) until the car straightens or slows
    if (isPlayer && c.handbrake && absSpeed > 9 && Math.abs(c.steer) > 0.2) this.drifting = true;
    if (this.drifting && ((Math.abs(this.lateral) < 1.2 && !c.handbrake) || absSpeed < 5 || fwdV < 3 || dead)) this.drifting = false;

    // steering softens with speed, and the wheel responds more slowly when fast (feels heavier)
    const pull = hp < 0.6 && this.driver ? (0.6 - hp) * 0.25 * this.pullDir : 0; // bent alignment
    const counter = this.drifting ? 1.35 : 1; // more lock available to catch a slide
    const steerTarget = clamp(c.steer + pull, -1, 1) * t.maxSteer * counter * (1 / (1 + absSpeed * 0.045));
    const steerRate = 10 - Math.min(5, absSpeed * 0.12);
    this.steerSmoothed += (steerTarget - this.steerSmoothed) * Math.min(1, dt * steerRate);

    for (let i = 0; i < 4; i++) {
      const front = i < 2;
      const driven = t.awd || !front;
      this.controller.setWheelEngineForce(i, driven ? engine * (t.awd ? 0.5 : 1) : 0);
      this.controller.setWheelSteering(i, front ? this.steerSmoothed : 0);
      // handbrake locks rear wheels → lower rear grip for drifting
      this.controller.setWheelBrake(i, c.handbrake && front ? brake * 0.2 : brake);
      let grip = t.grip, side = 1;
      if (!front && c.handbrake && absSpeed > 6) {
        grip = t.grip * 0.45;
        side = 0.55;
      } else if (!front && this.drifting) {
        grip = t.grip * 0.8;
        side = 0.85;
      }
      this.controller.setWheelFrictionSlip(i, grip);
      this.controller.setWheelSideFrictionStiffness(i, side);
    }
    if (this.drifting && !this.airborne) {
      // arcade assist: steering swings the tail (but never past a controllable
      // rate), counter-steer catches it, and the slide keeps its momentum
      const m = this.body.mass();
      const yawRate = this.body.angvel().y;
      const opposing = Math.sign(c.steer) !== Math.sign(yawRate);
      if (Math.abs(yawRate) < 1.5 || opposing) this.body.applyTorqueImpulse({ x: 0, y: c.steer * m * 2.2 * dt, z: 0 }, true);
      // once the handbrake is released the steering sets how fast the car rotates:
      // hold the turn to keep the angle, let go or counter-steer to straighten out
      if (!c.handbrake) {
        const target = c.steer * 1.25;
        this.body.applyTorqueImpulse({ x: 0, y: (target - yawRate) * m * 3 * dt, z: 0 }, true);
      }
      if (c.throttle > 0 && fwdV > 0) {
        const f = this.forward;
        this.body.applyImpulse({ x: f[0] * m * 3 * c.throttle * dt, y: 0, z: f[1] * m * 3 * c.throttle * dt }, true);
      }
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

    // landing jolt (camera + sound) and how hard the tires are working
    this.landImpact = 0;
    if (this.wasAirborne && contact) this.landImpact = Math.max(0, -this.prevVel.y);
    this.wasAirborne = !contact;
    const slipLat = clamp((Math.abs(this.lateral) - 2.5) / 6, 0, 1);
    const burnout = this.driver && !dead && c.throttle > 0.8 && speed > -1 && speed < 7 && !c.handbrake ? 0.7 * (1 - Math.max(0, speed) / 7) : 0;
    const lock = c.handbrake && absSpeed > 5 ? Math.min(1, absSpeed / 15) : 0;
    const hardBrake = c.throttle < 0 && speed > 14 ? 0.45 : 0;
    this.skid = contact ? Math.max(slipLat, burnout, lock, hardBrake) : 0;
  }

  /** Remember the velocity before the physics step (to know where crashes come from). */
  storeVelocity() {
    const v = this.body.linvel();
    this.prevVel.x = v.x;
    this.prevVel.y = v.y;
    this.prevVel.z = v.z;
  }

  /** Copy physics transform to the model. Call once per rendered frame. */
  sync(dt = 0) {
    const p = this.body.translation(), q = this.body.rotation();
    this.model.root.position.set(p.x, p.y, p.z);
    this.model.root.quaternion.set(q.x, q.y, q.z, q.w);
    // body leans out of corners, squats when accelerating, dives when braking
    if (dt > 0) {
      const k = Math.min(1, dt * 8);
      this.roll += (clamp(this.accLat * 0.006, -0.07, 0.07) - this.roll) * k;
      this.pitch += (clamp(this.accLong * 0.006, -0.05, 0.05) - this.pitch) * k;
      this.model.body.rotation.set(this.roll, 0, this.pitch);
    }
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
