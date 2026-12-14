import * as THREE from 'three';
import { Group, groups, RAPIER, type Physics } from '../physics/Physics';
import type { PersonModel } from './People';

/**
 * Physics ragdolls for people. When someone is hit by a car, shot or killed,
 * their model is handed to a set of Rapier bodies (torso, head, arms, legs)
 * joined at the neck, shoulders and hips. Each frame the bodies drive the
 * model: the root follows the torso, and each limb's local rotation is its
 * body's rotation relative to the torso. Once the body settles the physics is
 * freed and the model keeps its final pose.
 */

interface Part {
  body: RAPIER.RigidBody;
  group: THREE.Object3D | null; // null = torso (drives the root)
}

interface Doll {
  model: PersonModel;
  parts: Part[];
  joints: RAPIER.ImpulseJoint[];
  torsoOffset: THREE.Vector3;
  age: number;
  still: number;
}

const MAX_ACTIVE = 10;
const FILTER = groups(Group.DEBRIS, Group.STATIC | Group.VEHICLE);
const _q = new THREE.Quaternion();
const _qi = new THREE.Quaternion();
const _v = new THREE.Vector3();

export class Ragdolls {
  private dolls: Doll[] = [];
  /** Models currently (or formerly) posed by a ragdoll; their owners must not reposition them. */
  private owned = new WeakSet<PersonModel>();

  constructor(private physics: Physics) {}

  owns(m: PersonModel) {
    return this.owned.has(m);
  }

  get activeCount() {
    return this.dolls.length;
  }

  /**
   * Turn `model` into a ragdoll, launched with velocity `vel` (m/s).
   * The model's current world pose is the starting pose.
   */
  spawn(model: PersonModel, vel: THREE.Vector3, spin = 4) {
    if (this.owned.has(model)) {
      // already ragdolled: just give it another shove
      const d = this.dolls.find((x) => x.model === model);
      if (d) for (const p of d.parts) p.body.applyImpulse({ x: vel.x * p.body.mass() * 0.5, y: vel.y * p.body.mass() * 0.5, z: vel.z * p.body.mass() * 0.5 }, true);
      return;
    }
    if (this.dolls.length >= MAX_ACTIVE) this.freeze(this.dolls[0]);
    this.owned.add(model);
    const w = this.physics.world;
    const root = model.root;
    root.scale.set(1, 1, 1);
    root.updateMatrixWorld(true);
    const rootQ = root.quaternion.clone();
    const rootP = root.position.clone();

    const make = (center: THREE.Vector3, q: THREE.Quaternion, shape: RAPIER.ColliderDesc, density: number) => {
      const b = w.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(center.x, center.y, center.z)
          .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
          .setLinvel(vel.x, vel.y, vel.z)
          .setLinearDamping(0.2)
          .setAngularDamping(1.2)
          .setCcdEnabled(true),
      );
      w.createCollider(shape.setDensity(density).setFriction(0.9).setRestitution(0.05).setCollisionGroups(FILTER), b);
      return b;
    };

    // torso (incl. hips)
    const torsoOffset = new THREE.Vector3(0, 1.15, 0);
    const torsoC = rootP.clone().add(torsoOffset.clone().applyQuaternion(rootQ));
    const torso = make(torsoC, rootQ, RAPIER.ColliderDesc.capsule(0.22, 0.17), 900);
    torso.setAngvel({ x: (Math.random() - 0.5) * spin, y: (Math.random() - 0.5) * spin, z: (Math.random() - 0.5) * spin }, true);
    const parts: Part[] = [{ body: torso, group: null }];
    const joints: RAPIER.ImpulseJoint[] = [];

    // limbs hang from a pivot; their body centre sits halfway down
    const limb = (g: THREE.Object3D, half: number, radius: number, down: number, density: number) => {
      const gq = rootQ.clone().multiply(g.quaternion);
      const pivot = rootP.clone().add(g.position.clone().applyQuaternion(rootQ));
      const center = pivot.clone().add(new THREE.Vector3(0, -down, 0).applyQuaternion(gq));
      const shape = half > 0 ? RAPIER.ColliderDesc.capsule(half, radius) : RAPIER.ColliderDesc.ball(radius);
      const b = make(center, gq, shape, density);
      const a1 = g.position.clone().sub(torsoOffset); // pivot in torso frame
      joints.push(w.createImpulseJoint(RAPIER.JointData.spherical({ x: a1.x, y: a1.y, z: a1.z }, { x: 0, y: down, z: 0 }), torso, b, true));
      parts.push({ body: b, group: g });
    };
    limb(model.armL, 0.22, 0.06, 0.31, 700);
    limb(model.armR, 0.22, 0.06, 0.31, 700);
    limb(model.legL, 0.36, 0.08, 0.45, 900);
    limb(model.legR, 0.36, 0.08, 0.45, 900);
    limb(model.head, 0, 0.13, -0.08, 600);

    this.dolls.push({ model, parts, joints, torsoOffset, age: 0, still: 0 });
  }

  /** Copy body poses onto the models; retire settled ragdolls. */
  update(dt: number) {
    for (const d of [...this.dolls]) {
      // the owner removed the model from the scene: drop the physics
      if (!d.model.root.parent) {
        this.free(d);
        continue;
      }
      d.age += dt;
      const t = d.parts[0].body;
      const tq = t.rotation(), tp = t.translation();
      _q.set(tq.x, tq.y, tq.z, tq.w);
      const root = d.model.root;
      root.quaternion.copy(_q);
      _v.copy(d.torsoOffset).applyQuaternion(_q);
      root.position.set(tp.x - _v.x, tp.y - _v.y, tp.z - _v.z);
      _qi.copy(_q).invert();
      for (const p of d.parts) {
        if (!p.group) continue;
        const r = p.body.rotation();
        p.group.quaternion.copy(_qi).multiply(_q.set(r.x, r.y, r.z, r.w));
        _q.set(tq.x, tq.y, tq.z, tq.w);
      }
      const lv = t.linvel();
      d.still = Math.hypot(lv.x, lv.y, lv.z) < 0.25 ? d.still + dt : 0;
      if (d.still > 1 || d.age > 8 || tp.y < -50) this.freeze(d);
    }
  }

  /** Stop simulating but keep the model in its last pose. */
  private freeze(d: Doll) {
    this.free(d);
  }

  private free(d: Doll) {
    const w = this.physics.world;
    for (const j of d.joints) w.removeImpulseJoint(j, true);
    for (const p of d.parts) w.removeRigidBody(p.body);
    this.dolls.splice(this.dolls.indexOf(d), 1);
  }

  /** Give a model back to normal animation (e.g. the player respawning). */
  release(m: PersonModel) {
    const d = this.dolls.find((x) => x.model === m);
    if (d) this.free(d);
    this.owned.delete(m);
    for (const g of [m.armL, m.armR, m.legL, m.legR, m.head]) g.rotation.set(0, 0, 0);
  }
}
