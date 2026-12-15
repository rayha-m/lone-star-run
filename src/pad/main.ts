import { padLink, type HostStatus, type Link } from '../remote/Link';
import { haptic, isIOS } from './haptics';

/**
 * Phone controller page. Left thumb: a floating joystick (walk / steer).
 * Right thumb: drag anywhere to look around, plus buttons that change with
 * what you're doing (on foot vs. driving). Optional tilt steering in cars.
 * Input is sent to the game 30 times a second; the game sends back a small
 * status (health, wanted level, weapon, radio station) and buzzes the phone
 * when you get hurt or crash.
 */

const root = document.getElementById('pad')!;
const h = (html: string) => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
};

const state = { lx: 0, ly: 0, rx: 0, ry: 0, tilt: null as number | null, held: new Set<string>(), toggles: new Set<string>() };
let link: (Link & { via(): string }) | null = null;
let lastSent = '';
let lastSentT = 0;
let status: HostStatus | null = null;
let mode: 'car' | 'foot' = 'foot';
let tiltOn = false;
let tiltZero = 0;
let lastBeta = 0;

/** On an iPhone in Safari (not yet added to the Home Screen), explain how to get full screen. */
function iosTip() {
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone || matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches;
  if (!isIOS() || standalone) return '';
  return `<div class="muted tip">iPhone tip: for full screen, tap <b>Share</b> → <b>Add to Home Screen</b>, then open it from there.</div>`;
}

// iPhone Safari: no pinch-zoom, double-tap zoom, long-press menus or text magnifier while playing
for (const ev of ['gesturestart', 'gesturechange', 'dblclick', 'contextmenu']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });

function codeFromUrl() {
  return location.hash.replace('#', '').trim().toLowerCase();
}

function startScreen(err = '') {
  root.innerHTML = '';
  const s = h(`<div class="screen">
    <div class="logo">LONE STAR <span>RUN</span></div>
    <div class="muted">Type the 6-letter code shown on the game screen (press <b>P</b> in the game).</div>
    <input maxlength="6" autocapitalize="characters" autocomplete="off" spellcheck="false" placeholder="CODE" />
    <button class="big">Connect</button>
    <div class="err">${err}</div>
    ${iosTip()}
  </div>`);
  root.appendChild(s);
  const input = s.querySelector('input')!;
  input.value = codeFromUrl().toUpperCase();
  s.querySelector('button')!.onclick = () => {
    const c = input.value.trim().toLowerCase();
    if (c.length !== 6) return;
    location.hash = c;
    connect(c);
  };
}

async function connect(code: string) {
  root.innerHTML = '';
  const s = h(`<div class="screen"><div class="logo">LONE STAR <span>RUN</span></div><div class="muted">Connecting to the game…</div></div>`);
  root.appendChild(s);
  const timeout = setTimeout(() => startScreen('Couldn’t find the game. Check the code, that the game is open on your computer with the pairing screen showing (press P), and that both devices are online.'), 20000);
  try {
    link = await padLink(code);
  } catch (e) {
    clearTimeout(timeout);
    return startScreen('Couldn’t start: ' + String(e));
  }
  link.onError((e) => {
    clearTimeout(timeout);
    startScreen(e === 'relay-unavailable' ? 'Couldn’t reach the game over this network. Try switching your phone between Wi-Fi and cellular, then scan again.' : `Connection problem (${e}).`);
  });
  link.onOpen(() => {
    clearTimeout(timeout);
    buildController();
    keepAwake();
  });
  link.onClose(() => startScreen('The game disconnected.'));
  link.onMessage((m) => {
    if (m.t !== 'hud') return;
    status = m;
    if (m.mode !== mode) {
      mode = m.mode;
      layoutButtons();
    }
    renderTop();
    if (m.buzz) haptic(m.buzz);
  });
}

async function keepAwake() {
  try {
    await (navigator as Navigator & { wakeLock?: { request(t: string): Promise<unknown> } }).wakeLock?.request('screen');
  } catch {
    /* not supported */
  }
}

// ---------------------------------------------------------------- controller
let topEl: HTMLElement, btnsEl: HTMLElement;

function buildController() {
  root.innerHTML = '';
  topEl = h(`<div class="top"></div>`);
  const left = h(`<div class="zone left"><div class="stick-hint">MOVE</div></div>`);
  const right = h(`<div class="zone right"><div class="look-hint">drag here to look around</div></div>`);
  btnsEl = h(`<div class="btns"></div>`);
  right.appendChild(btnsEl);
  root.append(topEl, left, right, h(`<div id="rotate" class="screen can"><div class="logo">↻</div><div class="muted">Turn your phone sideways</div></div>`));
  joystick(left);
  lookArea(right);
  layoutButtons();
  renderTop();
  setInterval(send, 33);
}

function renderTop() {
  if (!topEl) return;
  const s = status;
  const hp = s ? Math.max(0, Math.min(100, s.health)) : 100;
  const ar = s ? Math.max(0, Math.min(100, s.armor)) : 0;
  topEl.innerHTML = `
    <span class="dot" title="${link?.via() === 'relay' ? 'connected through the relay' : 'connected directly'}"></span>
    <span class="who">${s?.name ?? ''}</span>
    <span class="bars"><span class="bar"><i style="width:${hp}%"></i></span><span class="bar armor"><i style="width:${ar}%"></i></span></span>
    <span class="stars">${s && s.stars ? '★'.repeat(s.stars) : ''}</span>
    <span class="info">${s ? (s.mode === 'car' ? '📻 ' + (s.station || 'Radio off') : s.weapon + (s.ammo ? ' · ' + s.ammo : '')) + ' · $' + s.cash.toLocaleString() : ''}</span>`;
  const chips: [string, string, boolean?][] = [['map', 'MAP'], ['inv', 'BAG'], ['swap', 'SWAP'], ['mute', '🔇']];
  if (mode === 'car') chips.push(['tilt', 'TILT', tiltOn]);
  for (const [id, label, on] of chips) {
    const c = h(`<button class="chip ${on ? 'on' : ''}">${label}</button>`);
    if (id === 'tilt') c.onclick = toggleTilt;
    else tap(c, id);
    topEl.appendChild(c);
  }
}

/** A button that holds `id` while pressed. */
function hold(el: HTMLElement, id: string) {
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    state.held.add(id);
    el.classList.add('down');
    haptic(8);
  });
  const up = () => {
    state.held.delete(id);
    el.classList.remove('down');
  };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}

/** A button that presses `id` for a moment. */
function tap(el: HTMLElement, id: string) {
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    state.held.add(id);
    haptic(8);
    setTimeout(() => state.held.delete(id), 120);
  });
}

/** A button that stays on until tapped again (aim). */
function toggle(el: HTMLElement, id: string) {
  el.classList.add('toggle');
  if (state.toggles.has(id)) el.classList.add('on');
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (state.toggles.has(id)) state.toggles.delete(id);
    else state.toggles.add(id);
    el.classList.toggle('on', state.toggles.has(id));
    haptic(8);
  });
}

type B = [id: string, label: string, kind: 'hold' | 'tap' | 'toggle', cls: string, col: number, row: number, rows?: number];
const FOOT: B[] = [
  ['weapon', 'GUN', 'tap', '', 1, 1], ['reload', 'RELOAD', 'tap', '', 2, 1], ['aim', 'AIM', 'toggle', '', 3, 1],
  ['enter', 'CAR', 'tap', '', 1, 2], ['action', 'USE', 'hold', '', 2, 2], ['fire', 'FIRE', 'hold', 'fire', 3, 2, 2],
  ['sprint', 'RUN', 'hold', '', 1, 3], ['jump', 'JUMP', 'tap', '', 2, 3],
];
const CAR: B[] = [
  ['radio', 'RADIO', 'tap', '', 1, 1], ['lookback', 'BEHIND', 'hold', '', 2, 1], ['exit', 'EXIT', 'tap', '', 3, 1],
  ['handbrake', 'DRIFT', 'hold', '', 1, 2, 2], ['brake', 'BRAKE', 'hold', 'brake', 2, 2, 2], ['gas', 'GAS', 'hold', 'gas', 3, 2, 2],
];

function layoutButtons() {
  if (!btnsEl) return;
  btnsEl.innerHTML = '';
  state.held.clear();
  if (mode === 'car') state.toggles.delete('aim');
  for (const [id, label, kind, cls, col, row, rows] of mode === 'car' ? CAR : FOOT) {
    const b = h(`<div class="btn ${cls}">${label}</div>`);
    b.style.gridColumn = String(col);
    b.style.gridRow = `${row} / span ${rows ?? 1}`;
    if (kind === 'hold') hold(b, id);
    else if (kind === 'tap') tap(b, id);
    else toggle(b, id);
    btnsEl.appendChild(b);
  }
  renderTop();
}

function joystick(zone: HTMLElement) {
  let id: number | null = null;
  let ox = 0, oy = 0;
  const base = h(`<div class="base" style="display:none"><div class="knob"></div></div>`);
  zone.appendChild(base);
  const knob = base.firstElementChild as HTMLElement;
  const R = 60;
  zone.addEventListener('pointerdown', (e) => {
    if (id !== null) return;
    id = e.pointerId;
    zone.setPointerCapture(e.pointerId);
    const r = zone.getBoundingClientRect();
    ox = e.clientX;
    oy = e.clientY;
    base.style.display = 'block';
    base.style.left = `${ox - r.left}px`;
    base.style.top = `${oy - r.top}px`;
  });
  zone.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    let dx = e.clientX - ox, dy = e.clientY - oy;
    const d = Math.hypot(dx, dy);
    if (d > R) {
      dx = (dx / d) * R;
      dy = (dy / d) * R;
    }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    // small dead zone, then full range
    const k = (v: number) => (Math.abs(v) < 6 ? 0 : Math.sign(v) * Math.min(1, (Math.abs(v) - 6) / (R - 6)));
    state.lx = k(dx);
    state.ly = -k(dy);
  });
  const end = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    id = null;
    state.lx = state.ly = 0;
    knob.style.transform = '';
    base.style.display = 'none';
  };
  zone.addEventListener('pointerup', end);
  zone.addEventListener('pointercancel', end);
}

function lookArea(zone: HTMLElement) {
  const last = new Map<number, [number, number]>();
  zone.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('.btn')) return;
    zone.setPointerCapture(e.pointerId);
    last.set(e.pointerId, [e.clientX, e.clientY]);
  });
  zone.addEventListener('pointermove', (e) => {
    const p = last.get(e.pointerId);
    if (!p) return;
    state.rx += (e.clientX - p[0]) * 1.7;
    state.ry += (e.clientY - p[1]) * 1.7;
    last.set(e.pointerId, [e.clientX, e.clientY]);
  });
  const end = (e: PointerEvent) => last.delete(e.pointerId);
  zone.addEventListener('pointerup', end);
  zone.addEventListener('pointercancel', end);
}

// ---------------------------------------------------------------- tilt steering
function onOrient(e: DeviceOrientationEvent) {
  // holding the phone sideways like a steering wheel: rotation shows up in beta
  const angle = (screen.orientation?.angle ?? (window as unknown as { orientation?: number }).orientation ?? 90) as number;
  const beta = e.beta ?? 0;
  lastBeta = angle === 270 || angle === -90 ? -beta : beta;
  state.tilt = Math.max(-1, Math.min(1, -(lastBeta - tiltZero) / 28));
}

async function toggleTilt() {
  if (tiltOn) {
    tiltOn = false;
    state.tilt = null;
    window.removeEventListener('deviceorientation', onOrient);
    renderTop();
    return;
  }
  const DOE = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
  try {
    if (DOE.requestPermission && (await DOE.requestPermission()) !== 'granted') return;
  } catch {
    return;
  }
  tiltOn = true;
  window.addEventListener('deviceorientation', onOrient);
  // the way you're holding it now counts as "straight"
  setTimeout(() => (tiltZero = lastBeta), 150);
  renderTop();
}

// ---------------------------------------------------------------- send
function send() {
  if (!link) return;
  const b = [...state.held, ...state.toggles];
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const msg = { t: 's' as const, lx: r2(state.lx), ly: r2(state.ly), rx: Math.round(state.rx), ry: Math.round(state.ry), tilt: mode === 'car' && tiltOn && state.tilt !== null ? r2(state.tilt) : null, b };
  // only send when something changed, plus a heartbeat (keeps the relay route light)
  const key = JSON.stringify({ ...msg, rx: 0, ry: 0 });
  const now = performance.now();
  if (key === lastSent && !msg.rx && !msg.ry && now - lastSentT < 200) return;
  lastSent = key;
  lastSentT = now;
  link.send(msg);
  state.rx = state.ry = 0;
}

const code = codeFromUrl();
if (code.length === 6) connect(code);
else startScreen();
