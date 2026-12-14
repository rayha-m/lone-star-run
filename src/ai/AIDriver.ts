import { clamp, wrapAngle, yawFromDir } from '../core/math';
import type { Vehicle } from '../entities/Vehicle';
import type { RoadGraph } from '../world/RoadGraph';
import { Group, groups, RAPIER, type Physics } from '../physics/Physics';

export interface DriveGoal {
  x: number;
  z: number;
  /** Drive straight at the goal instead of following roads. */
  direct?: boolean;
  /** Desired speed at the goal (m/s); used for racing checkpoints. */
  arriveSpeed?: number;
  aggressive?: boolean;
}

/**
 * Steering behaviour for AI-driven physics cars (police, race rivals).
 * Plans with A* over the road graph when the goal is far or out of sight,
 * then drives straight at it; detects being stuck and reverses out.
 */
export class AIDriver {
  private path: { x: number; z: number }[] = [];
  private pathGoalNode = -1;
  private replanT = 0;
  private stuckT = 0;
  private reverseT = 0;
  private reverseSteer = 1;
  private flipT = 0;
  maxSpeed = 40;

  constructor(readonly vehicle: Vehicle, private graph: RoadGraph, private physics?: Physics) {}

  /** Three feeler rays ahead: steering correction away from walls/traffic, plus distance to anything dead ahead. */
  private whiskers(speed: number) {
    if (!this.physics) return { steer: 0, block: Infinity };
    const v = this.vehicle;
    const p = v.position;
    const yaw = v.yaw;
    const len = 7 + Math.abs(speed) * 0.7;
    const res: number[] = [];
    for (const a of [0.38, 0, -0.38]) {
      const dir = { x: Math.cos(yaw + a), y: 0, z: -Math.sin(yaw + a) };
      const o = { x: p.x + Math.cos(yaw) * 2.3, y: p.y + 0.2, z: p.z - Math.sin(yaw) * 2.3 };
      const hit = this.physics.world.castRay(
        new RAPIER.Ray(o, dir), len, true, undefined, groups(0xffff, Group.STATIC | Group.TRAFFIC), undefined, v.body,
      );
      res.push(hit ? hit.timeOfImpact / len : 1);
    }
    // res[0] is the left feeler (+yaw turns left), res[2] the right one
    const steer = res[0] < 1 || res[2] < 1 ? clamp((res[0] - res[2]) * 1.6, -1, 1) : 0;
    return { steer, block: res[1] < 1 ? res[1] * len : Infinity };
  }

  update(dt: number, goal: DriveGoal) {
    const v = this.vehicle;
    const p = v.position;
    const speed = v.speed;

    // recover from being upside down
    if (v.upright < 0.35) {
      this.flipT += dt;
      if (this.flipT > 2.5) {
        v.flip();
        this.flipT = 0;
      }
    } else this.flipT = 0;

    // choose an immediate steering target
    let tx = goal.x, tz = goal.z;
    const distGoal = Math.hypot(goal.x - p.x, goal.z - p.z);
    if (!goal.direct && distGoal > 45) {
      this.replanT -= dt;
      const goalNode = this.graph.nearestNode(goal.x, goal.z).id;
      if (this.replanT <= 0 || goalNode !== this.pathGoalNode || this.path.length === 0) {
        const start = this.graph.nearestNode(p.x, p.z).id;
        this.path = this.graph.findPath(start, goalNode).map((id) => this.graph.node(id));
        this.path.push({ x: goal.x, z: goal.z });
        this.pathGoalNode = goalNode;
        this.replanT = 2;
      }
      // drop waypoints we've reached or passed
      while (this.path.length > 1) {
        const w = this.path[0];
        const d = Math.hypot(w.x - p.x, w.z - p.z);
        const n = this.path[1];
        const dn = Math.hypot(n.x - p.x, n.z - p.z);
        const segLen = Math.hypot(n.x - w.x, n.z - w.z);
        if (d < 12 || dn < segLen) this.path.shift();
        else break;
      }
      tx = this.path[0].x;
      tz = this.path[0].z;
    }

    const desiredYaw = yawFromDir(tx - p.x, tz - p.z);
    const angle = wrapAngle(desiredYaw - v.yaw);
    const distT = Math.hypot(tx - p.x, tz - p.z);

    // corner speed: slow down for sharp angles to the next waypoint
    const cornerSpeed = clamp(this.maxSpeed * (1 - Math.abs(angle) / 1.6), 9, this.maxSpeed);
    let targetSpeed = cornerSpeed;
    // anticipate the next corner: brake early enough to make the turn
    if (!goal.direct && distGoal > 45 && this.path.length >= 2) {
      const w0 = this.path[0], w1 = this.path[1];
      const turn = Math.abs(wrapAngle(yawFromDir(w1.x - w0.x, w1.z - w0.z) - yawFromDir(w0.x - p.x, w0.z - p.z)));
      const vTurn = clamp(this.maxSpeed * (1 - turn / 1.9), 10, this.maxSpeed);
      const vAllowed = Math.sqrt(vTurn * vTurn + 2 * 8 * Math.max(0, distT - 10));
      targetSpeed = Math.min(targetSpeed, vAllowed);
    }
    if (goal.arriveSpeed !== undefined && distGoal < 30) targetSpeed = Math.max(goal.arriveSpeed, targetSpeed * (distGoal / 30));

    const w = this.whiskers(speed);
    if (w.block < Infinity) targetSpeed = Math.min(targetSpeed, Math.max(6, w.block * 0.9));
    let throttle = speed < targetSpeed ? 1 : speed > targetSpeed + 4 ? -0.6 : 0.2;
    let steer = clamp(angle * 2.2 + w.steer, -1, 1);
    let handbrake = false;

    // target behind and close: reverse-turn
    if (Math.abs(angle) > 2.1 && distT < 20 && Math.abs(speed) < 8) {
      throttle = -1;
      steer = -Math.sign(angle);
    }
    // sharp turn at speed: handbrake drift
    if (Math.abs(angle) > 1.0 && speed > 18 && goal.aggressive) handbrake = true;

    // stuck detection
    if (this.reverseT > 0) {
      this.reverseT -= dt;
      throttle = -1;
      steer = this.reverseSteer;
    } else if (throttle > 0.5 && Math.abs(speed) < 1.2) {
      this.stuckT += dt;
      if (this.stuckT > 1.4) {
        this.reverseT = 1.3;
        this.reverseSteer = -Math.sign(angle || 1);
        this.stuckT = 0;
      }
    } else this.stuckT = Math.max(0, this.stuckT - dt);

    v.controls = { throttle, steer, handbrake };
  }
}
