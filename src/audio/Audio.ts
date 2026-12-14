import { Radio } from './Radio';

/**
 * All game sound, synthesized live with the Web Audio API (no audio files):
 * the player's engine (RPM with gear changes), tire screech, wind, crashes,
 * gunfire with an echo off the buildings, sirens that get louder and pan as
 * cops close in, footsteps, UI cues, city ambience (traffic hum, birds by
 * day, crickets at night, crowds on Sixth Street) and the car radio.
 *
 * Sounds are positioned with simple distance falloff + stereo pan relative
 * to the camera, which is cheaper than full 3D panners and plenty for this.
 */

export type GunKind = 'pistol' | 'smg' | 'shotgun' | 'rifle' | 'fists';
export type UiKind = 'cash' | 'pass' | 'fail' | 'star' | 'click' | 'reload' | 'empty' | 'pickup' | 'buy';

export interface AudioFrame {
  listener: { x: number; z: number; yaw: number };
  car: null | {
    kind: string;
    speed: number;
    throttle: number;
    health: number;
    sputtering: boolean;
    skid: number;
    airborne: boolean;
    dead: boolean;
  };
  indoor: string | null; // place kind when inside
  night: number; // 0 day .. 1 night
  district: string;
  sirens: { x: number; z: number }[];
  trafficNear: number;
}

interface EngineVoice {
  a: OscillatorNode;
  b: OscillatorNode;
  sub: OscillatorNode;
  filter: BiquadFilterNode;
  gain: GainNode;
  rattle: GainNode;
}

interface SirenVoice {
  osc: OscillatorNode;
  lfo: OscillatorNode;
  lfoGain: GainNode;
  gain: GainNode;
  pan: StereoPannerNode;
}

const GEARS = [0, 8, 15, 23, 32, 43, 99];

export class GameAudio {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private amb!: GainNode;
  private ambFilter!: BiquadFilterNode;
  private reverb!: ConvolverNode;
  private reverbSend!: GainNode;
  private noise!: AudioBuffer;
  private engine: EngineVoice | null = null;
  private tires!: GainNode;
  private wind!: GainNode;
  private hum!: GainNode;
  private crickets!: GainNode;
  private crowd!: GainNode;
  private crowdBass!: GainNode;
  private sirens: SirenVoice[] = [];
  private birdT = 2;
  private crowdT = 0;
  private hornT = 8;
  private rpm = 900;
  private gear = 1;
  private shiftT = 0;
  private listener = { x: 0, z: 0, yaw: 0 };
  readonly radio = new Radio();
  muted = false;
  /** Counts of sounds played, for tests. */
  readonly played: Record<string, number> = {};

  /** Create / resume the audio context. Must be called from a user gesture. */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.build();
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  get ready() {
    return !!this.ctx;
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.9, this.ctx.currentTime, 0.05);
    if (this.muted) speechSynthesis?.cancel?.();
    return this.muted;
  }

  private build() {
    const c = this.ctx!;
    this.master = c.createGain();
    this.master.gain.value = this.muted ? 0 : 0.9;
    // gentle limiter so crashes + guns + radio never clip
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.ratio.value = 6;
    comp.attack.value = 0.003;
    comp.release.value = 0.2;
    this.master.connect(comp).connect(c.destination);

    this.sfx = c.createGain();
    this.sfx.connect(this.master);
    this.amb = c.createGain();
    this.ambFilter = c.createBiquadFilter();
    this.ambFilter.type = 'lowpass';
    this.ambFilter.frequency.value = 18000;
    this.amb.connect(this.ambFilter).connect(this.master);

    // noise buffer shared by everything
    const len = c.sampleRate * 2;
    this.noise = c.createBuffer(1, len, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // city echo: a short decaying impulse response (slap-back off buildings)
    this.reverb = c.createConvolver();
    const irLen = Math.floor(c.sampleRate * 1.6);
    const ir = c.createBuffer(2, irLen, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      for (let i = 0; i < irLen; i++) {
        const t = i / c.sampleRate;
        // a few distinct slaps, then a diffuse tail
        const slap = [0.09, 0.17, 0.31].some((s) => Math.abs(t - s - ch * 0.012) < 0.004) ? 0.7 : 0;
        data[i] = ((Math.random() * 2 - 1) * 0.35 + slap * (Math.random() < 0.5 ? 1 : -1)) * Math.exp(-t * 3.2);
      }
    }
    this.reverb.buffer = ir;
    this.reverbSend = c.createGain();
    this.reverbSend.gain.value = 0.5;
    this.reverbSend.connect(this.reverb).connect(this.master);

    // continuous layers
    this.tires = this.loopNoise([{ type: 'bandpass', f: 1900, q: 4 }, { type: 'peaking', f: 2700, q: 3, g: 8 }], this.sfx);
    this.wind = this.loopNoise([{ type: 'highpass', f: 500, q: 0.5 }, { type: 'lowpass', f: 3500, q: 0.5 }], this.sfx);
    this.hum = this.loopNoise([{ type: 'lowpass', f: 320, q: 0.7 }], this.amb, true);
    this.crowd = this.loopNoise([{ type: 'bandpass', f: 700, q: 0.8 }], this.amb);
    // crickets: a high tone chopped into fast pulses
    {
      const o = c.createOscillator();
      o.frequency.value = 4400;
      const am = c.createGain();
      am.gain.value = 0;
      const lfo = c.createOscillator();
      lfo.type = 'square';
      lfo.frequency.value = 22;
      const lfoAmt = c.createGain();
      lfoAmt.gain.value = 0.5;
      lfo.connect(lfoAmt).connect(am.gain);
      this.crickets = c.createGain();
      this.crickets.gain.value = 0;
      o.connect(am).connect(this.crickets).connect(this.amb);
      o.start();
      lfo.start();
    }
    // distant club bass on Sixth Street at night
    this.crowdBass = c.createGain();
    this.crowdBass.gain.value = 0;
    const bassLp = c.createBiquadFilter();
    bassLp.type = 'lowpass';
    bassLp.frequency.value = 180;
    this.crowdBass.connect(bassLp).connect(this.amb);

    this.radio.attach(c, this.master);
  }

  private loopNoise(filters: { type: BiquadFilterType; f: number; q: number; g?: number }[], dest: AudioNode, brown = false) {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    let node: AudioNode = src;
    if (brown) {
      // darker rumble: extra lowpass stages
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 120;
      node = node.connect(lp);
    }
    for (const f of filters) {
      const b = c.createBiquadFilter();
      b.type = f.type;
      b.frequency.value = f.f;
      b.Q.value = f.q;
      if (f.g) b.gain.value = f.g;
      node = node.connect(b);
    }
    const g = c.createGain();
    g.gain.value = 0;
    node.connect(g).connect(dest);
    src.start(0, Math.random() * 1.5);
    return g;
  }

  // ------------------------------------------------------------------ helpers
  private count(k: string) {
    this.played[k] = (this.played[k] ?? 0) + 1;
  }

  /** Gain + pan for a sound at (x, z) heard from the camera. */
  spatial(x: number, z: number, ref = 12) {
    const l = this.listener;
    const dx = x - l.x, dz = z - l.z;
    const d = Math.hypot(dx, dz);
    const gain = ref / Math.max(ref, d);
    // camera right vector = (sin yaw, cos yaw) in this game's convention
    const right = (dx * Math.sin(l.yaw) + dz * Math.cos(l.yaw)) / Math.max(1, d);
    return { gain, pan: Math.max(-1, Math.min(1, right * 0.85)), dist: d };
  }

  private out(pan: number, reverb = 0) {
    const c = this.ctx!;
    const p = c.createStereoPanner();
    p.pan.value = pan;
    p.connect(this.sfx);
    if (reverb > 0) {
      const s = c.createGain();
      s.gain.value = reverb;
      p.connect(s).connect(this.reverbSend);
    }
    return p;
  }

  private burst(t: number, dest: AudioNode, opts: { dur: number; gain: number; filter?: BiquadFilterType; f?: number; q?: number; fEnd?: number; attack?: number }) {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const g = c.createGain();
    const a = opts.attack ?? 0.002;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(opts.gain, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + opts.dur);
    let node: AudioNode = src;
    if (opts.filter) {
      const b = c.createBiquadFilter();
      b.type = opts.filter;
      b.frequency.setValueAtTime(opts.f ?? 1000, t);
      if (opts.fEnd) b.frequency.exponentialRampToValueAtTime(opts.fEnd, t + opts.dur);
      b.Q.value = opts.q ?? 0.7;
      node = node.connect(b);
    }
    node.connect(g).connect(dest);
    src.start(t, Math.random() * 1.5, opts.dur + 0.05);
  }

  private tone(t: number, dest: AudioNode, opts: { f: number; fEnd?: number; dur: number; gain: number; type?: OscillatorType; attack?: number }) {
    const c = this.ctx!;
    const o = c.createOscillator();
    o.type = opts.type ?? 'sine';
    o.frequency.setValueAtTime(opts.f, t);
    if (opts.fEnd) o.frequency.exponentialRampToValueAtTime(opts.fEnd, t + opts.dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(opts.gain, t + (opts.attack ?? 0.005));
    g.gain.exponentialRampToValueAtTime(0.0001, t + opts.dur);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + opts.dur + 0.05);
  }

  // ------------------------------------------------------------------ one-shots
  gunshot(kind: GunKind, x: number, z: number) {
    if (!this.ctx || kind === 'fists') return;
    this.count('gun');
    const t = this.ctx.currentTime;
    const s = this.spatial(x, z, 14);
    if (s.dist > 400) return;
    const far = Math.min(1, s.dist / 150);
    const dest = this.out(s.pan, 0.35 + far * 0.6);
    const loud = { pistol: 0.9, smg: 0.7, shotgun: 1.2, rifle: 1.05 }[kind] * s.gain;
    const dur = { pistol: 0.16, smg: 0.1, shotgun: 0.35, rifle: 0.2 }[kind];
    // the crack: bright noise, darker with distance
    this.burst(t, dest, { dur, gain: loud, filter: 'lowpass', f: 9000 - far * 7000, fEnd: 900, q: 0.5 });
    // the body: a low thump
    this.tone(t, dest, { f: kind === 'shotgun' ? 110 : 150, fEnd: 40, dur: dur * 1.2, gain: loud * 0.9 });
    if (kind === 'rifle') this.burst(t, dest, { dur: 0.05, gain: loud * 0.6, filter: 'highpass', f: 3000 });
  }

  /** Mechanical sounds of the player's own gun. */
  ui(kind: UiKind) {
    if (!this.ctx) return;
    this.count('ui:' + kind);
    const t = this.ctx.currentTime;
    const d = this.out(0);
    const note = (n: number, at: number, dur = 0.18, g = 0.18, type: OscillatorType = 'triangle') =>
      this.tone(t + at, d, { f: 440 * Math.pow(2, (n - 69) / 12), dur, gain: g, type, attack: 0.01 });
    switch (kind) {
      case 'cash': note(88, 0, 0.12); note(93, 0.08, 0.25); break;
      case 'pickup': note(84, 0, 0.1); note(88, 0.07, 0.1); note(91, 0.14, 0.3); break;
      case 'buy': note(81, 0, 0.1, 0.14); note(86, 0.06, 0.2, 0.14); break;
      case 'pass': [72, 76, 79, 84].forEach((n, i) => note(n, i * 0.11, 0.5, 0.16, 'square')); break;
      case 'fail': [67, 63, 60].forEach((n, i) => note(n, i * 0.16, 0.45, 0.16, 'sawtooth')); break;
      case 'star': note(76, 0, 0.12, 0.2, 'square'); note(76, 0.16, 0.12, 0.2, 'square'); break;
      case 'click': this.burst(t, d, { dur: 0.03, gain: 0.25, filter: 'highpass', f: 2500 }); break;
      case 'empty': this.burst(t, d, { dur: 0.025, gain: 0.3, filter: 'bandpass', f: 3500, q: 3 }); break;
      case 'reload':
        this.burst(t, d, { dur: 0.04, gain: 0.35, filter: 'bandpass', f: 1800, q: 2 });
        this.burst(t + 0.35, d, { dur: 0.06, gain: 0.45, filter: 'bandpass', f: 1200, q: 2 });
        break;
    }
  }

  /** Car crash. strength ≈ damage points (0..50). */
  crash(strength: number, x: number, z: number) {
    if (!this.ctx || strength < 0.5) return;
    this.count('crash');
    const t = this.ctx.currentTime;
    const s = this.spatial(x, z, 15);
    const k = Math.min(1, strength / 25) * s.gain;
    const d = this.out(s.pan, 0.25);
    this.burst(t, d, { dur: 0.35 + k * 0.4, gain: 0.4 + k * 0.9, filter: 'lowpass', f: 2500, fEnd: 200 });
    this.tone(t, d, { f: 90, fEnd: 35, dur: 0.3, gain: 0.5 + k * 0.6 });
    // metal: a few clangy inharmonic partials
    for (const f of [287, 463, 811, 1290]) this.tone(t, d, { f: f * (0.9 + Math.random() * 0.2), dur: 0.25 + k * 0.5, gain: 0.05 + k * 0.08, type: 'triangle' });
    // breaking glass on big hits
    if (strength > 14) for (let i = 0; i < 10; i++) this.tone(t + 0.02 + Math.random() * 0.25, d, { f: 3000 + Math.random() * 4000, dur: 0.08, gain: 0.05 * s.gain, type: 'sine' });
  }

  /** Something soft being hit (a person, a punch). */
  thud(x: number, z: number, g = 1) {
    if (!this.ctx) return;
    this.count('thud');
    const t = this.ctx.currentTime;
    const s = this.spatial(x, z, 10);
    const d = this.out(s.pan);
    this.burst(t, d, { dur: 0.12, gain: 0.6 * g * s.gain, filter: 'lowpass', f: 600 });
    this.tone(t, d, { f: 120, fEnd: 50, dur: 0.12, gain: 0.5 * g * s.gain });
  }

  /** Trees, lamp posts, hydrants snapping. */
  snap(x: number, z: number) {
    if (!this.ctx) return;
    this.count('snap');
    const t = this.ctx.currentTime;
    const s = this.spatial(x, z, 12);
    const d = this.out(s.pan, 0.2);
    this.burst(t, d, { dur: 0.3, gain: 0.7 * s.gain, filter: 'bandpass', f: 900, q: 1.2, fEnd: 300 });
    this.tone(t, d, { f: 520, fEnd: 180, dur: 0.4, gain: 0.12 * s.gain, type: 'square' });
  }

  explosion(x: number, z: number) {
    if (!this.ctx) return;
    this.count('explosion');
    const t = this.ctx.currentTime;
    const s = this.spatial(x, z, 30);
    const d = this.out(s.pan, 0.8);
    this.burst(t, d, { dur: 2.4, gain: 1.3 * s.gain, filter: 'lowpass', f: 2500, fEnd: 80, attack: 0.01 });
    this.tone(t, d, { f: 70, fEnd: 22, dur: 1.4, gain: 1.2 * s.gain });
  }

  footstep(run: boolean) {
    if (!this.ctx) return;
    this.count('step');
    const t = this.ctx.currentTime;
    const d = this.out((Math.random() - 0.5) * 0.2);
    this.burst(t, d, { dur: 0.07, gain: run ? 0.16 : 0.09, filter: 'bandpass', f: 380 + Math.random() * 200, q: 1.5 });
  }

  /** Door slam / getting in or out of a car. */
  door() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const d = this.out(0, 0.1);
    this.burst(t, d, { dur: 0.15, gain: 0.5, filter: 'lowpass', f: 900 });
    this.tone(t, d, { f: 140, fEnd: 70, dur: 0.12, gain: 0.35 });
  }

  /** Starter motor + catch, when getting into a car. */
  ignition() {
    if (!this.ctx) return;
    this.count('ignition');
    const t = this.ctx.currentTime;
    const d = this.out(0);
    for (let i = 0; i < 4; i++) this.burst(t + 0.15 + i * 0.09, d, { dur: 0.07, gain: 0.18, filter: 'bandpass', f: 220, q: 2 });
    this.rpm = 2600;
  }

  horn(x: number, z: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const s = this.spatial(x, z, 20);
    const d = this.out(s.pan, 0.3);
    for (const f of [392, 494]) this.tone(t, d, { f, dur: 0.45, gain: 0.07 * s.gain, type: 'sawtooth', attack: 0.02 });
  }

  // ------------------------------------------------------------------ per frame
  update(dt: number, f: AudioFrame) {
    const c = this.ctx;
    if (!c) return;
    const now = c.currentTime;
    this.listener = f.listener;
    const set = (p: AudioParam, v: number, tc = 0.06) => p.setTargetAtTime(v, now, tc);

    // ---- engine
    if (f.car && !f.car.dead) {
      if (!this.engine) this.engine = this.makeEngine();
      const e = this.engine;
      const car = f.car;
      const sp = Math.abs(car.speed);
      // pick a gear from road speed; revs climb through each gear
      let g = 1;
      while (g < GEARS.length - 2 && sp > GEARS[g]) g++;
      if (g !== this.gear) {
        if (g > this.gear) this.shiftT = 0.18; // lift on upshift
        this.gear = g;
      }
      this.shiftT = Math.max(0, this.shiftT - dt);
      const lo = GEARS[g - 1], hi = GEARS[g];
      const frac = Math.min(1, (sp - lo) / (hi - lo));
      const thr = Math.max(0, Math.abs(car.throttle));
      let target = 950 + frac * 4600 * (0.6 + 0.4 * thr);
      if (sp < 2) target = 950 + thr * 3800; // revving in place
      if (car.skid > 0.5 && thr > 0.5) target += 900; // wheelspin
      if (car.airborne && thr > 0.3) target = 6200;
      if (this.shiftT > 0) target *= 0.72;
      this.rpm += (target - this.rpm) * Math.min(1, dt * (target > this.rpm ? 7 : 4));
      const pitch = { sports: 1.25, van: 0.78, police: 1.05 }[car.kind] ?? 1;
      const fire = (this.rpm / 60) * 2 * pitch; // 4-cylinder firing frequency
      set(e.a.frequency, fire, 0.03);
      set(e.b.frequency, fire * 0.5, 0.03);
      set(e.sub.frequency, fire * 0.25, 0.03);
      set(e.filter.frequency, 300 + this.rpm * 0.35 + thr * 900, 0.05);
      const load = car.sputtering ? 0.05 : 0.16 + thr * 0.2;
      set(e.gain.gain, load);
      set(e.rattle.gain, car.health < 40 ? (1 - car.health / 40) * 0.12 : 0);
    } else if (this.engine) {
      const e = this.engine;
      set(e.gain.gain, 0, 0.15);
      set(e.rattle.gain, 0, 0.1);
      if (!f.car) {
        const old = e;
        this.engine = null;
        setTimeout(() => [old.a, old.b, old.sub].forEach((o) => o.stop()), 800);
      }
    }
    // tires + wind (player's car only)
    const sp = f.car ? Math.abs(f.car.speed) : 0;
    set(this.tires.gain, f.car ? Math.min(0.5, f.car.skid * 0.5 * Math.min(1, sp / 6 + 0.3)) : 0, 0.04);
    set(this.wind.gain, f.car ? Math.min(0.35, (sp / 50) ** 2 * 0.35) : 0, 0.2);

    // ---- sirens: nearest two units, louder and panned as they approach
    const sirens = [...f.sirens].map((s) => ({ s, sp: this.spatial(s.x, s.z, 18) })).sort((a, b) => a.sp.dist - b.sp.dist).slice(0, 2);
    while (this.sirens.length < 2) this.sirens.push(this.makeSiren(this.sirens.length));
    this.sirens.forEach((v, i) => {
      const s = sirens[i];
      set(v.gain.gain, s && s.sp.dist < 350 ? 0.16 * s.sp.gain : 0, 0.15);
      if (s) set(v.pan.pan, s.sp.pan, 0.1);
      // close up they switch from wail to yelp
      if (s) set(v.lfo.frequency, s.sp.dist < 35 ? 3.2 + i * 0.3 : 0.28 + i * 0.05, 0.3);
    });

    // ---- ambience
    const indoor = f.indoor !== null;
    set(this.ambFilter.frequency, indoor ? 500 : 18000, 0.2);
    const day = 1 - f.night;
    set(this.hum.gain, (0.05 + 0.1 * day + Math.min(0.12, f.trafficNear * 0.015)) * (indoor ? 0.5 : 1), 0.5);
    set(this.crickets.gain, !indoor && f.night > 0.6 ? 0.012 : 0, 1);
    const party = (f.district === 'Sixth Street' || f.district === 'Rainey Street' || f.district === 'Red River') && f.night > 0.4;
    set(this.crowd.gain, party ? 0.12 : indoor && f.indoor === 'bar' ? 0.08 : 0, 0.8);
    set(this.crowdBass.gain, party && !f.car ? 0.5 : party ? 0.25 : 0, 0.8);
    if (party) {
      this.crowdT -= dt;
      if (this.crowdT <= 0) {
        this.crowdT = 60 / 122;
        this.tone(now + 0.02, this.crowdBass, { f: 110, fEnd: 45, dur: 0.25, gain: 0.6 });
      }
    }
    if (!indoor && day > 0.5) {
      this.birdT -= dt;
      if (this.birdT <= 0) {
        this.birdT = 1.5 + Math.random() * 5;
        const d = this.out((Math.random() - 0.5) * 1.6);
        const base = 2600 + Math.random() * 2200;
        const n = 2 + Math.floor(Math.random() * 4);
        for (let i = 0; i < n; i++) this.tone(now + i * 0.11, d, { f: base, fEnd: base * (1.3 + Math.random() * 0.4), dur: 0.07, gain: 0.025 });
      }
    }
    if (!indoor && f.trafficNear > 2) {
      this.hornT -= dt;
      if (this.hornT <= 0) {
        this.hornT = 10 + Math.random() * 20;
        const a = Math.random() * Math.PI * 2;
        this.horn(f.listener.x + Math.cos(a) * 60, f.listener.z + Math.sin(a) * 60);
      }
    }

    // ---- radio: in a car, or the jukebox in a bar
    this.radio.update(f.car ? 'car' : f.indoor === 'bar' ? 'bar' : null, this.muted);
  }

  private makeEngine(): EngineVoice {
    const c = this.ctx!;
    const a = c.createOscillator();
    a.type = 'sawtooth';
    const b = c.createOscillator();
    b.type = 'square';
    const sub = c.createOscillator();
    sub.type = 'sine';
    const filter = c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 2.5;
    const gain = c.createGain();
    gain.gain.value = 0;
    const mixA = c.createGain();
    mixA.gain.value = 0.55;
    const mixB = c.createGain();
    mixB.gain.value = 0.35;
    const mixS = c.createGain();
    mixS.gain.value = 0.9;
    a.connect(mixA).connect(filter);
    b.connect(mixB).connect(filter);
    filter.connect(gain);
    sub.connect(mixS).connect(gain);
    // a damaged engine knocks and rattles
    const rattle = this.loopNoise([{ type: 'bandpass', f: 1400, q: 6 }], gain);
    gain.connect(this.sfx);
    a.start();
    b.start();
    sub.start();
    return { a, b, sub, filter, gain, rattle };
  }

  private makeSiren(i: number): SirenVoice {
    const c = this.ctx!;
    const osc = c.createOscillator();
    osc.type = 'square';
    osc.frequency.value = 900 + i * 40;
    const lfo = c.createOscillator();
    lfo.type = 'triangle';
    lfo.frequency.value = 0.28;
    const lfoGain = c.createGain();
    lfoGain.gain.value = 380;
    lfo.connect(lfoGain).connect(osc.frequency);
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2200;
    const gain = c.createGain();
    gain.gain.value = 0;
    const pan = c.createStereoPanner();
    osc.connect(lp).connect(gain).connect(pan).connect(this.sfx);
    const send = c.createGain();
    send.gain.value = 0.3;
    pan.connect(send).connect(this.reverbSend);
    osc.start();
    lfo.start();
    return { osc, lfo, lfoGain, gain, pan };
  }
}
