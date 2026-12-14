import type { CityData } from '../world/CityData';

export interface Blip {
  x: number;
  z: number;
  color: string;
  shape?: 'dot' | 'square' | 'ring';
  size?: number;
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
          </div>
          <div id="street" class="street"></div>
        </div>
        <div id="speedo" class="speedo"><span id="mph">0</span><small>mph</small></div>
        <div id="objective" class="objective"></div>
        <div id="timer" class="timer"></div>
        <div id="prompt" class="prompt"></div>
        <div id="bust" class="bust"><div id="bustfill"></div></div>
        <div id="banner" class="banner"><div id="banner-title"></div><div id="banner-sub"></div></div>
        <div id="fps" class="fps"></div>
      </div>`,
    );
    for (const id of ['clock', 'cash', 'stars', 'hp', 'carhp', 'carbar', 'street', 'speedo', 'mph', 'objective', 'timer', 'prompt', 'bust', 'bustfill', 'banner', 'banner-title', 'banner-sub', 'fps'])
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
    this.el.objective.style.opacity = s.objective ? '1' : '0';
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
