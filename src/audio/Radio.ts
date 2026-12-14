/**
 * The car radio: four stations of procedurally composed, original music,
 * synthesized live. Each station keeps "playing" while you're tuned away
 * (position is based on the clock, like real radio), and every song is
 * generated from a seed: key, tempo, chord progression, a melody motif and
 * an intro / verse / chorus / outro structure. Between songs (and when you
 * tune in) the DJ says the station ident with the browser's speech voice.
 */

type Genre = 'country' | 'hiphop' | 'synth' | 'blues';

export interface Station {
  name: string;
  freq: string;
  tagline: string;
  genre: Genre;
  color: string;
}

export const STATIONS: Station[] = [
  { name: 'The Armadillo', freq: '101.5', tagline: 'Texas country, all day long', genre: 'country', color: '#f5c542' },
  { name: 'KEAST', freq: '88.7', tagline: 'the sound of East Austin', genre: 'hiphop', color: '#c084fc' },
  { name: 'Neon Sixth', freq: '97.3', tagline: 'late nights on Sixth Street', genre: 'synth', color: '#ff4fa3' },
  { name: 'Red River Blues', freq: '105.9', tagline: 'blues from the live music capital of the world', genre: 'blues', color: '#4fa3ff' },
];

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];
const PENTA_MAJ = [0, 2, 4, 7, 9];
const PENTA_MIN = [0, 3, 5, 7, 10];
const BLUES = [0, 3, 5, 6, 7, 10];

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

interface Song {
  start: number; // ctx time
  bpm: number;
  swing: number;
  key: number; // midi root
  minor: boolean;
  chords: number[][]; // per bar: semitone offsets from key (chord tones)
  roots: number[]; // per bar
  motif: { step: number; deg: number; len: number }[]; // 2-bar phrase, 32 steps
  bars: number;
  kickPat: number[];
  index: number;
}

const SONG_BARS = 44;
const GAP = 2.2; // seconds of DJ talk between songs

export class Radio {
  private ctx: AudioContext | null = null;
  private bus!: GainNode;
  private tone!: BiquadFilterNode;
  private noise!: AudioBuffer;
  station = Math.floor(Math.random() * STATIONS.length);
  on = true;
  private songs = new Map<number, Song>();
  private nextStep = -1;
  private active: 'car' | 'bar' | null = null;
  private epoch = 0;
  /** Steps scheduled so far (tests). */
  scheduled = 0;

  attach(ctx: AudioContext, dest: AudioNode) {
    this.ctx = ctx;
    this.bus = ctx.createGain();
    this.bus.gain.value = 0;
    this.tone = ctx.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.frequency.value = 9000;
    this.bus.connect(this.tone).connect(dest);
    const len = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.epoch = ctx.currentTime - Math.random() * 600;
  }

  get current(): Station | null {
    return this.on ? STATIONS[this.station] : null;
  }

  /** Next station (or off after the last one). Returns what's now playing. */
  next() {
    if (!this.on) {
      this.on = true;
      this.station = 0;
    } else if (this.station === STATIONS.length - 1) this.on = false;
    else this.station++;
    this.nextStep = -1;
    if (this.ctx) this.bus.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01);
    if (this.on) this.ident(true);
    else speechSynthesis?.cancel?.();
    return this.current;
  }

  update(mode: 'car' | 'bar' | null, muted: boolean) {
    const c = this.ctx;
    if (!c) return;
    const now = c.currentTime;
    if (mode !== this.active) {
      this.active = mode;
      this.nextStep = -1;
      if (mode && this.on) this.ident(false);
      if (!mode) speechSynthesis?.cancel?.();
    }
    const playing = !!mode && this.on;
    this.bus.gain.setTargetAtTime(playing ? (mode === 'bar' ? 0.42 : 0.34) : 0, now, playing ? 0.4 : 0.15);
    this.tone.frequency.setTargetAtTime(mode === 'bar' ? 3800 : 9000, now, 0.2);
    if (!playing || muted) return;

    const song = this.songAt(this.station, now);
    const stepDur = 60 / song.bpm / 4;
    const total = song.bars * 16;
    const cur = Math.floor((now - song.start) / stepDur);
    if (this.nextStep < 0 || this.nextStep < cur - 4) this.nextStep = Math.max(0, cur + 1);
    while (this.nextStep < total) {
      const swingOff = this.nextStep % 2 === 1 ? song.swing * stepDur : 0;
      const t = song.start + this.nextStep * stepDur + swingOff;
      if (t > now + 0.15) break;
      if (t > now - 0.02) this.playStep(song, this.nextStep, t, stepDur);
      this.nextStep++;
      this.scheduled++;
    }
    if (this.nextStep >= total && now > song.start + total * stepDur) {
      // song over: the DJ talks, then the next song
      this.nextStep = -1;
      this.ident(false);
    }
  }

  private ident(switched: boolean) {
    const st = STATIONS[this.station];
    const synth = typeof speechSynthesis !== 'undefined' ? speechSynthesis : null;
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return;
    try {
      synth.cancel();
      const lines = switched
        ? [`${st.freq}, ${st.name}.`, `You're listening to ${st.name}, ${st.freq}.`]
        : [`${st.name}, ${st.freq}. ${st.tagline}.`, `This is ${st.name}, ${st.tagline}. Stay safe out there, Austin.`, `${st.freq} ${st.name}. Traffic on I-35? Yeah. Always.`];
      const u = new SpeechSynthesisUtterance(lines[Math.floor(Math.random() * lines.length)]);
      u.rate = st.genre === 'blues' ? 0.92 : 1.08;
      u.pitch = { country: 0.9, hiphop: 0.8, synth: 1.15, blues: 0.7 }[st.genre];
      u.volume = 0.8;
      synth.speak(u);
    } catch {
      /* speech unavailable */
    }
  }

  // ------------------------------------------------------------------ songs
  private songAt(station: number, now: number): Song {
    let s = this.songs.get(station);
    if (!s) {
      // find where this station "is" right now, as if it had been playing since epoch
      let t = this.epoch + station * 37;
      let i = 0;
      for (;;) {
        const cand = this.makeSong(station, i, t);
        const end = cand.start + (cand.bars * 16 * 60) / cand.bpm / 4;
        if (end + GAP > now) {
          s = cand;
          break;
        }
        t = end + GAP;
        i++;
      }
      this.songs.set(station, s);
    }
    const end = s.start + (s.bars * 16 * 60) / s.bpm / 4;
    if (now > end + GAP) {
      s = this.makeSong(station, s.index + 1, end + GAP);
      this.songs.set(station, s);
      this.nextStep = -1;
    }
    return s;
  }

  private makeSong(station: number, index: number, start: number): Song {
    const g = STATIONS[station].genre;
    const r = rng(station * 7919 + index * 104729 + 17);
    const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)];
    const minor = g === 'hiphop' || g === 'synth' ? true : g === 'blues' ? false : r() < 0.1;
    const scale = minor ? MINOR : MAJOR;
    const key = { country: pick([55, 57, 52, 50]), hiphop: pick([45, 46, 48, 50]), synth: pick([45, 47, 49, 50]), blues: pick([52, 57, 55]) }[g];
    const bpm = Math.round({ country: 98 + r() * 16, hiphop: 84 + r() * 10, synth: 112 + r() * 12, blues: 74 + r() * 14 }[g]);
    const swing = { country: 0.18, hiphop: 0.22, synth: 0, blues: 0.33 }[g];
    const triad = (deg: number, seventh: boolean) => {
      const out: number[] = [];
      for (const k of seventh ? [0, 2, 4, 6] : [0, 2, 4]) {
        const i = deg + k;
        out.push(scale[i % 7] + 12 * Math.floor(i / 7));
      }
      return out;
    };
    let degs: number[];
    let chords: number[][];
    if (g === 'blues') {
      const twelve = [0, 5, 0, 0, 5, 5, 0, 0, 7, 5, 0, 7];
      degs = twelve;
      chords = twelve.map((s) => [s, s + 4, s + 7, s + 10]);
    } else {
      degs = pick(
        g === 'country'
          ? [[0, 3, 0, 4], [0, 4, 5, 3], [0, 0, 3, 3, 4, 3, 0, 4], [0, 3, 4, 4]]
          : g === 'hiphop'
            ? [[0, 3], [0, 5, 4, 4], [1, 4, 0, 0], [0, 5, 3, 4]]
            : [[0, 5, 2, 6], [0, 3, 5, 4], [5, 3, 0, 4], [0, 6, 5, 6]],
      );
      chords = degs.map((d) => triad(d, g === 'hiphop'));
    }
    const roots = chords.map((c) => c[0]);
    // melody motif: 2 bars, onsets on 8ths with some 16ths, a stepwise random walk in the pentatonic
    const penta = g === 'blues' ? BLUES : minor ? PENTA_MIN : PENTA_MAJ;
    const motif: Song['motif'] = [];
    let deg = 2 + Math.floor(r() * 3);
    let step = 0;
    while (step < 32) {
      if (r() < (g === 'hiphop' ? 0.45 : 0.68)) {
        deg = Math.max(0, Math.min(penta.length * 2 - 1, deg + pick([-2, -1, -1, 1, 1, 2, 0])));
        const len = pick(g === 'synth' ? [2, 2, 4] : [2, 2, 3, 4, 6]);
        motif.push({ step, deg, len });
        step += len;
      } else step += 2;
    }
    const kickPat = g === 'hiphop' ? pick([[0, 7, 10], [0, 3, 10], [0, 6, 9, 11], [0, 10]]) : [0, 8];
    const bars = g === 'blues' ? 36 : SONG_BARS;
    return { start, bpm, swing, key, minor, chords, roots, motif, bars, kickPat, index };
  }

  // ------------------------------------------------------------------ the band
  private playStep(s: Song, step: number, t: number, sd: number) {
    const g = STATIONS[this.station].genre;
    const bar = Math.floor(step / 16), b = step % 16;
    const n = s.chords.length;
    const chord = s.chords[bar % n].map((x) => x + s.key);
    const root = s.roots[bar % n] + s.key;
    const section = bar < 4 ? 'intro' : bar >= s.bars - 4 ? 'outro' : Math.floor((bar - 4) / 8) % 2 === 1 ? 'chorus' : 'verse';
    const fade = section === 'outro' ? 1 - (bar - (s.bars - 4) + b / 16) / 4 : section === 'intro' ? 0.7 + (bar / 4) * 0.3 : 1;
    const chorus = section === 'chorus';
    const melodyOn = chorus || (section === 'verse' && bar % 8 >= 4 && g !== 'synth');
    const penta = g === 'blues' ? BLUES : s.minor ? PENTA_MIN : PENTA_MAJ;
    const v = fade;

    if (g === 'country') {
      if (b === 0 || b === 8) this.kick(t, 0.7 * v);
      if (b === 4 || b === 12) this.brush(t, 0.5 * v);
      if (b % 2 === 0) this.hat(t, 0.08 * v, false);
      // boom-chick: root then fifth, with a walk-up into the next bar
      if (b === 0) this.bass(t, root - 12, sd * 3.5, 0.5 * v, 'round');
      if (b === 8) this.bass(t, root - 5 - 12, sd * 3.5, 0.45 * v, 'round');
      if (b === 12 && bar % 2 === 1) this.bass(t, root - 12 + 2, sd * 1.8, 0.35 * v, 'round');
      if (b === 14 && bar % 2 === 1) this.bass(t, root - 12 + 4, sd * 1.8, 0.35 * v, 'round');
      if (section !== 'intro' && (b === 4 || b === 12)) this.strum(t, chord.map((x) => x + 12), sd * 3, 0.13 * v);
      if (chorus && (b === 6 || b === 14)) this.strum(t, chord.map((x) => x + 12), sd * 1.5, 0.08 * v);
    } else if (g === 'hiphop') {
      if (s.kickPat.includes(b)) this.kick(t, 0.95 * v);
      if (b === 4 || b === 12) this.snare(t, 0.55 * v);
      if (b % 2 === 0 || (b === 15 && bar % 4 === 3)) this.hat(t, (b % 4 === 2 ? 0.1 : 0.06) * v, false);
      if (b === 0 || (b === 8 && s.chords.length > 1)) this.keys(t, chord.map((x) => x + 12), sd * 7.5, 0.09 * v);
      if (s.kickPat.includes(b)) this.bass(t, root - 12, sd * 2.5, 0.6 * v, 'sub');
      if (b === 0) this.crackle(t, sd * 16);
    } else if (g === 'synth') {
      if (b % 4 === 0) this.kick(t, 0.85 * v);
      if (b === 4 || b === 12) this.clap(t, 0.4 * v);
      if (b % 4 === 2) this.hat(t, 0.12 * v, true);
      else if (section !== 'intro') this.hat(t, 0.04 * v, false);
      // octave-bouncing saw bass on 16ths
      this.bass(t, root - 12 + (b % 2 ? 12 : 0), sd * 0.9, 0.22 * v, 'saw');
      if (b === 0 && section !== 'intro') this.pad(t, chord.map((x) => x + 12), sd * 16, 0.06 * v);
    } else {
      // blues shuffle
      if (b === 0 || b === 8) this.kick(t, 0.6 * v);
      if (b === 4 || b === 12) this.snare(t, 0.35 * v);
      if (b % 4 === 0 || b % 4 === 3) this.hat(t, 0.07 * v, b % 4 === 0);
      // boogie walking bass: root, 3, 5, 6, b7, 6, 5, 3 on 8ths
      if (b % 2 === 0) {
        const walk = [0, 4, 7, 9, 10, 9, 7, 4][b / 2];
        this.bass(t, root - 12 + walk, sd * 1.8, 0.4 * v, 'round');
      }
      if (section !== 'intro' && (b === 3 || b === 11)) this.organ(t, chord.map((x) => x + 12), sd * 2, 0.06 * v);
    }

    // melody: the motif, repeated every 2 bars, nudged on the 2nd pass
    if (melodyOn) {
      const pos = step % 32;
      for (const m of s.motif) {
        if (m.step !== pos) continue;
        let d = m.deg + (bar % 4 >= 2 && m.step > 20 ? 1 : 0);
        const oct = Math.floor(d / penta.length);
        d = d % penta.length;
        const note = s.key + 12 + penta[d] + oct * 12;
        const len = m.len * sd * 0.95;
        if (g === 'country') this.lead(t, note, len, 0.1 * v, chorus && bar % 8 >= 4 ? 'fiddle' : 'twang');
        else if (g === 'hiphop') this.lead(t, note + 12, len, 0.06 * v, 'bell');
        else if (g === 'synth') this.lead(t, note + 12, len, 0.06 * v, 'saw');
        else this.lead(t, note, len, 0.09 * v, 'guitar');
      }
    }
  }

  // ------------------------------------------------------------------ instruments
  private env(t: number, peak: number, attack: number, dur: number) {
    const g = this.ctx!.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    g.connect(this.bus);
    return g;
  }

  private osc(t: number, type: OscillatorType, f: number, dur: number, dest: AudioNode, detune = 0) {
    const o = this.ctx!.createOscillator();
    o.type = type;
    o.frequency.value = f;
    o.detune.value = detune;
    o.connect(dest);
    o.start(t);
    o.stop(t + dur + 0.05);
    return o;
  }

  private noiseHit(t: number, dur: number, gain: number, type: BiquadFilterType, f: number, q = 0.7) {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const bq = c.createBiquadFilter();
    bq.type = type;
    bq.frequency.value = f;
    bq.Q.value = q;
    src.connect(bq).connect(this.env(t, gain, 0.001, dur));
    src.start(t, Math.random() * 0.5, dur + 0.05);
  }

  private kick(t: number, g: number) {
    const o = this.osc(t, 'sine', 150, 0.4, this.env(t, g, 0.002, 0.35));
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
  }
  private snare(t: number, g: number) {
    this.noiseHit(t, 0.18, g, 'highpass', 1400);
    this.osc(t, 'triangle', 190, 0.1, this.env(t, g * 0.5, 0.001, 0.09));
  }
  private clap(t: number, g: number) {
    for (let i = 0; i < 3; i++) this.noiseHit(t + i * 0.011, 0.14, g * (i === 2 ? 1 : 0.5), 'bandpass', 1300, 1.5);
  }
  private brush(t: number, g: number) {
    this.noiseHit(t, 0.16, g * 0.5, 'bandpass', 3200, 0.8);
  }
  private hat(t: number, g: number, open: boolean) {
    this.noiseHit(t, open ? 0.22 : 0.045, g, 'highpass', 7500);
  }
  private crackle(t: number, dur: number) {
    for (let i = 0; i < 6; i++) this.noiseHit(t + Math.random() * dur, 0.004, 0.05, 'highpass', 3000);
  }
  private bass(t: number, note: number, dur: number, g: number, timbre: 'round' | 'sub' | 'saw') {
    const c = this.ctx!;
    const e = this.env(t, g, 0.008, dur);
    if (timbre === 'saw') {
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.value = 6;
      lp.frequency.setValueAtTime(1600, t);
      lp.frequency.exponentialRampToValueAtTime(220, t + dur);
      lp.connect(e);
      this.osc(t, 'sawtooth', hz(note), dur, lp);
    } else {
      this.osc(t, 'sine', hz(note), dur, e);
      if (timbre === 'round') this.osc(t, 'triangle', hz(note) * 2, dur, this.env(t, g * 0.25, 0.008, dur * 0.6));
    }
  }
  private strum(t: number, notes: number[], dur: number, g: number) {
    notes.forEach((n, i) => this.pluck(t + i * 0.012, n, dur, g));
  }
  private pluck(t: number, note: number, dur: number, g: number) {
    const c = this.ctx!;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(4500, t);
    lp.frequency.exponentialRampToValueAtTime(600, t + dur);
    lp.connect(this.env(t, g, 0.003, dur));
    this.osc(t, 'sawtooth', hz(note), dur, lp, -4);
    this.osc(t, 'triangle', hz(note), dur, lp, 5);
  }
  private keys(t: number, notes: number[], dur: number, g: number) {
    // electric-piano-ish: sine with a soft bell partial
    for (const n of notes) {
      this.osc(t, 'sine', hz(n), dur, this.env(t, g, 0.01, dur));
      this.osc(t, 'sine', hz(n) * 3.01, dur * 0.3, this.env(t, g * 0.15, 0.005, dur * 0.3));
    }
  }
  private organ(t: number, notes: number[], dur: number, g: number) {
    for (const n of notes) for (const [m, a] of [[1, 1], [2, 0.5], [3, 0.3]]) this.osc(t, 'sine', hz(n) * m, dur, this.env(t, g * a, 0.01, dur));
  }
  private pad(t: number, notes: number[], dur: number, g: number) {
    const c = this.ctx!;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1400;
    lp.connect(this.env(t, g, dur * 0.3, dur));
    for (const n of notes) {
      this.osc(t, 'sawtooth', hz(n), dur, lp, -9);
      this.osc(t, 'sawtooth', hz(n), dur, lp, 9);
    }
  }
  private lead(t: number, note: number, dur: number, g: number, timbre: 'twang' | 'fiddle' | 'bell' | 'saw' | 'guitar') {
    const c = this.ctx!;
    const f = hz(note);
    if (timbre === 'bell') {
      this.osc(t, 'sine', f, dur * 1.5, this.env(t, g, 0.003, dur * 1.5));
      this.osc(t, 'sine', f * 2.76, dur * 0.4, this.env(t, g * 0.3, 0.002, dur * 0.4));
      return;
    }
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = timbre === 'fiddle' ? 2600 : timbre === 'saw' ? 3200 : 2200;
    lp.Q.value = timbre === 'guitar' ? 4 : 1;
    const e = this.env(t, g, timbre === 'fiddle' ? 0.06 : 0.005, dur);
    let node: AudioNode = lp;
    if (timbre === 'guitar') {
      // a touch of overdrive
      const ws = c.createWaveShaper();
      const curve = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        const x = i / 128 - 1;
        curve[i] = Math.tanh(x * 3);
      }
      ws.curve = curve;
      lp.connect(ws);
      node = ws;
    }
    node.connect(e);
    const o = this.osc(t, 'sawtooth', f, dur, lp);
    if (timbre === 'twang' || timbre === 'guitar') {
      // slide / bend up into the note
      o.frequency.setValueAtTime(f * Math.pow(2, -(timbre === 'guitar' ? 2 : 1) / 12), t);
      o.frequency.exponentialRampToValueAtTime(f, t + 0.06);
    }
    if (timbre === 'fiddle' || timbre === 'saw') {
      const vib = c.createOscillator();
      vib.frequency.value = 5.5;
      const amt = c.createGain();
      amt.gain.value = f * 0.008;
      vib.connect(amt).connect(o.frequency);
      vib.start(t + 0.1);
      vib.stop(t + dur + 0.05);
    }
  }
}
