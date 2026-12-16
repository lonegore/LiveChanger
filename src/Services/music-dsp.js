// Runs on the browser's audio rendering thread. Mirror StereoReverb, StereoTone
// and StereoAtmosphere at the device rate. Never send PCM to the UI thread.
const scale = sampleRate / 48000;
const frames = n => Math.round(n * scale);
const ramp = frames(1680);
const release = .99987 ** (1 / scale);
const mix = (a, b, t) => a + (b - a) * t;
const approach = (a, b, step) => a + Math.max(-step, Math.min(step, b - a));
const smooth = (a, b) => Math.abs(a - b) < 1e-6 ? b : mix(a, b, .0007 / scale);

class Delay {
  constructor(length) {
    this.data = new Float32Array(frames(length));
    this.index = this.filtered = this.feedback = this.target = 0;
  }
  write(x) {
    this.data[this.index] = x;
    if (++this.index === this.data.length) this.index = 0;
  }
  tap(samples) {
    const delay = samples * scale;
    let i = this.index - Math.floor(delay);
    if (i < 0) i += this.data.length;
    return mix(this.data[i], this.data[i ? i - 1 : this.data.length - 1], delay % 1);
  }
  clear() {
    this.data.fill(0);
    this.filtered = 0;
  }
}

class Diffuser {
  constructor(a, b, c) {
    this.lines = [new Delay(a), new Delay(b), new Delay(c)];
    this.bass = 0;
  }
  process(x) {
    this.bass = mix(this.bass, x, .018 / scale);
    x -= this.bass;
    for (let i = 0; i < 3; i++) {
      const line = this.lines[i];
      const out = line.data[line.index] - .6 * x;
      line.write(x + .6 * out);
      x = out;
    }
    return x;
  }
}

class Room {
  constructor() {
    this.lines = [863, 1031, 1217, 1429, 1601, 1871, 2081, 2333].map(n => new Delay(n));
    this.a = new Diffuser(149, 367, 613);
    this.b = new Diffuser(181, 337, 659);
    this.taps = new Float64Array(8);
    this.amount = this.target = this.level = this.bright = this.peak = 0;
    this.wetL = this.wetR = 0;
  }
  configure(amount, decay, brightness) {
    this.target = amount / 100;
    if (!amount) return;
    let loss = 0;
    for (const line of this.lines) {
      line.target = .001 ** (line.data.length / (sampleRate * decay * .1));
      loss += 1 - line.target ** 2;
      if (!this.amount) line.feedback = line.target;
    }
    this.energy = Math.sqrt(loss / 8);
    this.damping = 1 - (.8 - brightness * .0065) ** (1 / scale);
    if (!this.amount) {
      this.level = this.energy;
      this.bright = this.damping;
    }
  }
  blend(x, wet) {
    const y = x + wet - this.amount * .45 * x;
    const head = .15 * this.amount, over = Math.abs(y) - 1 + head;
    return over <= 0 ? y : Math.sign(y) * (1 - head * head / (head + over));
  }
  process(pair) {
    if (!this.target && !this.amount) return;
    this.amount = approach(this.amount, this.target, 1 / ramp);
    if (!this.amount) {
      this.wetL = this.wetR = this.peak = this.a.bass = this.b.bass = 0;
      for (const line of this.lines) line.clear();
      for (const line of this.a.lines) line.clear();
      for (const line of this.b.lines) line.clear();
      return;
    }
    this.level = smooth(this.level, this.energy);
    this.bright = smooth(this.bright, this.damping);
    const a = this.a.process(pair.l) * this.level, b = this.b.process(pair.r) * this.level;
    const t = this.taps;
    for (let i = 0; i < 8; i++) {
      const s = this.lines[i];
      t[i] = s.filtered = mix(s.filtered, s.data[s.index], this.bright);
    }
    this.wetL = this.amount * .5 * (t[0] - t[2] + t[5] - t[7]);
    this.wetR = this.amount * .5 * (t[1] + t[3] - t[4] - t[6]);
    this.peak = Math.max(Math.abs(this.wetL), Math.abs(this.wetR), this.peak * release);
    for (let step = 1; step < 8; step *= 2) {
      for (let i = 0; i < 8; i++) {
        if (i & step) continue;
        const x = t[i], y = t[i + step];
        t[i] = x + y;
        t[i + step] = x - y;
      }
    }
    for (let i = 0; i < 8; i++) {
      const s = this.lines[i];
      s.feedback = smooth(s.feedback, s.target);
      s.write((i & 1 ? b : a) + t[i] * .35355339 * s.feedback);
    }
    pair.l = this.blend(pair.l, this.wetL);
    pair.r = this.blend(pair.r, this.wetR);
  }
}

// Match StereoTone: saturate only the added bass, never the dry signal.
const soften = (x, amount) => x + amount * .65 * (x / Math.sqrt(1 + 16 * x * x) - x);
class Bell {
  constructor() {
    this.g = this.k = this.boost = this.remaining = this.target = this.peak = 0;
    this.a = this.b = this.lowA = this.lowB = 0;
  }
  configure(hz, width, db) {
    if (!db && !this.target) return;
    const a = 10 ** (db / 40);
    const w = Math.PI * 2 * Math.min(sampleRate * .45, hz) / sampleRate;
    const g = Math.tan(w / 2), k = 2 * Math.sinh(Math.LN2 * .5 * width * w / Math.sin(w)) / a;
    if (this.toG === g && this.toK === k && this.target === a * a - 1) return;
    if (!this.boost) { this.g = g; this.k = k; }
    this.toG = g;
    this.toK = k;
    this.target = a * a - 1;
    this.remaining = ramp;
  }
  process(pair, saturation = 0) {
    if (this.remaining) {
      const step = 1 / this.remaining--;
      this.g = mix(this.g, this.toG, step);
      this.k = mix(this.k, this.toK, step);
      this.boost = mix(this.boost, this.target, step);
      this.norm = 1 / (1 + this.g * (this.g + this.k));
      if (!this.remaining && !this.target)
        this.boost = this.peak = this.a = this.b = this.lowA = this.lowB = 0;
    }
    if (!this.boost) return;
    const a = (this.a + this.g * (pair.l - this.lowA)) * this.norm;
    const b = (this.b + this.g * (pair.r - this.lowB)) * this.norm;
    this.a = 2 * a - this.a;
    this.b = 2 * b - this.b;
    this.lowA += 2 * this.g * a;
    this.lowB += 2 * this.g * b;
    const l = this.boost * this.k * a, r = this.boost * this.k * b;
    pair.l += saturation ? soften(l, saturation) : l;
    pair.r += saturation ? soften(r, saturation) : r;
    this.peak = Math.max(Math.abs(a), Math.abs(b)) * this.k;
  }
}

class SceneChannel {
  constructor(hop) {
    this.history = new Delay(1024);
    this.octave = new Delay(8192);
    this.hop = hop;
    this.reset();
  }
  reset() {
    this.history.clear();
    this.octave.clear();
    this.wall = this.body = this.treble = this.pass = this.phase = this.soft = this.tape = 0;
  }
  color(x, params) {
    this.wall = mix(this.wall, x, params[0]);
    this.body = mix(this.body, this.wall, .018 / scale);
    this.treble = mix(this.treble, this.wall, .32 / scale);
    const y = this.wall + params[1] * this.body + params[2] * (this.wall - this.treble);
    return y * (1 + params[4] * .42) / (1 + params[4] * Math.abs(y));
  }
  passing(delay) {
    const x = this.history.tap(delay);
    this.pass = mix(this.pass, x, .04 / scale);
    return x - this.pass;
  }
  glow(x) {
    this.octave.write(this.soft = mix(this.soft, x, .22 / scale));
    const t = this.phase / this.hop, delay = 1920 + this.hop - this.phase;
    this.phase = (this.phase + 1 / scale) % this.hop;
    return mix(this.octave.tap(delay), this.octave.tap(delay + this.hop), t * t * (3 - 2 * t));
  }
}

class Scene {
  constructor(presets) {
    this.presets = presets;
    this.room = new Room();
    this.left = new SceneChannel(2400);
    this.right = new SceneChannel(3000);
    this.delay = new Delay(32768);
    this.amount = this.depth = this.time = this.envelope = this.low = this.mid = 0;
    this.param = new Float64Array(10);
    this.dust = this.crackle = 0;
    this.dustDecay = .979 ** (1 / scale);
    this.envelopeDecay = .9997 ** (1 / scale);
  }
  configure(s) {
    this.depth = s?.enabled ? s.depth / 100 : 0;
    if (!this.depth) { this.room.configure(0); return; }
    const a = this.presets[s.first], b = this.presets[s.second];
    const value = k => mix(a[k], b[k], s.blend / 100);
    const color = s.color / 100, space = s.space / 100;
    const hz = a.cutoff * (b.cutoff / a.cutoff) ** (s.blend / 100) * 2 ** (color * 1.6);
    this.target = [1 - Math.exp(-2 * Math.PI * Math.min(hz, 22000) / sampleRate),
      value('low') - color * .38, value('air') + color * .52,
      Math.max(0, Math.min(1.65, value('width') + space * .44)), value('drive'), value('tape'),
      value('water'), value('road'), value('echo') * Math.min(1, 1 + space),
      value('shimmer') * Math.min(1, 1 + space)];
    if (!this.amount) this.param.set(this.target);
    this.room.configure(value('room') * (1 - Math.abs(space)) + Math.max(0, space) * 100,
      mix(value('decay'), space > 0 ? 60 : 4, Math.abs(space)),
      Math.min(100, Math.max(0, value('brightness') + color * 22)));
  }
  process(pair) {
    if (!this.depth && !this.amount) return;
    this.amount = approach(this.amount, this.depth, 1 / frames(2880));
    const a = this.left, b = this.right, p = this.param;
    if (!this.amount) {
      a.reset(); b.reset(); this.delay.clear();
      this.time = this.envelope = this.low = this.mid = 0;
      this.dust = this.crackle = 0;
      return;
    }
    for (let i = 0; i < p.length; i++) p[i] = smooth(p[i], this.target[i]);
    const t = this.time += 2 * Math.PI / sampleRate;
    const l = pair.l, r = pair.r;
    a.history.write(l); b.history.write(r);
    if (p[5]) {
      const d = 125 + 78 * Math.sin(t * .8) + 16 * Math.sin(t * 1.7) + 6 * Math.sin(t * 6.3) + 1.6 * Math.sin(t * 12.7);
      const wear = Math.max(0, Math.sin(t * .29) * .5 + Math.sin(t * .47) * .5 - .96) * 12 * p[5];
      this.envelope = Math.max(Math.abs(l), Math.abs(r), this.envelope * this.envelopeDecay);
      if (this.envelope < 1e-6) this.envelope = 0;
      const grain = Math.random() * 2 - 1;
      this.dust = grain > 1 - 24 / sampleRate ? .013 + .044 * Math.random() : this.dust * this.dustDecay;
      this.crackle = mix(this.crackle, this.dust, .17 / scale);
      const floor = Math.min(this.envelope, .3) * p[5] * p[5];
      const tick = floor * this.crackle * grain;
      const hiss = floor * (.026 + .058 * wear);
      a.tape = mix(a.tape, a.history.tap(d), .13);
      b.tape = mix(b.tape, b.history.tap(d), .13);
      pair.l = mix(l, mix(a.history.tap(d), a.tape, wear), p[5]) + (Math.random() - .5) * hiss + tick;
      pair.r = mix(r, mix(b.history.tap(d), b.tape, wear), p[5]) + (Math.random() - .5) * hiss + tick;
    }
    if (p[6]) {
      const drift = 90 * Math.sin(t * .4) + 24 * Math.sin(t * 1.1);
      pair.l += .38 * p[6] * (a.history.tap(560 + drift) - l);
      pair.r += .38 * p[6] * (b.history.tap(700 - drift) - r);
    }
    pair.l = a.color(pair.l, p);
    pair.r = b.color(pair.r, p);
    if (p[7]) {
      const pan = Math.sin(t * .3), sweep = 105 * Math.sin(t * .6);
      pair.l += p[7] * (.23 + .16 * pan) * a.passing(410 + sweep);
      pair.r += p[7] * (.23 - .16 * pan) * b.passing(660 - sweep);
    }
    const side = (pair.l - pair.r) * (p[3] - 1) * .5;
    const x = pair.l += side, y = pair.r -= side;
    this.room.process(pair);
    if (p[9]) {
      const sway = .24 * Math.sin(t * .2);
      pair.l += p[9] * ((1.12 + sway) * a.glow(.21 * x + this.room.wetL) - .32 * this.room.wetL);
      pair.r += p[9] * ((1.12 - sway) * b.glow(.21 * y + this.room.wetR) - .32 * this.room.wetR);
    }
    if (p[8]) {
      const m = (pair.l + pair.r) * .5;
      this.low = mix(this.low, m, .029);
      this.delay.write(this.mid = mix(this.mid, m - this.low, .37));
      const drift = 32 * Math.sin(t * .7) + 10 * Math.sin(t * 1.1);
      const u = this.delay.tap(11040 + drift), v = this.delay.tap(21504 - drift), w = this.delay.tap(31488 + drift);
      pair.l += p[8] * (.45 * u + .09 * v + .17 * w);
      pair.r += p[8] * (.14 * u + .29 * v + .10 * w);
    }
    pair.l = mix(l, pair.l, this.amount);
    pair.r = mix(r, pair.r, this.amount);
  }
}

class LiveEffects extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.room = new Room();
    this.scene = new Scene(options.processorOptions.scenes);
    this.hz = options.processorOptions.hz;
    this.bands = Array.from({length: 11}, () => new Bell());
    this.pair = { l: 0, r: 0 };
    this.count = this.loss = this.bass = this.tail = 0;
    this.level = 1;
    this.saturation = 0;
    this.port.onmessage = ({ data }) => this.configure(data);
    this.configure(options.processorOptions.settings);
  }
  configure(settings) {
    const s = settings?.bypassed ? null : settings;
    const r = s?.reverb, b = s?.bass, e = s?.equalizer;
    this.room.configure(r?.enabled ? r.amount : 0, r?.decayTenths, r?.brightness);
    this.bands[0].configure(b?.frequency ?? 60, (b?.widthTenths ?? 24) / 10, b?.enabled ? b.gainTenths / 10 : 0);
    this.targetSaturation = (b?.saturation ?? 0) / 100;
    for (let i = 0; i < 10; i++) this.bands[i + 1].configure(this.hz[i], 1, e?.enabled ? e.halfDb[i] / 2 : 0);
    this.scene.configure(s?.atmosphere);
    this.targetLevel = e?.enabled ? 10 ** ((e.levelHalfDb ?? 0) / 40) : 1;
    this.levelStep = Math.abs(this.targetLevel - this.level) / ramp;
    this.enabled = !!(this.targetLevel !== 1 || this.room.target || this.scene.depth || this.bands.some(band => band.target));
    this.tail = this.enabled || this.tail > 0 ? frames(3000) : 0;
  }
  process(inputs, outputs) {
    const [l, r = l] = inputs[0], [a, b] = outputs[0];
    if (!this.enabled && this.tail <= 0) {
      if (l) { a.set(l); b.set(r); }
      return true;
    }
    const p = this.pair;
    for (let i = 0; i < a.length; i++) {
      p.l = l ? l[i] : 0;
      p.r = r ? r[i] : 0;
      this.room.process(p);
      this.saturation = approach(this.saturation, this.targetSaturation, 1 / ramp);
      this.bands[0].process(p, this.saturation);
      for (let j = 1; j < 11; j++) this.bands[j].process(p);
      this.level = approach(this.level, this.targetLevel, this.levelStep);
      p.l *= this.level;
      p.r *= this.level;
      this.scene.process(p);
      const peak = Math.max(Math.abs(p.l), Math.abs(p.r));
      const ceiling = peak > .9 ? (1 - .01 / (peak - .8)) / peak : 1;
      this.loss = Math.max(1 - ceiling, this.loss * release);
      const gain = 1 - this.loss * (this.enabled ? 1 : Math.max(0, this.tail - i) / frames(3000));
      a[i] = p.l * gain;
      b[i] = p.r * gain;
      this.bass = Math.max(this.bands[0].peak * gain * this.level, this.bass * release);
    }
    this.count += a.length;
    // Keep a full fade-out available even after a long uninterrupted track.
    if (!this.enabled) this.tail -= a.length;
    if (this.count >= sampleRate / 10 || (!this.enabled && this.tail <= 0)) {
      this.count = 0;
      if (!this.enabled && this.tail <= 0) this.bass = this.loss = 0;
      this.port.postMessage([this.room.peak, this.bass]);
    }
    return true;
  }
}
registerProcessor('live-effects', LiveEffects);

// WebAudioInput reads this ring from the WASAPI render callback. Transfer the
// mapping once, not 375 audio packets per second through the browser UI.
class LiveOutput extends AudioWorkletProcessor {
  constructor() {
    super();
    this.written = 0;
    this.port.onmessage = ({ data }) => {
      if (!data) { this.closed = true; return; }
      this.cursor = new Uint32Array(data, 0, 1);
      this.pcm = new Float32Array(data, 4);
      this.port.postMessage('ready');
    };
  }
  process(inputs, outputs) {
    if (this.closed) return false;
    if (!this.pcm) return true;
    const left = inputs[0][0], right = inputs[0][1] || left;
    const frames = outputs[0][0].length;
    const pcm = this.pcm;
    let offset = (this.written * 2) % pcm.length;
    for (let i = 0; i < frames; i++) {
      pcm[offset++] = left ? left[i] : 0;
      pcm[offset++] = right ? right[i] : 0;
      if (offset === pcm.length) offset = 0;
    }
    this.written = (this.written + frames) >>> 0;
    Atomics.store(this.cursor, 0, this.written);
    // The Web Audio output is deliberately silent.
    return true;
  }
}
registerProcessor('live-output', LiveOutput);

// Compare the two recordings before effects at the listener's actual volume.
// The site track remains audible during measurement. Never boost a quieter
// master, and use one gain for both channels to preserve the stereo image.
class RecordingLevel extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.reset(options?.processorOptions?.atStart);
    this.port.onmessage = () => this.reset(true);
  }
  reset(atStart) {
    this.reference = this.recording = this.gain = this.observed = this.recent = 0;
    this.atStart = atStart;
    this.ready = false;
  }
  process(inputs, outputs) {
    const [l, r = l] = inputs[0], [x, y = x] = inputs[1], [a, b] = outputs[0];
    if (!l && !x) return false;
    if (!l || !x) return true;
    let ref = 0, alt = 0;
    for (let i = 0; i < a.length; i++) {
      ref += x[i] * x[i] + y[i] * y[i];
      alt += l[i] * l[i] + r[i] * r[i];
    }
    // Measure paired blocks only. Silence in one version (including edits
    // and decoder preroll) must not teach the matcher to raise the gain.
    const dt = a.length / sampleRate;
    // A site fade-in is not a mastering difference. Let the first paired
    // blocks expire quickly, then settle into slow matching to avoid pumping.
    const startup = this.atStart ? Math.max(0, Math.min(1, (1.5 - this.observed) * 2)) : 0;
    if (ref > 1e-12 && alt > 1e-12) {
      const decay = Math.exp(-dt / mix(.4, .045, startup));
      this.reference = this.reference * decay + ref;
      this.recording = this.recording * decay + alt;
      if (startup) this.recent = Math.max(ref, this.recent * Math.exp(-dt / .15));
      this.observed += dt;
    }
    if (this.observed < (this.atStart ? .02 : .18)) return true;
    // A few blocks of decoder noise can look like a quiet master. Bound the
    // first transient against recent site energy before applying the ramp.
    const ceiling = startup && alt > this.recent ? Math.sqrt(this.recent / alt) : 1;
    const target = Math.min(ceiling, Math.sqrt(this.reference / this.recording));
    this.gain = Math.min(this.gain, ceiling);
    if (!this.ready) {
      this.ready = true;
      this.gain = target;
      this.port.postMessage(true);
    }
    const time = target < this.gain ? .025 : mix(2, .04, startup);
    const end = mix(this.gain, target, 1 - Math.exp(-dt / time));
    const step = (end - this.gain) / a.length;
    for (let i = 0; i < a.length; i++) {
      this.gain += step;
      a[i] = l[i] * this.gain;
      b[i] = r[i] * this.gain;
    }
    return true;
  }
}
registerProcessor('recording-level', RecordingLevel);
