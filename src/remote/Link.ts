/**
 * The connection between the game (host) and a phone (pad).
 *
 * Normally this is a WebRTC data channel set up through PeerJS's free public
 * signaling server: the game registers a short random ID, the phone opens
 * pad.html#<id> (from the QR code) and connects straight to the game — after
 * the handshake no server sits in the middle, so input latency is just the
 * local network. With `?link=local` on both pages it uses a BroadcastChannel
 * instead (two tabs in one browser), which is how the automated tests run.
 */

export interface PadState {
  t: 's';
  /** left stick, -1..1 (y up = forward) */
  lx: number;
  ly: number;
  /** camera look, pixels-ish per message */
  rx: number;
  ry: number;
  /** tilt steering, -1..1 (null when off) */
  tilt: number | null;
  /** held buttons */
  b: string[];
}

export interface HostStatus {
  t: 'hud';
  mode: 'car' | 'foot';
  health: number;
  armor: number;
  stars: number;
  weapon: string;
  ammo: string;
  cash: number;
  station: string;
  name: string;
  /** buzz the phone (ms) */
  buzz?: number;
}

export type Msg = PadState | HostStatus | { t: 'hello'; ua: string } | { t: 'bye' };

export interface Link {
  send(m: Msg): void;
  onMessage(f: (m: Msg) => void): void;
  onOpen(f: () => void): void;
  onClose(f: () => void): void;
  onError(f: (e: string) => void): void;
  close(): void;
}

const useLocal = () => new URLSearchParams(location.search).get('link') === 'local';

export function newPairCode() {
  const a = 'abcdefghjkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += a[Math.floor(Math.random() * a.length)];
  return s;
}

const peerId = (code: string) => `lone-star-run-${code}`;

class Handlers {
  msg: ((m: Msg) => void)[] = [];
  open: (() => void)[] = [];
  closeF: (() => void)[] = [];
  err: ((e: string) => void)[] = [];
}

function localLink(code: string, role: 'host' | 'pad'): Link {
  const ch = new BroadcastChannel('lsr-pad-' + code);
  const h = new Handlers();
  let open = false;
  ch.onmessage = (e) => {
    const { from, m } = e.data as { from: string; m: Msg };
    if (from === role) return;
    if (!open) {
      open = true;
      h.open.forEach((f) => f());
      if (role === 'pad') ch.postMessage({ from: role, m: { t: 'hello', ua: 'local' } });
    }
    if (m.t === 'bye') h.closeF.forEach((f) => f());
    else h.msg.forEach((f) => f(m));
  };
  if (role === 'pad') setTimeout(() => ch.postMessage({ from: role, m: { t: 'hello', ua: 'local' } }), 50);
  return {
    send: (m) => ch.postMessage({ from: role, m }),
    onMessage: (f) => h.msg.push(f),
    onOpen: (f) => h.open.push(f),
    onClose: (f) => h.closeF.push(f),
    onError: (f) => h.err.push(f),
    close: () => {
      ch.postMessage({ from: role, m: { t: 'bye' } });
      ch.close();
    },
  };
}

/** Game side: wait for a phone to connect with this code. */
export async function hostLink(code: string): Promise<Link> {
  if (useLocal()) return localLink(code, 'host');
  const h = new Handlers();
  const { Peer } = await import('peerjs');
  const peer = new Peer(peerId(code), { debug: 0 });
  let conn: import('peerjs').DataConnection | null = null;
  peer.on('error', (e) => h.err.forEach((f) => f(String((e as { type?: string }).type ?? e))));
  peer.on('connection', (c) => {
    conn?.close();
    conn = c;
    c.on('open', () => h.open.forEach((f) => f()));
    c.on('data', (d) => h.msg.forEach((f) => f(d as Msg)));
    c.on('close', () => h.closeF.forEach((f) => f()));
  });
  return {
    send: (m) => conn?.open && conn.send(m),
    onMessage: (f) => h.msg.push(f),
    onOpen: (f) => h.open.push(f),
    onClose: (f) => h.closeF.push(f),
    onError: (f) => h.err.push(f),
    close: () => peer.destroy(),
  };
}

/** Phone side: connect to the game showing this code. */
export async function padLink(code: string): Promise<Link> {
  if (useLocal()) return localLink(code, 'pad');
  const h = new Handlers();
  const { Peer } = await import('peerjs');
  const peer = new Peer({ debug: 0 });
  let conn: import('peerjs').DataConnection | null = null;
  peer.on('error', (e) => h.err.forEach((f) => f(String((e as { type?: string }).type ?? e))));
  peer.on('open', () => {
    // unreliable + unordered: a lost stick update is better than a late one
    conn = peer.connect(peerId(code), { reliable: false });
    conn.on('open', () => {
      conn!.send({ t: 'hello', ua: navigator.userAgent });
      h.open.forEach((f) => f());
    });
    conn.on('data', (d) => h.msg.forEach((f) => f(d as Msg)));
    conn.on('close', () => h.closeF.forEach((f) => f()));
  });
  return {
    send: (m) => conn?.open && conn.send(m),
    onMessage: (f) => h.msg.push(f),
    onOpen: (f) => h.open.push(f),
    onClose: (f) => h.closeF.push(f),
    onError: (f) => h.err.push(f),
    close: () => peer.destroy(),
  };
}
