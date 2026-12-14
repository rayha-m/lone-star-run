import * as THREE from 'three';
import { Group, groups, RAPIER, type Physics } from '../physics/Physics';
import type { Breakable, CityBuilder } from '../world/CityBuilder';
import type { Vehicle } from '../entities/Vehicle';
import { carDims, lampGeometries, treeGeometries } from '../render/Models';
import { flat, Palette } from '../render/Materials';
import type { Effects } from '../render/Effects';

interface Debris {
  body: RAPIER.RigidBody;
  mesh: THREE.Object3D;
  life: number;
}

/**
 * Cars snap trees and street lamps off instead of hitting an invisible wall.
 * Fast hits knock the prop over as a tumbling physics object, cost the car some
 * health and scrub off speed; slow pushes are blocked like a normal obstacle.
 */
export class Breakables {
  private debris: Debris[] = [];
  private tree = treeGeometries();
  private lamp = lampGeometries();
  private shapeCache = new Map<string, RAPIER.Cuboid>();

  constructor(
    private physics: Physics,
    private scene: THREE.Scene,
    private builder: CityBuilder,
    private effects: Effects,
  ) {}

  /** Returns total damage dealt to the player's car this step (for camera shake). */
  fixedUpdate(dt: number, vehicles: Vehicle[], playerVehicle: Vehicle | null) {
    let playerHit = 0;
    for (const v of vehicles) {
      const lv = v.body.linvel();
      const speed = Math.hypot(lv.x, lv.z);
      if (speed < 0.3) continue;
      const d = carDims(v.style.kind);
      const key = v.style.kind ?? 'sedan';
      let shape = this.shapeCache.get(key);
      if (!shape) {
        shape = new RAPIER.Cuboid(d.hx + 0.1, d.hy + 0.3, d.hz + 0.1);
        this.shapeCache.set(key, shape);
      }
      const hits: Breakable[] = [];
      this.physics.world.intersectionsWithShape(v.body.translation(), v.body.rotation(), shape, (c) => {
        const b = this.builder.breakables.get(c.handle);
        if (b && !b.broken) hits.push(b);
        return true;
      }, undefined, groups(0xffff, Group.PROP));
      for (const b of hits) {
        const p = v.position;
        const nx = b.x - p.x, nz = b.z - p.z;
        const nl = Math.hypot(nx, nz) || 1;
        const towards = (lv.x * nx + lv.z * nz) / nl; // closing speed
        if (speed > 4.5 && towards > 2) {
          this.knockOver(b, lv.x, lv.z, speed);
          const heavy = b.kind === 'tree';
          const dmg = (heavy ? 5 : 3) + speed * (heavy ? 0.55 : 0.3);
          v.damage(v.driver === 'ai' ? dmg * 0.4 : dmg);
          const keep = heavy ? 0.72 : 0.86;
          v.body.setLinvel({ x: lv.x * keep, y: lv.y, z: lv.z * keep }, true);
          if (v === playerVehicle) playerHit += dmg;
        } else if (towards > 0) {
          // slow bump: cancel the velocity component pushing into the prop
          const k = (towards * 1.2) / nl;
          v.body.setLinvel({ x: lv.x - nx * k, y: lv.y, z: lv.z - nz * k }, true);
        }
      }
    }
    for (const d of [...this.debris]) {
      d.life -= dt;
      if (d.life <= 0) {
        this.physics.world.removeRigidBody(d.body);
        this.scene.remove(d.mesh);
        this.debris = this.debris.filter((x) => x !== d);
      }
    }
    return playerHit;
  }

  private knockOver(b: Breakable, vx: number, vz: number, speed: number) {
    if (!this.builder.breakProp(b)) return;
    // visual stand-in that tumbles away
    const mesh = new THREE.Group();
    if (b.kind === 'tree') {
      const trunk = new THREE.Mesh(this.tree.trunk, flat(Palette.trunk));
      const crown = new THREE.Mesh(this.tree.crown, new THREE.MeshStandardMaterial({ color: b.color ?? '#4e8f3a', roughness: 0.9 }));
      trunk.castShadow = crown.castShadow = true;
      mesh.add(trunk, crown);
      mesh.scale.setScalar(b.scale);
    } else {
      const m = flat('#3b3f45');
      for (const g of [this.lamp.pole, this.lamp.arm]) mesh.add(new THREE.Mesh(g, m));
      mesh.add(new THREE.Mesh(this.lamp.bulb, flat('#fff3c4')));
      mesh.rotation.y = b.yaw;
    }
    this.scene.add(mesh);
    const h = b.kind === 'tree' ? 2.3 * b.scale : 3;
    const body = this.physics.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(b.x, b.y, b.z)
        .setRotation(new THREE.Quaternion().setFromEuler(mesh.rotation))
        .setLinvel(vx * 0.5, 1.5, vz * 0.5)
        .setAngularDamping(0.4),
    );
    // collider is offset upward so the body pivots around its base
    this.physics.world.createCollider(
      RAPIER.ColliderDesc.cuboid(b.kind === 'tree' ? 0.6 * b.scale : 0.12, h, b.kind === 'tree' ? 0.6 * b.scale : 0.12)
        .setTranslation(0, h, 0)
        .setDensity(b.kind === 'tree' ? 60 : 200)
        .setCollisionGroups(groups(Group.DEBRIS, Group.STATIC | Group.VEHICLE | Group.DEBRIS)),
      body,
    );
    // tip over in the direction of travel
    const axis = new THREE.Vector3(vz, 0, -vx).normalize();
    body.applyTorqueImpulse({ x: axis.x * speed * 40, y: 0, z: axis.z * speed * 40 }, true);
    this.debris.push({ body, mesh, life: 25 });
    if (this.debris.length > 16) {
      const old = this.debris.shift()!;
      this.physics.world.removeRigidBody(old.body);
      this.scene.remove(old.mesh);
    }
    const pos = new THREE.Vector3(b.x, b.y + 1, b.z);
    if (b.kind === 'lamp') this.effects.sparks(pos.setY(5.5), 14);
    else for (let i = 0; i < 6; i++) this.effects.emit(pos.clone().setY(3 + Math.random()), new THREE.Vector3((Math.random() - 0.5) * 4, 1, (Math.random() - 0.5) * 4), '#5ea844', 0.25, 1.2, 0.2);
  }

  sync() {
    for (const d of this.debris) {
      const p = d.body.translation(), q = d.body.rotation();
      d.mesh.position.set(p.x, p.y, p.z);
      d.mesh.quaternion.set(q.x, q.y, q.z, q.w);
    }
  }
}
