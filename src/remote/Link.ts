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

/**
 * Backup route: a free public MQTT broker over secure WebSockets. Both the
 * game and the phone connect *out* to the broker, so it works on any network
 * (school Wi-Fi, cellular, VPNs) where a direct WebRTC connection is blocked.
 * Slightly more delay than direct, still fine for a controller.
 */
const BROKERS = ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt'];

function brokerList() {
  const custom = new URLSearchParams(location.search).get('broker');
  return custom ? [custom] : BROKERS;
}

interface Relay {
  send(m: Msg): void;
  close(): void;
}

async function relay(code: string, role: 'host' | 'pad', onMsg: (m: Msg) => void, onError: (e: string) => void): Promise<Relay | null> {
  let mqtt: typeof import('mqtt');
  try {
    mqtt = await import('mqtt');
  } catch {
    onError('relay-unavailable');
    return null;
  }
  const mine = `lsr/${code}/${role === 'host' ? 'h2p' : 'p2h'}`;
  const theirs = `lsr/${code}/${role === 'host' ? 'p2h' : 'h2p'}`;
  for (const url of brokerList()) {
    const client = mqtt.connect(url, { connectTimeout: 6000, reconnectPeriod: 0, clean: true, clientId: `lsr_${role}_${code}_${Math.random().toString(36).slice(2, 8)}` });
    const ok = await new Promise<boolean>((res) => {
      client.once('connect', () => res(true));
      client.once('error', () => res(false));
      setTimeout(() => res(false), 7000);
    });
    if (!ok) {
      client.end(true);
      continue;
    }
    client.subscribe(theirs, { qos: 0 });
    client.on('message', (_t, buf) => {
      try {
        onMsg(JSON.parse(new TextDecoder().decode(buf)) as Msg);
      } catch {
        /* ignore junk */
      }
    });
    return {
      send: (m) => client.connected && client.publish(mine, JSON.stringify(m), { qos: 0 }),
      close: () => client.end(true),
    };
  }
  onError('relay-unavailable');
  return null;
}

/**
 * Game side: wait for a phone with this code, on both routes at once
 * (direct WebRTC and the relay). Whichever the phone reaches is used.
 */
export async function hostLink(code: string): Promise<Link> {
  if (useLocal()) return localLink(code, 'host');
  const h = new Handlers();
  let open = false;
  let via: 'direct' | 'relay' | '' = '';
  const opened = (how: 'direct' | 'relay') => {
    if (how === 'direct') via = 'direct';
    else if (!via) via = 'relay';
    if (!open) {
      open = true;
      h.open.forEach((f) => f());
    }
  };
  const got = (m: Msg, how: 'direct' | 'relay') => {
    if (m.t === 'hello') {
      opened(how);
      if (how === 'relay') rel?.send({ t: 'hello', ua: 'game' });
      return;
    }
    if (m.t === 'bye') {
      open = false;
      via = '';
      h.closeF.forEach((f) => f());
      return;
    }
    if (!open) opened(how);
    // ignore the relay's copy once a direct link exists
    if (how === 'relay' && via === 'direct') return;
    h.msg.forEach((f) => f(m));
  };
  const errs: string[] = [];
  const fail = (e: string) => {
    errs.push(e);
    // only complain if both routes are down
    if (errs.includes('relay-unavailable') && errs.some((x) => x !== 'relay-unavailable')) h.err.forEach((f) => f(e));
  };

  let conn: import('peerjs').DataConnection | null = null;
  let peer: import('peerjs').Peer | null = null;
  try {
    const { Peer } = await import('peerjs');
    peer = new Peer(peerId(code), { debug: 0 });
    peer.on('error', (e) => fail(String((e as { type?: string }).type ?? e)));
    peer.on('connection', (c) => {
      conn?.close();
      conn = c;
      c.on('open', () => opened('direct'));
      c.on('data', (d) => got(d as Msg, 'direct'));
      c.on('close', () => {
        if (via === 'direct') {
          via = '';
          open = false;
          h.closeF.forEach((f) => f());
        }
      });
    });
  } catch {
    fail('direct-unavailable');
  }
  const rel = await relay(code, 'host', (m) => got(m, 'relay'), fail);

  return {
    send: (m) => {
      if (via === 'direct' && conn?.open) conn.send(m);
      else rel?.send(m);
    },
    onMessage: (f) => h.msg.push(f),
    onOpen: (f) => h.open.push(f),
    onClose: (f) => h.closeF.push(f),
    onError: (f) => h.err.push(f),
    close: () => {
      peer?.destroy();
      rel?.close();
    },
  };
}

/**
 * Phone side: try a direct connection first; if it isn't up within a few
 * seconds (or fails), switch to the relay.
 */
export async function padLink(code: string): Promise<Link & { via(): string }> {
  if (useLocal()) return Object.assign(localLink(code, 'pad'), { via: () => 'local' });
  const h = new Handlers();
  let via: 'direct' | 'relay' | '' = '';
  let conn: import('peerjs').DataConnection | null = null;
  let peer: import('peerjs').Peer | null = null;
  let rel: Relay | null = null;
  let relayStarted = false;

  const use = (how: 'direct' | 'relay') => {
    if (via) return;
    via = how;
    if (how === 'direct') rel?.close();
    else peer?.destroy();
    h.open.forEach((f) => f());
  };
  const startRelay = async () => {
    if (relayStarted || via) return;
    relayStarted = true;
    rel = await relay(
      code,
      'pad',
      (m) => {
        if (m.t === 'hello') use('relay');
        else if (m.t === 'bye') h.closeF.forEach((f) => f());
        else {
          if (!via) use('relay');
          if (via === 'relay') h.msg.forEach((f) => f(m));
        }
      },
      (e) => h.err.forEach((f) => f(e)),
    );
    // keep saying hello until the game answers
    const hi = setInterval(() => {
      if (via) return clearInterval(hi);
      rel?.send({ t: 'hello', ua: navigator.userAgent });
    }, 700);
    rel?.send({ t: 'hello', ua: navigator.userAgent });
  };

  try {
    const { Peer } = await import('peerjs');
    peer = new Peer({ debug: 0 });
    peer.on('error', () => void startRelay());
    peer.on('open', () => {
      // unreliable + unordered: a lost stick update is better than a late one
      conn = peer!.connect(peerId(code), { reliable: false });
      conn.on('open', () => {
        if (via === 'relay') return;
        conn!.send({ t: 'hello', ua: navigator.userAgent });
        use('direct');
      });
      conn.on('data', (d) => via === 'direct' && h.msg.forEach((f) => f(d as Msg)));
      conn.on('close', () => via === 'direct' && h.closeF.forEach((f) => f()));
      conn.on('error', () => void startRelay());
    });
  } catch {
    void startRelay();
  }
  setTimeout(() => void startRelay(), 4500);

  return {
    send: (m) => {
      if (via === 'direct' && conn?.open) conn.send(m);
      else if (via === 'relay') rel?.send(m);
    },
    onMessage: (f) => h.msg.push(f),
    onOpen: (f) => h.open.push(f),
    onClose: (f) => h.closeF.push(f),
    onError: (f) => h.err.push(f),
    close: () => {
      peer?.destroy();
      rel?.close();
    },
    via: () => via,
  };
}
