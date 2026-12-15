import qrcode from 'qrcode-generator';
import { hostLink, newPairCode, type HostStatus, type Link, type PadState } from './Link';
import type { Input } from '../core/Input';

/**
 * Game side of the phone controller: shows a QR code to pair, receives the
 * phone's stick / button state and feeds it into Input as if it were the
 * keyboard and mouse, and sends a small status back for the phone's screen.
 */

/** Phone button → the key / mouse code the game already understands. */
const BUTTONS: Record<string, string> = {
  gas: 'KeyW', brake: 'KeyS', handbrake: 'Space', exit: 'KeyF', radio: 'KeyR', lookback: 'KeyC',
  fire: 'Mouse0', aim: 'Mouse2', jump: 'Space', enter: 'KeyF', action: 'KeyE', weapon: 'KeyQ', reload: 'KeyR',
  sprint: 'ShiftLeft', rob: 'KeyG', map: 'Tab', inv: 'KeyI', swap: 'KeyX', mute: 'KeyN', flip: 'KeyF',
};

export class Remote {
  link: Link | null = null;
  code = '';
  connected = false;
  status = '';
  private panel: HTMLElement;
  private last: PadState | null = null;
  private lastT = 0;
  private sendT = 0;
  private buzzQueued = 0;

  constructor(root: HTMLElement, private input: Input) {
    this.panel = document.createElement('div');
    this.panel.id = 'remote-panel';
    root.appendChild(this.panel);
  }

  get open() {
    return this.panel.classList.contains('show');
  }

  /** P: show / hide the pairing panel (starts listening the first time). */
  async toggle() {
    if (this.open) {
      this.panel.classList.remove('show');
      return;
    }
    this.panel.classList.add('show');
    if (!this.link) await this.start();
    this.render();
  }

  private async start() {
    this.code = newPairCode();
    this.status = 'Waiting for your phone…';
    this.render();
    try {
      const link = await hostLink(this.code);
      this.link = link;
      link.onOpen(() => {
        this.connected = true;
        this.status = 'Phone connected';
        this.render();
        setTimeout(() => this.panel.classList.remove('show'), 1200);
      });
      link.onClose(() => {
        this.connected = false;
        this.last = null;
        this.input.setPad(null);
        this.status = 'Phone disconnected — scan again to reconnect';
        this.render();
      });
      link.onError((e) => {
        this.status =
          'Couldn’t reach the pairing servers from here. Check your internet connection. (In the Claude preview this is expected — use your Vercel link.)';
        this.render();
      });
      link.onMessage((m) => {
        if (m.t === 's') {
          this.last = m;
          this.lastT = performance.now();
        }
      });
    } catch (e) {
      this.status = 'Phone control could not start: ' + String(e);
      this.render();
    }
  }

  padUrl() {
    const u = new URL('pad.html', location.href);
    const q = new URLSearchParams(location.search);
    const keep = new URLSearchParams();
    for (const k of ['link', 'broker']) if (q.get(k)) keep.set(k, q.get(k)!);
    u.search = keep.toString() ? '?' + keep.toString() : '';
    u.hash = this.code;
    return u.toString();
  }

  private render() {
    if (!this.code) return;
    const url = this.padUrl();
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    const local = /localhost|127\.0\.0\.1/.test(location.hostname);
    this.panel.innerHTML = `
      <h2>Use your phone as a controller</h2>
      <div class="qr">${qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true })}</div>
      <ol>
        <li>Open your phone's camera and point it at the code.</li>
        <li>Tap the link, then turn your phone sideways.</li>
      </ol>
      <p class="code">Or open <b>${url.replace(/#.*/, '')}</b> and type <b>${this.code.toUpperCase()}</b></p>
      ${local ? '<p class="warn">You are on localhost — your phone can’t open that. Run <code>npm run dev -- --host</code> and open the game with your computer’s network address instead.</p>' : ''}
      <p class="rp-status ${this.connected ? "ok" : ""}">${this.status}</p>
      <p class="hint">P to close</p>`;
  }

  /** Feed the phone's state into Input; call once per frame. */
  update(dt: number, hud: Omit<HostStatus, 't'>) {
    const s = this.last;
    const fresh = s && performance.now() - this.lastT < 1000; // stale = released
    this.input.setPad(
      fresh && s
        ? {
            x: s.lx,
            y: s.ly,
            steer: s.tilt,
            lookX: s.rx,
            lookY: s.ry,
            codes: s.b.map((b) => BUTTONS[b]).filter(Boolean),
          }
        : null,
    );
    if (s) {
      // look deltas are consumed once
      s.rx = 0;
      s.ry = 0;
    }
    if (this.connected && this.link) {
      this.sendT -= dt;
      if (this.sendT <= 0 || this.buzzQueued) {
        this.sendT = 0.25;
        this.link.send({ t: 'hud', ...hud, buzz: this.buzzQueued || undefined });
        this.buzzQueued = 0;
      }
    }
  }

  /** Vibrate the phone (Android; iPhones ignore it). */
  buzz(ms: number) {
    if (this.connected) this.buzzQueued = Math.max(this.buzzQueued, Math.round(ms));
  }
}
