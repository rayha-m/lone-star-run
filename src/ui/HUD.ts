import type { CityData } from '../world/CityData';

export interface Blip {
  x: number;
  z: number;
  color: string;
  shape?: 'dot' | 'square' | 'ring';
  size?: number;
  /** One-letter icon drawn inside the blip (S = store, $ = mission, etc.). */
  letter?: string;
}

export interface NavArrow {
  angle: number; // world yaw toward the target
  dist: number;
  label: string;
  color: string;
}

export interface MissionRow {
  id: string;
  title: string;
  blurb: string;
  pay: string;
  color: string;
  dist: number;
  done: boolean;
  tracked: boolean;
  arc: string;
  /** Title of the mission that unlocks this one ('' if available). */
  locked: string;
}

export interface HUDState {
  cash: number;
  stars: number;
  starsFlashing: boolean;
  health: number;
  driving: boolean;
  speedMph: number;
  carHealth: number;
  prompt: string;
  objective: string;
  timer: number | null;
  street: string;
  clock: string;
  bust: number;
  playerX: number;
  playerZ: number;
  heading: number; // camera yaw
  blips: Blip[];
  fps: number;
  missionTitle: string;
  missionColor: string;
  info: string;
  nav: NavArrow | null;
  route: [number, number][] | null;
  routeColor: string;
  stamina: number; // 0..1
  status: string; // small status line (drunk, engine sputtering…)
  weapon: string;
  ammo: string;
  armor: number;
  crosshair: boolean;
  aiming: boolean;
  hitMarker: boolean;
  damage: number; // 0..1 red flash
}

export interface InventoryView {
  weapons: { id: string; name: string; ammo: string; current: boolean; key: string }[];
  items: { id: string; name: string; desc: string; count: number; key: string }[];
  armor: number;
  cash: number;
}

export interface ShopRow {
  label: string;
  desc: string;
  price: number;
  owned?: boolean;
  swatch?: string;
}

/**
 * DOM overlay: wanted stars, cash, clock, health, speedometer, objective,
 * prompts, banners and a rotating minimap drawn from CityData.
 */
export class HUD {
  private el: Record<string, HTMLElement> = {};
  private map: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private roads: Path2D;
  private blocks: Path2D;
  private water: Path2D;
  private parks: Path2D;
  private bannerT = 0;
  private lastStars = -1;
  private t = 0;

  constructor(root: HTMLElement, city: CityData) {
    root.insertAdjacentHTML(
      'beforeend',
      `<div id="hud">
        <div class="hud-tr">
          <div id="clock" class="clock">12:00</div>
          <div id="cash" class="cash">$0</div>
          <div id="stars" class="stars"></div>
        </div>
        <div class="hud-bl">
          <div class="map-wrap"><canvas id="minimap" width="200" height="200"></canvas><div class="map-n">N</div></div>
          <div class="bars">
            <div class="bar"><div id="hp" class="fill hp"></div></div>
            <div class="bar" id="carbar"><div id="carhp" class="fill car"></div></div>
            <div class="bar thin"><div id="stam" class="fill stam"></div></div>
            <div class="bar thin" id="armorbar"><div id="armor" class="fill armor"></div></div>
          </div>
          <div id="street" class="street"></div>
        </div>
        <div id="speedo" class="speedo"><span id="mph">0</span><small>mph</small></div>
        <div id="objpanel" class="objpanel"><div id="obj-title" class="obj-title"></div><div id="objective" class="obj-text"></div><div id="obj-info" class="obj-info"></div></div>
        <div id="nav" class="nav"><div id="nav-arrow" class="nav-arrow">▲</div><div id="nav-text" class="nav-text"></div></div>
        <div id="status" class="status"></div>
        <div id="mlist" class="mlist"><div class="mlist-head">Missions <small>Tab to close · click one to set GPS</small></div><div id="mlist-rows"></div></div>
        <div id="timer" class="timer"></div>
        <div id="prompt" class="prompt"></div>
        <div id="bust" class="bust"><div id="bustfill"></div></div>
        <div id="banner" class="banner"><div id="banner-title"></div><div id="banner-sub"></div></div>
        <div id="fps" class="fps"></div>
        <div id="area" class="area"></div>
        <div id="cross" class="cross"><div class="cross-dot"></div><div id="hitmark" class="hitmark">✕</div></div>
        <div id="weapon" class="weapon"><div id="wname"></div><div id="wammo"></div></div>
        <div id="vignette" class="vignette"></div>
        <div id="dmgdir" class="dmgdir"></div>
        <div id="inv" class="panel inv"></div>
        <div id="shop" class="panel shop"></div>
      </div>`,
    );
    for (const id of ['clock', 'cash', 'stars', 'hp', 'carhp', 'carbar', 'street', 'speedo', 'mph', 'objective', 'timer', 'prompt', 'bust', 'bustfill', 'banner', 'banner-title', 'banner-sub', 'fps',
      'objpanel', 'obj-title', 'obj-info', 'nav', 'nav-arrow', 'nav-text', 'status', 'mlist', 'mlist-rows', 'stam',
      'area', 'cross', 'hitmark', 'weapon', 'wname', 'wammo', 'vignette', 'dmgdir', 'inv', 'shop', 'armor', 'armorbar'])
      this.el[id] = document.getElementById(id)!;
    this.el.stars.innerHTML = Array.from({ length: 5 }, () => '<span class="star">★</span>').join('');
    this.map = document.getElementById('minimap') as HTMLCanvasElement;
    this.g = this.map.getContext('2d')!;

    // precompute map paths in world coordinates
    this.roads = new Path2D();
    for (const e of city.edges) {
      const a = city.nodes[e.a], b = city.nodes[e.b];
      this.roads.moveTo(a.x, a.z);
      this.roads.lineTo(b.x, b.z);
    }
    this.blocks = new Path2D();
    for (const b of city.buildings) {
      b.footprint.forEach(([x, z], i) => (i ? this.blocks.lineTo(x, z) : this.blocks.moveTo(x, z)));
      this.blocks.closePath();
    }
    this.water = new Path2D();
    this.parks = new Path2D();
    for (const a of city.areas) {
      const p = a.kind === 'water' ? this.water : a.kind === 'park' ? this.parks : null;
      if (!p) continue;
      a.polygon.forEach(([x, z], i) => (i ? p.lineTo(x, z) : p.moveTo(x, z)));
      p.closePath();
    }
  }

  private dmgT = 0;
  private areaT = 0;

  /** GTA-style district name card when entering a new area. */
  areaName(name: string) {
    this.el.area.textContent = name;
    this.el.area.classList.add('show');
    this.areaT = 4;
  }

  /** Show which way damage came from (angle relative to camera, 0 = ahead). */
  damageFrom(rel: number) {
    this.dmgT = 0.8;
    this.el.dmgdir.style.transform = `translate(-50%, -50%) rotate(${-rel}rad)`;
  }

  get inventoryOpen() {
    return this.el.inv.classList.contains('show');
  }

  get shopOpen() {
    return this.el.shop.classList.contains('show');
  }

  showInventory(open: boolean, v: InventoryView, onUse: (kind: 'weapon' | 'item', id: string) => void) {
    const el = this.el.inv;
    el.classList.toggle('show', open);
    if (!open) return;
    el.textContent = '';
    const head = document.createElement('div');
    head.className = 'panel-head';
    head.textContent = 'Inventory';
    const sub = document.createElement('small');
    sub.textContent = `  I to close · $${v.cash.toLocaleString()} · armor ${v.armor}`;
    head.appendChild(sub);
    el.appendChild(head);
    const sec = (title: string) => {
      const h = document.createElement('div');
      h.className = 'panel-sec';
      h.textContent = title;
      el.appendChild(h);
    };
    sec('Weapons (Q / mouse wheel to switch)');
    for (const w of v.weapons) el.appendChild(this.row(`${w.key}`, w.name, w.ammo, w.current ? 'equipped' : '', () => onUse('weapon', w.id)));
    sec('Items (click or press the number to use)');
    for (const it of v.items) el.appendChild(this.row(it.key, `${it.name} ×${it.count}`, it.desc, '', () => onUse('item', it.id), it.count === 0));
  }

  private row(key: string, title: string, desc: string, tag: string, onClick: () => void, dim = false) {
    const r = document.createElement('div');
    r.className = 'prow' + (dim ? ' dim' : '');
    const k = document.createElement('span');
    k.className = 'pkey';
    k.textContent = key;
    const t = document.createElement('span');
    t.className = 'ptitle';
    t.textContent = title;
    const d = document.createElement('span');
    d.className = 'pdesc';
    d.textContent = desc;
    r.append(k, t, d);
    if (tag) {
      const g = document.createElement('span');
      g.className = 'ptag';
      g.textContent = tag;
      r.appendChild(g);
    }
    r.addEventListener('click', onClick);
    return r;
  }

  /** Generic shop menu (gun store, clothes, barber). Number keys or clicks buy. */
  showShop(open: boolean, title = '', rows: ShopRow[] = [], cash = 0, onBuy: (i: number) => void = () => {}) {
    const el = this.el.shop;
    el.classList.toggle('show', open);
    if (!open) return;
    el.textContent = '';
    const head = document.createElement('div');
    head.className = 'panel-head';
    head.textContent = title;
    const sub = document.createElement('small');
    sub.textContent = `  $${cash.toLocaleString()} · E or Esc to close`;
    head.appendChild(sub);
    el.appendChild(head);
    rows.forEach((r, i) => {
      const key = i < 9 ? String(i + 1) : i === 9 ? '0' : '';
      const row = this.row(key, r.label, r.desc, r.owned ? 'owned' : r.price > 0 ? `$${r.price.toLocaleString()}` : 'free', () => onBuy(i), !!r.owned);
      if (r.swatch) {
        const sw = document.createElement('span');
        sw.className = 'swatch';
        sw.style.background = r.swatch;
        row.insertBefore(sw, row.children[1]);
      }
      el.appendChild(row);
    });
  }

  get listOpen() {
    return this.el.mlist.classList.contains('show');
  }

  /** Show/refresh the mission list. onPick is called with a mission id when a row is clicked. */
  showMissionList(open: boolean, rows: MissionRow[], onPick: (id: string) => void) {
    this.el.mlist.classList.toggle('show', open);
    if (!open) return;
    const box = this.el['mlist-rows'];
    box.textContent = '';
    for (const r of rows) {
      const row = document.createElement('div');
      row.className = 'mrow' + (r.tracked ? ' tracked' : '') + (r.locked ? ' dim' : '');
      row.style.borderLeftColor = r.color;
      const t = document.createElement('div');
      t.className = 'mrow-title';
      t.textContent = `${r.done ? '✓ ' : ''}${r.title}`;
      const meta = document.createElement('div');
      meta.className = 'mrow-meta';
      meta.textContent = r.locked
        ? `🔒 Unlocks after “${r.locked}”${r.arc ? ` · ${r.arc}` : ''}`
        : `${r.arc ? `${r.arc} · ` : ''}${r.pay} · ${Math.round(r.dist)} m${r.tracked ? ' · GPS set' : ''}`;
      const b = document.createElement('div');
      b.className = 'mrow-blurb';
      b.textContent = r.blurb;
      row.append(t, meta, b);
      row.addEventListener('click', () => onPick(r.id));
      box.appendChild(row);
    }
  }

  banner(title: string, sub = '', color = '#ffd34d') {
    this.el['banner-title'].textContent = title;
    this.el['banner-sub'].textContent = sub;
    this.el['banner-title'].style.color = color;
    this.el.banner.classList.add('show');
    this.bannerT = title.length <= 3 ? 0.9 : 3.2;
  }

  update(dt: number, s: HUDState) {
    this.t += dt;
    this.el.cash.textContent = `$${s.cash.toLocaleString()}`;
    this.el.clock.textContent = s.clock;
    if (s.stars !== this.lastStars || s.starsFlashing) {
      const flashOff = s.starsFlashing && Math.floor(this.t * 3) % 2 === 0;
      [...this.el.stars.children].forEach((c, i) => c.classList.toggle('on', i < s.stars && !flashOff));
      this.lastStars = s.stars;
    }
    this.el.stars.classList.toggle('active', s.stars > 0);
    this.el.hp.style.width = `${Math.max(0, s.health)}%`;
    this.el.carbar.style.display = s.driving ? 'block' : 'none';
    this.el.carhp.style.width = `${Math.max(0, s.carHealth)}%`;
    this.el.speedo.style.display = s.driving ? 'flex' : 'none';
    this.el.mph.textContent = String(Math.round(s.speedMph));
    this.el.street.textContent = s.street;
    this.el.prompt.textContent = s.prompt;
    this.el.prompt.style.opacity = s.prompt ? '1' : '0';
    this.el.objective.textContent = s.objective;
    this.el['obj-title'].textContent = s.missionTitle;
    this.el['obj-title'].style.color = s.missionColor;
    this.el.objpanel.style.borderLeftColor = s.missionColor;
    this.el['obj-info'].textContent = s.info;
    this.el.objpanel.style.display = s.objective ? 'block' : 'none';
    this.el.stam.style.width = `${Math.round(s.stamina * 100)}%`;
    this.el.armorbar.style.display = s.armor > 0 ? 'block' : 'none';
    this.el.armor.style.width = `${Math.round(s.armor)}%`;
    this.el.cross.style.display = s.crosshair ? 'block' : 'none';
    this.el.cross.classList.toggle('aim', s.aiming);
    this.el.hitmark.style.opacity = s.hitMarker ? '1' : '0';
    this.el.weapon.style.display = s.weapon ? 'block' : 'none';
    this.el.wname.textContent = s.weapon;
    this.el.wammo.textContent = s.ammo;
    this.el.vignette.style.opacity = String(Math.min(0.85, s.damage));
    this.dmgT = Math.max(0, this.dmgT - dt);
    if (this.areaT > 0) {
      this.areaT -= dt;
      if (this.areaT <= 0) this.el.area.classList.remove('show');
    }
    this.el.dmgdir.style.opacity = String(Math.min(1, this.dmgT * 2));
    this.el.status.textContent = s.status;
    this.el.status.style.opacity = s.status ? '1' : '0';
    if (s.nav) {
      this.el.nav.style.display = 'flex';
      // screen-space angle: 0 = straight ahead
      const rel = -(s.nav.angle - s.heading);
      this.el['nav-arrow'].style.transform = `rotate(${rel}rad)`;
      this.el['nav-arrow'].style.color = s.nav.color;
      const d = s.nav.dist > 1000 ? `${(s.nav.dist / 1000).toFixed(1)} km` : `${Math.round(s.nav.dist)} m`;
      this.el['nav-text'].textContent = `${s.nav.label} · ${d}`;
    } else this.el.nav.style.display = 'none';
    if (s.timer !== null) {
      const t = Math.max(0, s.timer);
      this.el.timer.textContent = `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
      this.el.timer.style.display = 'block';
      this.el.timer.classList.toggle('low', t < 15);
    } else this.el.timer.style.display = 'none';
    this.el.bust.style.opacity = s.bust > 0.02 ? '1' : '0';
    this.el.bustfill.style.width = `${s.bust * 100}%`;
    this.el.fps.textContent = `${Math.round(s.fps)} fps`;
    if (this.bannerT > 0) {
      this.bannerT -= dt;
      if (this.bannerT <= 0) this.el.banner.classList.remove('show');
    }
    this.drawMap(s);
  }

  private drawMap(s: HUDState) {
    const g = this.g, W = this.map.width;
    const scale = 0.62; // px per meter
    g.save();
    g.clearRect(0, 0, W, W);
    g.beginPath();
    g.arc(W / 2, W / 2, W / 2 - 2, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = '#5f7f4c';
    g.fillRect(0, 0, W, W);
    g.translate(W / 2, W / 2);
    // rotate so the camera's facing direction points up
    g.rotate(-(Math.PI / 2 - s.heading));
    g.scale(scale, scale);
    g.translate(-s.playerX, -s.playerZ);
    g.fillStyle = '#7fae64';
    g.fill(this.parks);
    g.fillStyle = '#3d8fc4';
    g.fill(this.water);
    g.fillStyle = '#9a9a94';
    g.fill(this.blocks);
    g.strokeStyle = '#30343a';
    g.lineWidth = 12;
    g.lineCap = 'square';
    g.stroke(this.roads);
    const inv = 1 / scale;
    if (s.route && s.route.length > 1) {
      // GPS route, like the purple line in GTA
      g.strokeStyle = s.routeColor;
      g.lineWidth = 5 * inv;
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.beginPath();
      s.route.forEach(([x, z], i) => (i ? g.lineTo(x, z) : g.moveTo(x, z)));
      g.stroke();
    }
    for (const b of s.blips) {
      // keep blips at the rim when off-screen
      let dx = b.x - s.playerX, dz = b.z - s.playerZ;
      const d = Math.hypot(dx, dz);
      const max = (W / 2 - 10) * inv;
      if (d > max) {
        dx *= max / d;
        dz *= max / d;
      }
      const r = (b.size ?? 5) * inv;
      g.fillStyle = b.color;
      g.strokeStyle = '#111';
      g.lineWidth = 1.5 * inv;
      g.beginPath();
      if (b.shape === 'square') g.rect(s.playerX + dx - r, s.playerZ + dz - r, r * 2, r * 2);
      else g.arc(s.playerX + dx, s.playerZ + dz, r, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      if (b.letter) {
        // draw the letter upright regardless of map rotation
        g.save();
        g.translate(s.playerX + dx, s.playerZ + dz);
        g.rotate(Math.PI / 2 - s.heading);
        g.fillStyle = '#111';
        g.font = `bold ${r * 1.5}px sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(b.letter, 0, r * 0.08);
        g.restore();
      }
    }
    g.restore();
    // player arrow (always pointing up)
    g.save();
    g.translate(W / 2, W / 2);
    g.fillStyle = '#fff';
    g.strokeStyle = '#111';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(0, -8);
    g.lineTo(6, 7);
    g.lineTo(0, 3);
    g.lineTo(-6, 7);
    g.closePath();
    g.fill();
    g.stroke();
    g.restore();
    // north indicator rotates around the rim
    const n = this.map.parentElement!.querySelector('.map-n') as HTMLElement;
    const a = -(Math.PI / 2 - s.heading) - Math.PI / 2;
    const R = W / 2 - 12;
    n.style.transform = `translate(${Math.cos(a) * R}px, ${Math.sin(a) * R}px)`;
  }
}
