import * as THREE from 'three';
import { Input } from './Input';
import { clamp, wrapAngle, yawFromDir } from './math';
import { Physics, RAPIER } from '../physics/Physics';
import { Renderer } from '../render/Renderer';
import { CameraRig } from '../render/CameraRig';
import { Effects } from '../render/Effects';
import { carDims, type CarStyle } from '../render/Models';
import { CityBuilder, WATER_LEVEL } from '../world/CityBuilder';
import { RoadGraph } from '../world/RoadGraph';
import type { CityData } from '../world/CityData';
import { Player } from '../entities/Player';
import { Vehicle } from '../entities/Vehicle';
import { TrafficSystem, type TrafficCar } from '../ai/Traffic';
import { PedestrianSystem, type Hazard } from '../ai/Pedestrians';
import { PoliceSystem } from '../ai/Police';
import { MissionManager, type MissionContext } from '../systems/Missions';
import { HUD, type Blip } from '../ui/HUD';
import { Breakables } from '../systems/Breakables';
import { Places, type PlayerStats } from '../systems/Places';
import { Combat } from '../combat/Combat';
import { Arsenal, createGunModel, ITEMS, WEAPONS, WEAPON_ORDER, type ItemId, type WeaponId } from '../combat/Weapons';
import { DEFAULT_CHARACTERS, serializeCharacters, syncDoubles, type Character } from '../systems/Characters';
import { Shops, type ShopKind } from '../systems/Shops';
import { Atmosphere } from '../world/Atmosphere';
import { Collectibles } from '../systems/Collectibles';
import { GameAudio } from '../audio/Audio';
import { Ragdolls } from '../render/Ragdolls';
import { Debris, dentCar } from '../render/CarDamage';
import { SkidMarks } from '../render/SkidMarks';
import { Remote } from '../remote/Remote';

const DAY_SECONDS = 12 * 60; // one in-game day = 12 real minutes
const MPH = 2.23694;

/**
 * Top-level game: owns every system and runs the fixed-timestep loop.
 *   frame → input → N × fixedStep(1/60) → missions → sync visuals → camera → HUD → render
 */
export class Game {
  readonly physics: Physics;
  readonly renderer: Renderer;
  readonly input: Input;
  readonly city: CityData;
  readonly builder: CityBuilder;
  readonly graph: RoadGraph;
  readonly rig: CameraRig;
  readonly player: Player;
  readonly traffic: TrafficSystem;
  readonly peds: PedestrianSystem;
  readonly police: PoliceSystem;
  readonly effects: Effects;
  readonly breakables: Breakables;
  readonly places: Places;
  readonly combat: Combat;
  characters: Character[] = [];
  active = 0;
  readonly shops: Shops;
  readonly atmosphere: Atmosphere;
  readonly collectibles: Collectibles;
  private lastDistrict = '';
  readonly audio = new GameAudio();
  readonly ragdolls: Ragdolls;
  readonly debris: Debris;
  readonly skids: SkidMarks;
  readonly remote: Remote;
  /** Seconds left lying on the ground after being knocked flat. */
  private limpT = 0;
  private lastStep = 0;
  private lastStars = 0;
  private lastCash = -1;
  private lastVehicle: Vehicle | null = null;
  private tireSmokeT = 0;
  private slowT = 0;
  private crashCooldown = new WeakMap<Vehicle, number>();
  get arsenal() {
    return this.characters[this.active].arsenal;
  }
  get character() {
    return this.characters[this.active];
  }
  /** Right mouse held: over-the-shoulder aim. */
  aiming = false;
  private gunModel: THREE.Object3D | null = null;
  private gunId: WeaponId | null = null;
  private damageFlash = 0;
  private hitMarkT = 0;
  private punchT = 0;
  stats: PlayerStats = { fitness: 0, strength: 0, stamina: 1, drunk: 0 };
  private promptOverride = '';
  private routeT = 0;
  private route: [number, number][] | null = null;
  private routeColor = '#b06cff';
  readonly missions: MissionManager;
  readonly hud: HUD;
  vehicles: Vehicle[] = [];
  cash = 250;
  timeOfDay = 0.68;
  private acc = 0;
  private freezeT = 0;
  private respawnT = 0;
  private respawnTo: 'hospital' | 'policeStation' | 'bank' | null = null;
  private fpsSmooth = 60;
  private headlight: THREE.SpotLight;
  private smokeT = 0;
  private hitCooldown = 0;
  private cleanupT = 3;
  private saveT = 15;
  private everDriven = new WeakSet<Vehicle>();
  private lastFrame = performance.now();
  running = false;

  constructor(canvas: HTMLCanvasElement, physics: Physics, city: CityData, uiRoot: HTMLElement) {
    this.physics = physics;
    this.city = city;
    this.renderer = new Renderer(canvas);
    this.input = new Input(canvas);
    this.graph = new RoadGraph(city);
    this.builder = new CityBuilder(city, physics);
    this.renderer.scene.add(this.builder.build());
    this.atmosphere = new Atmosphere(city, this.graph, physics, (x, z) => this.builder.terrainHeight(x, z));
    this.renderer.scene.add(this.atmosphere.group);
    this.rig = new CameraRig(this.renderer.camera, physics);
    this.effects = new Effects(this.renderer.scene);
    this.breakables = new Breakables(physics, this.renderer.scene, this.builder, this.effects);
    this.ragdolls = new Ragdolls(physics);
    this.debris = new Debris(physics, this.renderer.scene);
    this.skids = new SkidMarks(this.renderer.scene);
    this.remote = new Remote(uiRoot, this.input);
    // browsers only allow sound after a click or key press
    const unlock = () => this.audio.unlock();
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    document.addEventListener('visibilitychange', () => {
      const c = this.audio.ctx;
      if (!c) return;
      if (document.hidden) void c.suspend();
      else void c.resume();
    });

    const s = city.spawns.player;
    this.player = new Player(physics, this.renderer.scene, s.x, 0.1, s.z, s.rot);
    this.rig.yaw = s.rot;

    for (const p of city.props) {
      if (p.type !== 'parkedCar') continue;
      const v = new Vehicle(physics, this.renderer.scene, { color: p.color ?? '#c0392b' }, p.x, 1.0, p.z, p.rot ?? 0);
      v.tags.add('parked');
      this.vehicles.push(v);
    }

    this.traffic = new TrafficSystem(physics, this.renderer.scene, this.graph);
    this.peds = new PedestrianSystem(this.renderer.scene, this.graph, (x, z) => this.builder.terrainHeight(x, z) + 0.05);
    this.peds.ragdolls = this.ragdolls;
    this.police = new PoliceSystem(physics, this.renderer.scene, this.graph, () => this.busted(), (x, z, yaw, swat) => {
      // two officers jump out beside their car
      const rx = Math.sin(yaw), rz = Math.cos(yaw);
      for (const s of [-1, 1]) this.combat.spawn('cop', x + rx * s * 2.4, z + rz * s * 2.4, swat ? 'rifle' : Math.random() < 0.3 ? 'shotgun' : 'pistol');
    });
    this.hud = new HUD(uiRoot, city);
    // mission jingles ride on the banners
    const banner = this.hud.banner.bind(this.hud);
    this.hud.banner = (t: string, sub?: string, color?: string) => {
      if (/^mission passed/i.test(t)) this.audio.ui('pass');
      else if (/^(mission failed|wasted|busted)/i.test(t)) this.audio.ui('fail');
      else if (/unlocked|golden armadillo/i.test(t)) this.audio.ui('pickup');
      banner(t, sub, color);
    };
    this.missions = new MissionManager(this.renderer.scene, this.missionContext());

    this.headlight = new THREE.SpotLight('#fff3d6', 0, 70, 0.55, 0.5, 1.2);
    this.renderer.scene.add(this.headlight, this.headlight.target);

    // load save (cash, gym stats, owned houses, stored car, time of day)
    let saved: { cash?: number; stats?: Partial<PlayerStats>; places?: ConstructorParameters<typeof Places>[1]; time?: number } = {};
    try {
      saved = JSON.parse(localStorage.getItem('lsr.save') ?? '{}') ?? {};
      const legacy = Number(localStorage.getItem('lsr.cash'));
      if (!saved.cash && legacy > 0) saved.cash = legacy;
    } catch {
      /* storage unavailable */
    }
    if (typeof saved.cash === 'number') this.cash = saved.cash;
    if (saved.stats) Object.assign(this.stats, saved.stats, { drunk: 0, stamina: 1 });
    if (typeof saved.time === 'number') this.timeOfDay = saved.time;
    this.places = new Places(this.placesHost(), saved.places);
    this.collectibles = new Collectibles(this.renderer.scene, this.graph, (x, z) => this.builder.terrainHeight(x, z), (saved as { armadillos?: number[] }).armadillos ?? []);
    // characters: from the save, or the two defaults (second one starts across town)
    const defs = DEFAULT_CHARACTERS();
    const savedChars = (saved as { characters?: Partial<Character & { arsenal: unknown }>[] }).characters ?? [];
    const alt = this.graph.sidewalkAt(0.62, 0.7);
    this.characters = defs.map((d, i) => {
      const sc = savedChars[i];
      const start = i === 0 ? { x: s.x, z: s.z, facing: s.rot } : { x: alt.x, z: alt.z, facing: alt.rot };
      return {
        ...d,
        ...(sc ? { appearance: { ...d.appearance, ...sc.appearance }, health: sc.health ?? 100, fitness: sc.fitness ?? d.fitness, strength: sc.strength ?? d.strength } : {}),
        arsenal: sc?.arsenal ? Arsenal.from(sc.arsenal) : d.arsenal,
        x: sc?.x ?? start.x, z: sc?.z ?? start.z, facing: sc?.facing ?? start.facing,
      };
    });
    this.active = Math.min(this.characters.length - 1, Number((saved as { active?: number }).active) || 0);
    const c0 = this.characters[this.active];
    this.player.setAppearance(c0.appearance);
    this.stats.fitness = c0.fitness;
    this.stats.strength = c0.strength;
    if (savedChars.length) {
      this.player.placeAt(c0.x, this.builder.terrainHeight(c0.x, c0.z) + 0.1, c0.z);
      this.player.facing = c0.facing;
    }
    this.shops = new Shops({
      cash: () => this.cash,
      spend: (n) => {
        if (this.cash < n) {
          this.hud.banner('Not enough cash', `Need $${n}`, '#ff6b6b');
          return false;
        }
        this.cash -= n;
        return true;
      },
      arsenal: () => this.arsenal,
      appearance: () => this.character.appearance,
      setAppearance: (a) => {
        this.character.appearance = { ...a };
        this.player.setAppearance(a);
        this.gunModel = null;
      },
      banner: (t, s2, c) => this.hud.banner(t, s2, c),
      save: () => this.save(),
    });
    this.combat = this.makeCombat();
    this.combat.ragdolls = this.ragdolls;
    this.combat.onShot = (w, at) => this.audio.gunshot(w, at.x, at.z);
  }

  private makeCombat() {
    return new Combat({
      physics: this.physics,
      scene: this.renderer.scene,
      effects: this.effects,
      groundY: (x, z) => this.builder.terrainHeight(x, z) + 0.02,
      peds: () => this.peds.peds,
      vehicles: () => this.allVehicles,
      playerPos: () => this.player.position,
      playerVehicle: () => this.player.vehicle,
      playerMoving: () => this.input.axis(['KeyS'], ['KeyW']) !== 0 || this.input.axis(['KeyA'], ['KeyD']) !== 0 || Math.abs(this.player.vehicle?.speed ?? 0) > 4,
      damagePlayer: (n, fx, fz) => this.damagePlayer(n, fx, fz),
      crime: (kind, witnessed) => {
        if (kind === 'shots') this.police.report('shots', witnessed);
        else if (kind === 'pedShot') this.police.report('pedHit', true);
        else if (kind === 'copShot') {
          this.police.raise(Math.max(3, this.police.displayStars));
          this.police.report('copHit', true);
        }
        this.peds.panic(this.player.position.x, this.player.position.z, 45);
      },
      knockPed: (ped, vx, vz) => this.peds.knock(ped, vx, vz),
      promoteTrafficAt: (handle) => {
        const t = this.traffic.cars.find((c) => c.collider.handle === handle);
        return t ? this.promoteTraffic(t, 0) : null;
      },
      stars: () => this.police.displayStars,
      hitMarker: () => (this.hitMarkT = 0.15),
    });
  }

  save() {
    try {
      const c = this.character;
      const p = this.player.position;
      Object.assign(c, { x: p.x, z: p.z, facing: this.player.facing, health: this.player.health, fitness: this.stats.fitness, strength: this.stats.strength });
      localStorage.setItem('lsr.save', JSON.stringify({
        cash: this.cash, stats: this.stats, places: this.places.saveData, time: this.timeOfDay, characters: serializeCharacters(this.characters), active: this.active,
        armadillos: [...this.collectibles.found],
      }));
    } catch {
      /* storage unavailable */
    }
  }

  private fade(seconds: number) {
    const el = document.getElementById('fade');
    el?.classList.add('show', 'quick');
    setTimeout(() => this.respawnT <= 0 && el?.classList.remove('show', 'quick'), seconds * 1000);
  }

  private placesHost() {
    const g = this;
    return {
      scene: this.renderer.scene,
      physics: this.physics,
      graph: this.graph,
      city: this.city,
      player: this.player,
      input: this.input,
      stats: this.stats,
      getCash: () => g.cash,
      addCash: (n: number) => {
        g.cash = Math.max(0, g.cash + n);
      },
      banner: (t: string, s?: string, c?: string) => g.hud.banner(t, s, c),
      raiseWanted: (l: number) => g.police.raise(l),
      stars: () => g.police.displayStars,
      copsCanSee: () => g.police.displayStars > 0 && g.police.seen,
      clearWanted: () => g.police.clear(),
      getTime: () => g.timeOfDay,
      setTime: (t: number) => (g.timeOfDay = t),
      save: () => g.save(),
      fade: (s: number) => g.fade(s),
      spawnCar: (style: CarStyle, x: number, z: number, yaw: number) => {
        const v = new Vehicle(g.physics, g.renderer.scene, style, x, 1.0, z, yaw);
        g.vehicles.push(v);
        return v;
      },
      removeVehicle: (v: Vehicle) => {
        v.dispose();
        g.vehicles = g.vehicles.filter((x) => x !== v);
      },
      openShop: (k: ShopKind) => g.openShop(k),
    };
  }

  /** Where the outside world is centered: the player, or the door they went through. */
  private get worldFocus() {
    return this.places.focus ?? this.player.position;
  }

  // ---------------------------------------------------------------------------
  start() {
    this.running = true;
    this.lastFrame = performance.now();
    const loop = () => {
      if (!this.running) return;
      const now = performance.now();
      const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
      this.lastFrame = now;
      this.frame(dt);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  /** Advance one rendered frame (also used by automated tests). */
  frame(dt: number) {
    this.fpsSmooth += (1 / Math.max(dt, 1e-4) - this.fpsSmooth) * 0.05;
    const inp = this.input;
    // a big crash briefly slows time
    if (this.slowT > 0) {
      this.slowT -= dt;
      dt *= 0.35;
    }
    this.remote.update(dt, this.remoteStatus());
    this.rig.look(inp.mouseDX, inp.mouseDY);
    if (inp.wasPressed('KeyP')) void this.remote.toggle();
    if (inp.wasPressed('KeyN')) this.hud.banner(this.audio.toggleMute() ? 'Sound off' : 'Sound on', 'N to toggle', '#cccccc');

    // an open shop menu takes the keyboard
    if (this.shops.kind) {
      for (let i = 0; i < 10; i++) if (inp.wasPressed(`Digit${(i + 1) % 10}`)) this.shopPick(i);
      if (inp.wasPressed('KeyE') || inp.wasPressed('Escape') || inp.wasPressed('KeyF')) this.closeShop();
      inp.endFrame(0);
    }
    if (inp.wasPressed('KeyX')) this.switchCharacter();
    // interiors / pit stops / garages first: they may use the F key
    const pr = this.respawnT <= 0 && !this.shops.kind ? this.places.update(dt, this.player.vehicle) : { prompt: '', consumedF: false };
    this.promptOverride = pr.prompt;
    if (!pr.prompt && !this.player.vehicle && !this.places.inside && !this.shops.kind) {
      const truck = this.atmosphere.truckNear(this.player.position.x, this.player.position.z);
      if (truck) {
        this.promptOverride = `E — Order from the ${truck.name.toLowerCase()} truck`;
        if (inp.wasPressed('KeyE')) this.openShop('truck');
      }
    }
    if (this.respawnT <= 0) this.handleActions(pr.consumedF);
    if (inp.wasPressed('Tab') || inp.wasPressed('KeyM')) this.toggleMissionList();
    if (inp.wasPressed('KeyO')) this.hud.banner('Graphics', this.renderer.cycleQuality().toUpperCase(), '#74b9ff');
    if (this.respawnT <= 0) this.handleCombat(dt);
    if (inp.isDown('KeyT')) this.timeOfDay = (this.timeOfDay + dt / 20) % 1;

    this.acc += dt;
    let steps = 0;
    while (this.acc >= this.physics.fixedDt && steps < 5) {
      this.fixedStep(this.physics.fixedDt);
      this.acc -= this.physics.fixedDt;
      steps++;
    }
    if (steps === 5) this.acc = 0;

    this.missions.update(dt);
    this.updateWorld(dt);
    this.syncVisuals(dt);
    this.updateCamera(dt);
    this.updateHUD(dt);
    this.updateAudio(dt);
    this.renderer.render();
    inp.endFrame(dt);
  }

  private get allVehicles() {
    return [...this.vehicles, ...this.police.units.map((u) => u.vehicle)];
  }

  // ---------------------------------------------------------------------------
  openShop(kind: ShopKind) {
    this.shops.open(kind);
    if (document.pointerLockElement) document.exitPointerLock();
    this.refreshShop();
  }

  private refreshShop() {
    this.hud.showShop(true, this.shops.title, this.shops.rows(), this.cash, (i) => this.shopPick(i));
  }

  private shopPick(i: number) {
    if (this.shops.pick(i)) this.closeShop();
    else this.refreshShop();
  }

  private closeShop() {
    this.shops.close();
    this.hud.showShop(false);
    this.input.lock();
  }

  /** Swap to the other playable character (on foot, no heat, no mission). */
  switchCharacter() {
    if (this.characters.length < 2) return;
    if (this.player.vehicle) return this.hud.banner('Can’t switch now', 'Get out of the car first', '#ff6b6b');
    if (this.places.inside) return this.hud.banner('Can’t switch now', 'Step outside first', '#ff6b6b');
    if (this.police.displayStars > 0) return this.hud.banner('Can’t switch now', 'Lose the cops first', '#ff6b6b');
    if (this.missions.active) return this.hud.banner('Can’t switch now', 'Finish or fail the mission first', '#ff6b6b');
    const cur = this.character;
    const p = this.player.position;
    Object.assign(cur, { x: p.x, z: p.z, facing: this.player.facing, health: this.player.health, fitness: this.stats.fitness, strength: this.stats.strength });
    this.active = (this.active + 1) % this.characters.length;
    const c = this.character;
    this.player.placeAt(c.x, this.builder.terrainHeight(c.x, c.z) + 0.1, c.z);
    this.player.facing = c.facing;
    this.rig.yaw = c.facing;
    this.player.health = c.health;
    this.stats.fitness = c.fitness;
    this.stats.strength = c.strength;
    this.player.setAppearance(c.appearance);
    this.gunModel = null;
    this.fade(0.8);
    this.hud.banner(c.name, c.tagline, c.color);
    this.save();
  }

  /** Player-side gunplay: weapon select, aim, fire, reload, items. */
  private handleCombat(dt: number) {
    const inp = this.input;
    const pl = this.player;
    const a = this.arsenal;
    a.update(dt);
    this.punchT = Math.max(0, this.punchT - dt);
    this.hitMarkT = Math.max(0, this.hitMarkT - dt);
    this.damageFlash = Math.max(0, this.damageFlash - dt * 1.5);
    // weapon select: Q / mouse wheel cycles, 1-5 picks
    const before = a.current;
    if (inp.wasPressed('KeyQ') || inp.wheel > 0) a.cycle(1);
    if (inp.wheel < 0) a.cycle(-1);
    if (a.current !== before) this.audio.ui('click');
    if (this.shops.kind) return;
    WEAPON_ORDER.forEach((w, i) => inp.wasPressed(`Digit${i + 1}`) && a.select(w));
    // quick-use items: 6 snack, 7 energy, 8 medkit, 9 armor
    (['snack', 'energy', 'medkit', 'armor'] as ItemId[]).forEach((it, i) => inp.wasPressed(`Digit${i + 6}`) && this.useItem(it));
    if (inp.wasPressed('KeyI')) this.toggleInventory();
    const canFight = !pl.vehicle && !this.places.inside && !this.hud.listOpen && !this.shops.kind && !this.hud.inventoryOpen;
    this.aiming = canFight && inp.isDown('Mouse2') && a.current !== 'fists';
    if (!canFight) return;
    if (inp.wasPressed('KeyR') && a.startReload()) this.audio.ui('reload');
    const def = a.def;
    const trigger = def.auto ? inp.isDown('Mouse0') : inp.wasPressed('Mouse0');
    if (!trigger) return;
    if (a.current === 'fists') {
      if (this.punchT > 0) return;
      this.punchT = 0.45;
      pl.model.armR.rotation.z = Math.PI / 2;
      if (this.combat.playerPunch(pl.position, pl.facing)) this.audio.thud(pl.position.x, pl.position.z, 0.8);
      return;
    }
    if (!a.tryFire()) {
      if (a.reloadT > 0 && inp.wasPressed('Mouse0')) this.audio.ui('empty');
      else if (a.reloadT > 0 && a.reloadT >= a.def.reload - 0.02) this.audio.ui('reload');
      return;
    }
    this.audio.gunshot(a.current, pl.position.x, pl.position.z);
    // aim point: whatever is under the crosshair (screen center)
    const cam = this.renderer.camera;
    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    const aimPt = cam.position.clone().addScaledVector(dir, def.range);
    const hit = this.physics.world.castRay(new RAPIER.Ray(cam.position, dir), def.range, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, pl.body);
    if (hit) aimPt.copy(cam.position).addScaledVector(dir, hit.timeOfImpact);
    pl.facing = this.rig.yaw;
    const f = [Math.cos(pl.facing), -Math.sin(pl.facing)];
    const muzzle = pl.position.clone().add(new THREE.Vector3(f[0] * 0.75 + f[1] * 0.25, 1.45, f[1] * 0.75 - f[0] * 0.25));
    this.combat.playerShoot(def, muzzle, aimPt, this.aiming);
    this.rig.addShake(a.current === 'shotgun' ? 0.25 : 0.06);
  }

  useItem(it: ItemId) {
    const a = this.arsenal;
    if ((a.items[it] ?? 0) <= 0) {
      this.hud.banner(`No ${ITEMS[it].name.toLowerCase()}s`, 'Buy them at a 24/7 store or Lone Star Arms', '#ff6b6b');
      return;
    }
    a.items[it]--;
    if (it === 'snack') this.player.health = Math.min(100, this.player.health + 25);
    if (it === 'energy') this.stats.stamina = 1;
    if (it === 'medkit') this.player.health = 100;
    if (it === 'armor') a.armor = 100;
    this.hud.banner(ITEMS[it].name, ITEMS[it].desc, '#7ee787');
    this.save();
  }

  damagePlayer(amount: number, fromX: number, fromZ: number) {
    if (this.respawnT > 0) return;
    this.remote.buzz(40 + amount * 4);
    let dmg = amount * (1 - this.stats.strength * 0.3);
    const a = this.arsenal;
    if (a.armor > 0) {
      const absorbed = Math.min(a.armor, dmg * 0.7);
      a.armor -= absorbed;
      dmg -= absorbed;
    }
    this.player.health -= dmg;
    this.damageFlash = Math.min(1, this.damageFlash + dmg / 25);
    this.hud.damageFrom(Math.atan2(-(fromZ - this.player.position.z), fromX - this.player.position.x) - this.rig.yaw);
    if (this.player.health <= 0) this.wasted();
  }

  private toggleInventory() {
    const a = this.arsenal;
    const open = !this.hud.inventoryOpen;
    if (open && document.pointerLockElement) document.exitPointerLock();
    this.hud.showInventory(open, {
      weapons: WEAPON_ORDER.filter((w) => a.owned.has(w)).map((w) => ({
        id: w, name: WEAPONS[w].name, ammo: WEAPONS[w].mag ? `${a.mag[w] ?? 0} / ${a.reserve[w] ?? 0}` : '', current: a.current === w, key: String(WEAPON_ORDER.indexOf(w) + 1),
      })),
      items: (Object.keys(ITEMS) as ItemId[]).map((it, i) => ({ id: it, name: ITEMS[it].name, desc: ITEMS[it].desc, count: a.items[it] ?? 0, key: String(i + 6) })),
      armor: Math.round(a.armor),
      cash: this.cash,
    }, (kind, id) => {
      if (kind === 'weapon') a.select(id as WeaponId);
      else this.useItem(id as ItemId);
      this.toggleInventory();
      this.toggleInventory();
    });
  }

  private toggleMissionList(force?: boolean) {
    const open = force ?? !this.hud.listOpen;
    const p = this.worldFocus;
    const rows = this.missions.missions.map((m) => ({
      id: m.id, title: m.title, blurb: m.blurb, pay: m.pay, color: m.color, arc: m.arc ?? '',
      locked: this.missions.locked(m) ? (this.missions.byId.get(m.requires!)?.title ?? '') : '',
      dist: Math.hypot(m.start.x - p.x, m.start.z - p.z), done: this.missions.completed.has(m.id), tracked: this.missions.tracked === m.id,
    })).sort((a, b) => Number(!!a.locked) - Number(!!b.locked) || Number(a.done) - Number(b.done) || a.dist - b.dist);
    if (open && document.pointerLockElement) document.exitPointerLock();
    this.hud.showMissionList(open, rows, (id) => {
      if (rows.find((r) => r.id === id)?.locked) return;
      this.missions.tracked = this.missions.tracked === id ? null : id;
      this.routeT = 0;
      this.toggleMissionList(true);
    });
  }

  private handleActions(skipF = false) {
    const inp = this.input;
    const pl = this.player;
    if (this.places.inside) return;
    if (!skipF && (inp.wasPressed('KeyF') || inp.wasPressed('Enter'))) {
      if (pl.vehicle) {
        if (Math.abs(pl.vehicle.speed) < 12) pl.exitVehicle();
      } else {
        const target = this.nearestEnterable();
        if (target) this.enter(target);
      }
    }
    if (inp.wasPressed('KeyR') && pl.vehicle) {
      if (pl.vehicle.upright < 0.6) pl.vehicle.flip();
      else this.radioBanner(this.audio.radio.next());
    }
    if (inp.wasPressed('KeyH')) document.getElementById('help')?.classList.toggle('show');
  }

  private nearestEnterable(): { kind: 'vehicle'; v: Vehicle } | { kind: 'traffic'; t: TrafficCar } | null {
    const p = this.player.position;
    let best: { kind: 'vehicle'; v: Vehicle } | { kind: 'traffic'; t: TrafficCar } | null = null;
    let bd = 4.2;
    for (const v of this.allVehicles) {
      if (v.wrecked || v.driver === 'player') continue;
      const d = Math.hypot(v.position.x - p.x, v.position.z - p.z) - 1.2;
      if (d < bd) {
        bd = d;
        best = { kind: 'vehicle', v };
      }
    }
    const t = this.traffic.nearest(p.x, p.z, bd + 1.2);
    if (t && Math.hypot(t.pos.x - p.x, t.pos.y - p.z) - 1.2 < bd) best = { kind: 'traffic', t };
    return best;
  }

  private enter(target: NonNullable<ReturnType<Game['nearestEnterable']>>) {
    let v: Vehicle;
    if (target.kind === 'traffic') {
      v = this.promoteTraffic(target.t, 0);
      this.police.report('carjack', this.copsNear(60));
      this.peds.panic(v.position.x, v.position.z, 25);
    } else {
      v = target.v;
      if (this.police.isPolice(v)) {
        this.police.release(v);
        this.vehicles.push(v);
        this.police.report('copHit', true);
      } else if (v.driver === 'ai') {
        this.police.report('carjack', true);
      }
    }
    v.controls.handbrake = false;
    v.body.wakeUp();
    this.player.enterVehicle(v);
    this.everDriven.add(v);
  }

  /** Swap a kinematic traffic car for a fully simulated Vehicle. */
  promoteTraffic(t: TrafficCar, speed: number) {
    const v = new Vehicle(this.physics, this.renderer.scene, t.style, t.pos.x, 0.95, t.pos.y, t.yaw);
    const f = [Math.cos(t.yaw), -Math.sin(t.yaw)];
    v.body.setLinvel({ x: f[0] * speed, y: 0, z: f[1] * speed }, true);
    v.controls = { throttle: 0, steer: 0, handbrake: false };
    this.traffic.remove(t);
    this.vehicles.push(v);
    return v;
  }

  private copsNear(r: number) {
    const p = this.player.position;
    return this.police.units.some((u) => Math.hypot(u.vehicle.position.x - p.x, u.vehicle.position.z - p.z) < r);
  }

  // ---------------------------------------------------------------------------
  private fixedStep(dt: number) {
    const inp = this.input;
    const pl = this.player;
    const frozen = this.freezeT > 0 || this.respawnT > 0;
    this.freezeT = Math.max(0, this.freezeT - dt);

    if (pl.vehicle) {
      const throttle = frozen ? 0 : inp.axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']);
      // drunk driving: the wheel drifts
      const wobble = this.stats.drunk * Math.sin(performance.now() / 700) * 0.45;
      const steer = frozen ? 0 : clamp(inp.axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']) + wobble, -1, 1);
      pl.vehicle.controls = { throttle, steer, handbrake: inp.isDown('Space') || frozen };
    } else {
      const fwd = frozen ? 0 : inp.axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']);
      const right = frozen ? 0 : inp.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']);
      const y = this.rig.yaw;
      const fx = Math.cos(y), fz = -Math.sin(y);
      const move = new THREE.Vector2(fx * fwd + -fz * right, fz * fwd + fx * right);
      if (move.lengthSq() > 1) move.normalize();
      if (this.stats.drunk > 0.05 && move.lengthSq() > 0.01) move.rotateAround(new THREE.Vector2(), Math.sin(performance.now() / 500) * 0.5 * this.stats.drunk);
      // stamina: sprinting drains it (slower with gym fitness), walking/standing refills it
      const wantSprint = inp.isDown('ShiftLeft') || inp.isDown('ShiftRight');
      const sprinting = wantSprint && move.lengthSq() > 0.01 && this.stats.stamina > 0.02;
      if (sprinting) this.stats.stamina = Math.max(0, this.stats.stamina - dt * (0.2 - this.stats.fitness * 0.14));
      else this.stats.stamina = Math.min(1, this.stats.stamina + dt * (0.12 + this.stats.fitness * 0.1));
      pl.fixedUpdate(dt, move, sprinting, inp.isDown('Space') && !frozen);
    }

    for (const v of this.allVehicles) v.fixedUpdate(dt);

    const ppos = this.worldFocus;
    const obstacles: { x: number; z: number; yaw: number | null }[] = this.allVehicles.map((v) => ({ x: v.position.x, z: v.position.z, yaw: Math.abs(v.speed) > 2 ? v.yaw : null }));
    if (!pl.vehicle) obstacles.push({ x: ppos.x, z: ppos.z, yaw: null });
    for (const p of this.peds.peds) if (p.state !== 'down') obstacles.push({ x: p.pos.x, z: p.pos.z, yaw: null });
    this.traffic.fixedUpdate(dt, ppos, obstacles);
    if (!this.places.inside) this.combat.fixedUpdate(dt);

    const hazards: Hazard[] = [];
    for (const v of this.allVehicles) {
      const lv = v.body.linvel();
      if (Math.hypot(lv.x, lv.z) < 3) continue;
      const d = carDims(v.style.kind);
      hazards.push({ x: v.position.x, z: v.position.z, vx: lv.x, vz: lv.z, yaw: v.yaw, hx: d.hx, hz: d.hz, byPlayer: v.driver === 'player' });
    }
    const knocked = this.peds.fixedUpdate(dt, ppos, hazards);
    for (const k of knocked) {
      if (k.byPlayer) {
        this.police.report('pedHit', true);
        this.rig.addShake(0.25);
        this.remote.buzz(60);
      }
      this.audio.thud(k.ped.pos.x, k.ped.pos.z);
      this.peds.panic(k.ped.pos.x, k.ped.pos.z, 30);
    }

    const tv = pl.vehicle ? pl.vehicle.body.linvel() : { x: 0, z: 0 };
    const stopped = !pl.vehicle || Math.abs(pl.vehicle.speed) < 2.5;
    if (this.respawnT <= 0 && !this.places.inside) this.police.fixedUpdate(dt, ppos, { x: tv.x, z: tv.z }, stopped, !pl.vehicle);

    for (const v of this.allVehicles) v.storeVelocity();
    this.physics.step();
    pl.followVehicle();
    this.handleContacts();
    const propHit = this.breakables.fixedUpdate(dt, this.allVehicles, pl.vehicle);
    if (propHit > 0) {
      this.rig.addShake(Math.min(0.5, propHit / 25));
      const pvp = pl.vehicle?.position ?? pl.position;
      this.audio.snap(pvp.x, pvp.z);
      this.remote.buzz(80);
    }
    this.checkPlayerHits(dt);
  }

  private handleContacts() {
    const pv = this.player.vehicle;
    const now = performance.now() / 1000;
    for (const c of this.physics.takeContacts()) {
      const oa = this.physics.ownerOf(c.a), ob = this.physics.ownerOf(c.b);
      for (const [self, other, otherHandle] of [[oa, ob, c.b], [ob, oa, c.a]] as const) {
        if (!(self instanceof Vehicle)) continue;
        // calibrated: ~60 kN per m/s of impact speed; < ~3 m/s does nothing
        const dmg = clamp((c.force - 150000) / 32000, 0, 50);
        // visible damage + sound, at most a few times a second per car (contacts repeat while pushing)
        if (dmg > 2 && now - (this.crashCooldown.get(self) ?? -1) > 0.3) {
          this.crashCooldown.set(self, now);
          this.crashVisuals(self, otherHandle, dmg);
        }
        // AI cars are tougher so chases/races last; cop rams hurt the player less than walls do
        const copRam = other instanceof Vehicle && this.police.isPolice(other);
        if (dmg > 0) self.damage(self.driver === 'ai' && !self.tags.has('fragile') ? dmg * 0.4 : copRam ? dmg * 0.45 : dmg);
        if (self === pv) {
          if (dmg > 1) {
            this.rig.addShake(Math.min(0.8, dmg / 20));
            this.effects.sparks(new THREE.Vector3(self.position.x, self.position.y, self.position.z).add(new THREE.Vector3(...[self.forward[0] * 2, 0, self.forward[1] * 2])), 5);
          }
          if (isTraffic(other) && c.force > 120000) {
            const t = other as TrafficCar;
            if (this.traffic.cars.includes(t)) {
              this.promoteTraffic(t, t.speed * 0.5);
              this.police.report('crash', this.copsNear(45));
            }
          }
          if (other instanceof Vehicle && this.police.isPolice(other) && c.force > 250000) {
            // only counts if the player rammed the cop, not the other way round
            const lv = self.body.linvel(), op = other.position, sp = self.position;
            const towards = lv.x * (op.x - sp.x) + lv.z * (op.z - sp.z);
            if (towards > 0 && Math.abs(self.speed) > 6) this.police.report('copHit', true);
          }
        }
      }
    }
  }

  /** Dent the car where it was hit, break parts off, sparks + crash sound. */
  private crashVisuals(v: Vehicle, otherHandle: number, dmg: number) {
    const w = this.physics.world;
    const other = w.getCollider(otherHandle);
    let local: THREE.Vector3 | null = null;
    if (other) {
      w.contactPair(v.collider, other, (m, flipped) => {
        if (local || m.numContacts() === 0) return;
        const p = flipped ? m.localContactPoint2(0) : m.localContactPoint1(0);
        if (p) local = new THREE.Vector3(p.x, p.y, p.z);
      });
    }
    const d = carDims(v.style.kind);
    if (!local) {
      // fall back to the direction the car was travelling relative to what it hit
      const ov = this.physics.ownerOf(otherHandle);
      const rv = new THREE.Vector3(v.prevVel.x, 0, v.prevVel.z);
      if (ov instanceof Vehicle) rv.sub(new THREE.Vector3(ov.prevVel.x, 0, ov.prevVel.z));
      if (rv.lengthSq() < 0.01) rv.set(v.forward[0], 0, v.forward[1]);
      const q = v.body.rotation();
      rv.applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w).invert()).normalize();
      const k = Math.min(d.hx / Math.abs(rv.x || 1e-6), d.hz / Math.abs(rv.z || 1e-6));
      local = rv.multiplyScalar(k);
    }
    const lp = local as THREE.Vector3;
    lp.y = clamp(lp.y, -0.2, 0.5);
    const off = dentCar(v.model, lp, dmg, d.hx);
    const q = v.body.rotation();
    const quat = new THREE.Quaternion(q.x, q.y, q.z, q.w);
    const lv = v.body.linvel();
    for (const o of off) {
      const out = o.position.clone().setY(0).normalize().applyQuaternion(quat);
      this.debris.add(o, new THREE.Vector3(lv.x * 0.6 + out.x * 4, 2 + Math.random() * 2, lv.z * 0.6 + out.z * 4));
    }
    const p = v.position;
    const wp = lp.clone().applyQuaternion(quat).add(new THREE.Vector3(p.x, p.y, p.z));
    this.effects.sparks(wp, Math.min(14, 3 + Math.round(dmg / 3)));
    this.audio.crash(dmg, wp.x, wp.z);
    if (v === this.player.vehicle) {
      this.remote.buzz(60 + dmg * 8);
      if (dmg > 22) this.slowT = 0.25;
    }
  }

  /** Cars hitting the player on foot. */
  private checkPlayerHits(dt: number) {
    const pl = this.player;
    this.hitCooldown = Math.max(0, this.hitCooldown - dt);
    if (pl.vehicle || this.hitCooldown > 0 || this.respawnT > 0) return;
    const p = pl.position;
    const test = (x: number, z: number, yaw: number, vx: number, vz: number, kind: CarStyle['kind']) => {
      const sp = Math.hypot(vx, vz);
      if (sp < 5) return false;
      const d = carDims(kind);
      const fx = Math.cos(yaw), fz = -Math.sin(yaw);
      const dx = p.x - x, dz = p.z - z;
      if (Math.abs(dx * fx + dz * fz) < d.hx + 0.5 && Math.abs(-dx * fz + dz * fx) < d.hz + 0.5 && Math.abs(p.y + 0.9 - 1) < 2.5) {
        pl.hit(vx / sp, vz / sp, sp * 0.7);
        pl.health -= sp * 2.2 * (1 - this.stats.strength * 0.4); // gym strength = tougher
        this.hitCooldown = 1;
        this.rig.addShake(0.6);
        this.audio.thud(p.x, p.z, 1.3);
        this.remote.buzz(200);
        if (sp > 8) this.knockPlayerFlat(new THREE.Vector3(vx * 0.9, 3 + sp * 0.25, vz * 0.9), 2.8);
        return true;
      }
      return false;
    };
    for (const v of this.allVehicles) {
      const lv = v.body.linvel();
      if (test(v.position.x, v.position.z, v.yaw, lv.x, lv.z, v.style.kind)) break;
    }
    for (const t of this.traffic.cars) {
      const f = [Math.cos(t.yaw), -Math.sin(t.yaw)];
      if (test(t.pos.x, t.pos.y, t.yaw, f[0] * t.speed, f[1] * t.speed, t.style.kind)) break;
    }
    if (pl.health <= 0) this.wasted();
  }

  // ---------------------------------------------------------------------------
  private updateWorld(dt: number) {
    this.timeOfDay = (this.timeOfDay + dt / DAY_SECONDS) % 1;
    this.renderer.tick(dt);
    this.atmosphere.update(dt, this.timeOfDay, this.renderer.night, performance.now() / 1000);
    if (!this.places.inside) {
      const pp0 = this.player.position;
      if (this.collectibles.update(dt, pp0.x, pp0.z) >= 0) {
        const n = this.collectibles.found.size;
        const all = n >= this.collectibles.total;
        this.cash += all ? 5100 : 100;
        this.hud.banner(`Golden armadillo ${n}/${this.collectibles.total}`, all ? 'You found them all! +$5,100' : '+$100', '#f5c542');
        this.save();
      }
    }
    const fp = this.worldFocus;
    const district = this.places.inside ? this.lastDistrict : this.atmosphere.districtAt(fp.x, fp.z);
    if (district !== this.lastDistrict) {
      if (this.lastDistrict) this.hud.areaName(district);
      this.lastDistrict = district;
    }
    this.builder.animate(performance.now() / 1000);
    // drinks wear off over ~2 minutes; gym strength shows in the player's build
    this.stats.drunk = Math.max(0, this.stats.drunk - dt / 120);
    this.rig.drunk = this.stats.drunk;
    const bulk = 1 + this.stats.strength * 0.45;
    this.player.model.torso.scale.set(1 + this.stats.strength * 0.25, 1, bulk);
    for (const a of [this.player.model.armL, this.player.model.armR]) a.scale.set(bulk, 1, bulk);
    this.places.syncLights();
    this.saveT -= dt;
    if (this.saveT <= 0) {
      this.saveT = 15;
      this.save();
    }
    this.renderer.setTimeOfDay(this.timeOfDay);
    this.builder.setNight(this.renderer.night);
    const lights = this.renderer.night > 0.45;
    for (const v of this.allVehicles) v.setHeadlights(lights && v.driver !== null);
    this.traffic.setHeadlights(lights);
    this.effects.lightLevel = 1 - this.renderer.night * 0.75;
    this.effects.update(dt);

    // damaged cars smoke, burn and explode
    this.smokeT -= dt;
    const emit = this.smokeT <= 0;
    if (emit) this.smokeT = 0.12;
    for (const v of [...this.allVehicles]) {
      const p = v.position;
      const hood = new THREE.Vector3(p.x + v.forward[0] * 1.6, p.y + 0.6, p.z + v.forward[1] * 1.6);
      if (v.wrecked) {
        if (emit && Math.random() < 0.3) this.effects.smoke(hood, true);
        continue;
      }
      if (emit && v.health < 35 && v.health > 0) this.effects.smoke(hood, v.health < 15);
      if (v.health <= 0) {
        if (emit) {
          this.effects.fire(hood);
          this.effects.smoke(hood, true);
        }
        if (v.onFire > 5) this.explode(v);
      }
      // sinking in the river
      if (p.y < WATER_LEVEL - 0.4 && this.builder.isWater(p.x, p.z) && !v.wrecked) {
        v.health = Math.min(v.health, 0.0001);
        v.onFire = -1e9; // drowned engines don't explode
        if (v === this.player.vehicle) this.player.exitVehicle();
      }
    }

    // clean up abandoned cars far from the player
    this.cleanupT -= dt;
    if (this.cleanupT <= 0) {
      this.cleanupT = 3;
      const pp0 = this.player.position;
      for (const v of [...this.vehicles]) {
        if (v === this.player.vehicle || v.tags.has('parked') || v.tags.has('mission') || v.driver === 'ai') continue;
        const d = Math.hypot(v.position.x - pp0.x, v.position.z - pp0.z);
        if (d > 260 || (v.wrecked && d > 120)) {
          v.dispose();
          this.vehicles = this.vehicles.filter((x) => x !== v);
        }
      }
    }

    // player in water
    const pp = this.player.position;
    if (!this.player.vehicle && pp.y < WATER_LEVEL - 0.6 && this.respawnT <= 0) {
      this.hud.banner('You can’t swim', 'Lady Bird Lake is for kayaks', '#4aa3ff');
      this.startRespawn('bank', 1.5);
    }
    if (this.player.vehicle?.wrecked) {
      this.player.exitVehicle();
    }

    // respawn sequence (busted / wasted)
    if (this.respawnT > 0) {
      this.respawnT -= dt;
      if (this.respawnT <= 0) this.respawn();
    }
  }

  private explode(v: Vehicle) {
    const p = v.position;
    const pos = new THREE.Vector3(p.x, p.y, p.z);
    this.effects.explosion(pos);
    this.audio.explosion(pos.x, pos.z);
    v.markWrecked();
    v.body.applyImpulse({ x: 0, y: v.body.mass() * 7, z: 0 }, true);
    v.body.applyTorqueImpulse({ x: v.body.mass() * 2, y: 0, z: v.body.mass() * 1.5 }, true);
    const pp = this.player.position;
    const dPlayer = pos.distanceTo(pp);
    this.rig.addShake(clamp(1.4 - dPlayer / 40, 0, 1.2));
    if (this.player.vehicle === v) {
      this.player.exitVehicle();
      this.player.health = 0;
      this.wasted();
    } else if (!this.player.vehicle && dPlayer < 7) {
      const dx = pp.x - pos.x, dz = pp.z - pos.z, l = Math.hypot(dx, dz) || 1;
      this.player.hit(dx / l, dz / l, 14);
      this.player.health -= 70 * (1 - dPlayer / 7) + 15;
      if (this.player.health <= 0) this.wasted();
    }
    for (const o of this.allVehicles) {
      if (o === v) continue;
      const op = o.position;
      const d = Math.hypot(op.x - p.x, op.z - p.z);
      if (d < 9) {
        o.damage(70 * (1 - d / 9));
        o.body.applyImpulse({ x: ((op.x - p.x) / d) * o.body.mass() * 6, y: o.body.mass() * 3, z: ((op.z - p.z) / d) * o.body.mass() * 6 }, true);
      }
    }
    this.peds.panic(p.x, p.z, 45);
    if (this.everDriven.has(v)) this.police.report('explosion', this.copsNear(80));
  }

  private busted() {
    if (this.respawnT > 0) return;
    this.hud.banner('BUSTED', 'APD took you downtown', '#4aa3ff');
    this.missions.abort('You got busted.');
    this.startRespawn('policeStation', 3.5);
    this.freezeT = 3.5;
  }

  /** The player goes limp (ragdoll) for a few seconds, then gets back up. */
  private knockPlayerFlat(vel: THREE.Vector3, seconds: number) {
    const pl = this.player;
    if (pl.vehicle || this.places.inside) return;
    this.ragdolls.spawn(pl.model, vel, 5);
    pl.limp = true;
    this.limpT = seconds;
    this.freezeT = Math.max(this.freezeT, seconds);
  }

  private getUp() {
    const pl = this.player;
    if (!pl.limp) return;
    const r = pl.model.root.position;
    const x = r.x, z = r.z;
    this.ragdolls.release(pl.model);
    pl.limp = false;
    this.limpT = 0;
    this.freezeT = 0;
    if (this.respawnT <= 0) pl.placeAt(x, this.builder.terrainHeight(x, z) + 0.15, z);
  }

  private wasted() {
    if (this.respawnT > 0) return;
    if (!this.player.vehicle && !this.player.limp) this.knockPlayerFlat(new THREE.Vector3(0, 1, 0), 99);
    this.hud.banner('WASTED', 'Brackenridge ER patched you up', '#ff5050');
    this.missions.abort('You got wasted.');
    this.startRespawn('hospital', 3.5);
  }

  private startRespawn(to: 'hospital' | 'policeStation' | 'bank', t: number) {
    this.respawnTo = to;
    this.respawnT = t;
    document.getElementById('fade')?.classList.add('show');
  }

  private respawn() {
    const to = this.respawnTo;
    const pl = this.player;
    this.getUp();
    if (pl.vehicle) pl.exitVehicle();
    if (to === 'bank') {
      const pp = pl.position;
      const n = this.graph.nearestNode(pp.x, pp.z, (n) => this.builder.isWater(n.x, n.z));
      pl.placeAt(n.x + 8, 0.2, n.z + 8);
    } else {
      const s = to === 'hospital' ? this.city.spawns.hospital : this.city.spawns.policeStation;
      pl.placeAt(s.x, 0.2, s.z);
      pl.facing = s.rot;
      this.rig.yaw = s.rot;
      const fee = Math.min(500, Math.round(this.cash * 0.1));
      this.cash -= fee;
      this.police.clear();
      this.police.removeAll();
      pl.health = 100;
      if (fee > 0) this.hud.banner(to === 'hospital' ? 'Hospital bill' : 'Bail posted', `-$${fee}`, '#cccccc');
    }
    this.respawnTo = null;
    document.getElementById('fade')?.classList.remove('show');
  }

  // ---------------------------------------------------------------------------
  private syncVisuals(dt: number) {
    for (const v of this.allVehicles) v.sync(dt);
    this.player.sync();
    this.traffic.sync();
    this.peds.sync(this.renderer.camera.position);
    this.breakables.sync();
    this.combat.sync();
    this.ragdolls.update(dt);
    this.debris.update(dt);
    if (this.limpT > 0 && this.limpT < 90) {
      this.limpT -= dt;
      if (this.limpT <= 0) this.getUp();
    }
    this.tireFx(dt);
    this.footsteps();
    syncDoubles(this.renderer.scene, this.characters, this.active, (x, z) => this.builder.terrainHeight(x, z));
    // the gun in the player's hand follows the selected weapon
    if (this.gunId !== this.arsenal.current || this.gunModel?.parent !== this.player.model.hand) {
      this.gunModel?.removeFromParent();
      this.gunModel = createGunModel(this.arsenal.current);
      this.player.model.hand.add(this.gunModel);
      this.gunId = this.arsenal.current;
    }
    this.player.aiming = this.aiming || (this.arsenal.cooldown > 0 && this.arsenal.current !== 'fists');
    if (this.aiming) this.player.facing = this.rig.yaw;
    const pv = this.player.vehicle;
    if (pv && this.renderer.night > 0.45) {
      const p = pv.position, f = pv.forward;
      this.headlight.intensity = 60;
      this.headlight.position.set(p.x + f[0] * 2.2, p.y + 0.3, p.z + f[1] * 2.2);
      this.headlight.target.position.set(p.x + f[0] * 20, p.y - 1.5, p.z + f[1] * 20);
    } else this.headlight.intensity = 0;
  }

  /** Skid marks and tire smoke from sliding cars near the camera. */
  private tireFx(dt: number) {
    this.tireSmokeT -= dt;
    const puff = this.tireSmokeT <= 0;
    if (puff) this.tireSmokeT = 0.05;
    const cam = this.renderer.camera.position;
    for (const v of this.allVehicles) {
      const p = v.position;
      const near = (p.x - cam.x) ** 2 + (p.z - cam.z) ** 2 < 150 * 150;
      const all4 = v.controls.throttle < 0 && v.skid > 0.3 && !v.controls.handbrake;
      for (let i = 0; i < 4; i++) {
        const key = `${v.id}:${i}`;
        const on = near && v.skid > 0.12 && (i >= 2 || all4) && v.controller.wheelIsInContact(i);
        const cp = on ? v.controller.wheelContactPoint(i) : null;
        if (!cp) {
          this.skids.add(key, new THREE.Vector3(), 0);
          continue;
        }
        const pt = new THREE.Vector3(cp.x, cp.y, cp.z);
        this.skids.add(key, pt, v.skid);
        if (puff && v.skid > 0.35 && i >= 2 && Math.random() < v.skid) {
          const lv = v.body.linvel();
          this.effects.emit(pt.clone().setY(pt.y + 0.25), new THREE.Vector3(lv.x * 0.15 + (Math.random() - 0.5), 0.6 + Math.random() * 0.6, lv.z * 0.15 + (Math.random() - 0.5)), '#d9d9d9', 0.45, 1.6, 2.6);
        }
      }
    }
  }

  private footsteps() {
    const pl = this.player;
    if (pl.vehicle || pl.limp || !pl.grounded) return;
    const ph = (pl as unknown as { walkPhase: number }).walkPhase;
    const step = Math.floor(ph / Math.PI);
    const amt = (pl as unknown as { moveAmount: number }).moveAmount;
    if (step !== this.lastStep && amt > 0.2) this.audio.footstep(amt > 0.8);
    this.lastStep = step;
  }

  private radioBanner(st: { name: string; freq: string; tagline: string; color: string } | null) {
    if (st) this.hud.banner(`${st.freq} ${st.name}`, st.tagline, st.color);
    else this.hud.banner('Radio off', 'R to turn it back on', '#999999');
  }

  private remoteStatus() {
    const a = this.arsenal;
    const st = this.audio.radio.current;
    return {
      mode: (this.player.vehicle ? 'car' : 'foot') as 'car' | 'foot',
      health: this.player.health,
      armor: a.armor,
      stars: this.police.displayStars,
      weapon: WEAPONS[a.current].name,
      ammo: a.ammoText,
      cash: this.cash,
      station: st ? `${st.freq} ${st.name}` : '',
      name: this.character.name,
    };
  }

  /** Per-frame sound: engine, ambience, sirens, radio, and cues for cash / stars / car doors. */
  private updateAudio(dt: number) {
    const pv = this.player.vehicle;
    if (pv !== this.lastVehicle) {
      this.audio.door();
      if (pv) {
        this.audio.ignition();
        if (this.audio.ready) this.radioBanner(this.audio.radio.current);
      }
      this.lastVehicle = pv;
    }
    const stars = this.police.displayStars;
    if (stars > this.lastStars) {
      this.audio.ui('star');
      this.remote.buzz(120);
    }
    this.lastStars = stars;
    if (this.lastCash >= 0 && this.cash > this.lastCash) this.audio.ui('cash');
    else if (this.lastCash >= 0 && this.cash < this.lastCash && this.shops.kind) this.audio.ui('buy');
    this.lastCash = this.cash;
    if (pv && pv.landImpact > 4) {
      this.rig.addShake(Math.min(0.7, pv.landImpact * 0.06));
      this.audio.crash(Math.min(12, pv.landImpact), pv.position.x, pv.position.z);
      pv.landImpact = 0;
    }
    const cam = this.renderer.camera.position;
    let traffic = 0;
    for (const t of this.traffic.cars) if ((t.pos.x - cam.x) ** 2 + (t.pos.y - cam.z) ** 2 < 60 * 60) traffic++;
    this.audio.update(dt, {
      listener: { x: cam.x, z: cam.z, yaw: this.rig.yaw },
      car: pv
        ? { kind: pv.style.kind ?? 'sedan', speed: pv.speed, throttle: pv.controls.throttle, health: pv.health, sputtering: pv.sputtering, skid: pv.skid, airborne: pv.airborne, dead: pv.health <= 0 || pv.wrecked }
        : null,
      indoor: this.places.inside?.kind ?? null,
      night: this.renderer.night,
      district: this.lastDistrict,
      sirens: this.police.units.filter((u) => u.vehicle.sirenOn).map((u) => ({ x: u.vehicle.position.x, z: u.vehicle.position.z })),
      trafficNear: traffic,
    });
  }

  private updateCamera(dt: number) {
    const pv = this.player.vehicle;
    if (pv) {
      const p = pv.position;
      const lv = pv.body.linvel();
      const sp = Math.abs(pv.speed);
      if (sp > 26) this.rig.addShake(0.004 * Math.min(1, (sp - 26) / 25));
      this.rig.update(dt, new THREE.Vector3(p.x, p.y, p.z), 'car', {
        lean: clamp(pv.body.angvel().y * pv.speed * 0.0012, -0.045, 0.045),
        carYaw: pv.yaw,
        carSpeed: pv.speed,
        velYaw: pv.speed > 0 ? yawFromDir(lv.x, lv.z) : pv.yaw,
        mouseIdle: this.input.mouseIdle,
        lookBack: this.input.isDown('KeyC'),
      });
    } else {
      const p = this.player.limp ? this.player.model.root.position.clone() : this.player.position;
      // gently swing behind the player while walking without the mouse
      if (this.input.mouseIdle > 2.5 && !this.input.pointerLocked) {
        const moving = this.input.axis(['KeyS'], ['KeyW']) !== 0;
        if (moving) this.rig.yaw += wrapAngle(this.player.facing - this.rig.yaw) * dt * 0.8;
      }
      this.rig.indoor = !!this.places.inside;
      this.rig.aim = this.aiming;
      this.rig.update(dt, p, 'foot', { mouseIdle: this.input.mouseIdle });
    }
    this.renderer.follow(pv ? new THREE.Vector3(pv.position.x, 0, pv.position.z) : this.player.position);
  }

  private updateHUD(dt: number) {
    const pl = this.player;
    const pv = pl.vehicle;
    const p = pl.position;
    let prompt = '';
    if (!pv && this.respawnT <= 0) {
      const t = this.nearestEnterable();
      if (t) {
        if (t.kind === 'traffic') prompt = 'F — steal car';
        else if (this.police.isPolice(t.v)) prompt = 'F — steal police car';
        else prompt = 'F — get in';
      }
    } else if (pv) {
      if (pv.upright < 0.5) prompt = 'R — flip car';
      else if (pv.health <= 0 && !pv.wrecked) prompt = 'Engine on fire — F to bail out!';
    }
    if (this.promptOverride) prompt = this.promptOverride;
    else if (this.places.inside) prompt = '';
    const m = this.missions.active;
    const focus = this.worldFocus;
    const blips: Blip[] = [];
    for (const b of this.places.blips) blips.push({ x: b.x, z: b.z, color: b.color, shape: 'square', size: 5, letter: b.letter });
    for (const s of this.missions.startMarkers) blips.push({ x: s.x, z: s.z, color: s.color, size: s.done ? 5 : 7.5, letter: s.done ? '✓' : '!' });
    for (const t of m?.targets ?? []) blips.push({ x: t.x, z: t.z, color: t.color, size: 5 });
    if (m?.waypoint) blips.push({ x: m.waypoint.x, z: m.waypoint.z, color: m.waypoint.color ?? '#ffd34d', size: 8 });
    const flash = Math.floor(performance.now() / 250) % 2 === 0;
    for (const u of this.police.units) blips.push({ x: u.vehicle.position.x, z: u.vehicle.position.z, color: flash ? '#ff3b3b' : '#3b7bff', size: 4.5 });

    // navigation target: active mission waypoint, or the tracked/nearest mission marker
    let nav: { x: number; z: number; label: string; color: string; route: boolean } | null = null;
    if (m?.waypoint) nav = { x: m.waypoint.x, z: m.waypoint.z, label: m.title, color: m.waypoint.color ?? m.color, route: m.waypoint.route ?? false };
    else if (!m) {
      const n = this.missions.nearestStart(focus);
      if (n) nav = { x: n.m.start.x, z: n.m.start.z, label: `${this.missions.tracked ? 'GPS' : 'Next mission'}: ${n.m.title}`, color: n.m.color, route: !!this.missions.tracked };
    }
    // GPS route along the road graph (refreshed twice a second)
    this.routeT -= dt;
    if (this.routeT <= 0) {
      this.routeT = 0.5;
      if (nav?.route && !this.places.inside) {
        const path = this.graph.findPath(this.graph.nearestNode(focus.x, focus.z).id, this.graph.nearestNode(nav.x, nav.z).id).map((id) => {
          const n = this.graph.node(id);
          return [n.x, n.z] as [number, number];
        });
        this.route = [[focus.x, focus.z], ...path, [nav.x, nav.z]];
        this.routeColor = nav.color;
      } else this.route = null;
    }
    const status: string[] = [];
    if (pv?.sputtering || (pv && pv.health < 35 && pv.health > 0)) status.push('Engine damaged: get it fixed at a Pit Stop (P)');
    if (this.stats.drunk > 0.3) status.push('You’re drunk');
    if (this.places.inside) status.push(`Inside ${this.places.inside.name}`);
    const hours = (this.timeOfDay * 24) % 24;
    const hh = Math.floor(hours), mm = Math.floor((hours - hh) * 60);
    const clock = `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`;
    this.hud.update(dt, {
      cash: this.cash,
      stars: this.police.displayStars,
      starsFlashing: this.police.displayStars > 0 && !this.police.seen,
      health: pl.health,
      driving: !!pv,
      speedMph: pv ? Math.abs(pv.speed) * MPH : 0,
      carHealth: pv ? pv.health : 0,
      prompt,
      objective: m?.objective ?? '',
      timer: m?.timer ?? null,
      street: `${this.character.name} · ${this.places.inside ? this.places.inside.name : this.streetName(p.x, p.z)}`,
      clock,
      bust: this.police.bust,
      playerX: focus.x,
      playerZ: focus.z,
      heading: this.rig.yaw,
      blips,
      fps: this.fpsSmooth,
      weapon: pv || this.places.inside ? '' : this.arsenal.def.name,
      ammo: pv ? '' : this.arsenal.ammoText,
      armor: this.arsenal.armor,
      crosshair: this.aiming || (!pv && !this.places.inside && this.arsenal.current !== 'fists'),
      aiming: this.aiming,
      hitMarker: this.hitMarkT > 0,
      damage: this.damageFlash,
      missionTitle: m?.title ?? '',
      missionColor: m?.color ?? '#ffd34d',
      info: m?.info ?? '',
      nav: nav && !this.places.inside ? { angle: yawFromDir(nav.x - p.x, nav.z - p.z), dist: Math.hypot(nav.x - p.x, nav.z - p.z), label: nav.label, color: nav.color } : null,
      route: this.route,
      routeColor: this.routeColor,
      stamina: this.stats.stamina,
      status: status.join(' · '),
    });
  }

  private streetCache = { x: 1e9, z: 1e9, name: '' };
  private streetName(x: number, z: number) {
    const c = this.streetCache;
    if (Math.hypot(c.x - x, c.z - z) > 3) {
      const { edge, dist } = this.graph.nearestEdge(x, z);
      c.name = dist < 25 ? edge.name ?? '' : this.builder.isWater(x, z) ? 'Lady Bird Lake' : 'Downtown Austin';
      c.x = x;
      c.z = z;
    }
    return c.name;
  }

  // ---------------------------------------------------------------------------
  private missionContext(): MissionContext {
    const g = this;
    return {
      city: this.city,
      graph: this.graph,
      physics: this.physics,
      scene: this.renderer.scene,
      ejectPlayer: () => {
        if (this.player.vehicle) this.player.exitVehicle();
      },
      playerPos: () => this.player.position,
      playerVehicle: () => this.player.vehicle,
      spawnVehicle: (style, x, z, yaw) => {
        const v = new Vehicle(this.physics, this.renderer.scene, style, x, 1.0, z, yaw);
        this.vehicles.push(v);
        return v;
      },
      removeVehicle: (v) => {
        if (this.player.vehicle === v) return;
        v.dispose();
        this.vehicles = this.vehicles.filter((x) => x !== v);
      },
      teleportPlayerVehicle: (x, z, yaw) => this.player.vehicle?.teleport(x, 1.0, z, yaw),
      freezePlayer: (s) => (this.freezeT = s),
      stars: () => this.police.displayStars,
      raiseWanted: (l) => this.police.raise(l),
      addCash: (n) => {
        this.cash += n;
        this.save();
      },
      banner: (t, s, c) => this.hud.banner(t, s, c),
      get combat() {
        return g.combat;
      },
      arsenal: () => this.arsenal,
      characterName: () => this.character.name,
    };
  }
}

function isTraffic(o: unknown): boolean {
  return !!o && typeof o === 'object' && 'curve' in (o as object) && 'cruise' in (o as object);
}
