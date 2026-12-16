import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Feed the production worklet stereo PCM in memory, without a browser,
// network, audio device or per-machine volume settings.
const script = readFileSync(new URL('../src/Services/music-dsp.js', import.meta.url), 'utf8');
for (const sampleRate of [44100, 48000, 96000]) {
  let Guard, Effects, Output, switches = 0;
  runInNewContext(script, {
    sampleRate,
    AudioWorkletProcessor: class { port = { postMessage() { switches++; } }; },
    registerProcessor(name, ctor) {
      if (name === 'recording-level') Guard = ctor;
      if (name === 'live-effects') Effects = ctor;
      if (name === 'live-output') Output = ctor;
    },
  });
  let guard = new Guard();
  const block = value => new Float32Array(128).fill(value);
  if (sampleRate === 48000) {
    const output = new Output(), silent = block(0);
    const mapping = new ArrayBuffer(4 + 320 * 8);
    const frames = new Uint32Array(mapping, 0, 1), ring = new Float32Array(mapping, 4);
    output.port.postMessage = message => assert.equal(message, 'ready');
    output.port.onmessage({ data: mapping });
    for (const channels of [[block(.25)], [], [block(.5), block(-.25)], []]) {
      const start = frames[0];
      assert.equal(output.process([channels], [[silent]]), true);
      assert.equal(frames[0], start + 128);
      assert.ok(silent.every(x => x === 0), 'no parallel browser playback');
      for (let i = 0; i < 128; i++) {
        const index = (start + i) % 320 * 2;
        assert.equal(ring[index], channels[0]?.[i] ?? 0);
        assert.equal(ring[index + 1], (channels[1] ?? channels[0])?.[i] ?? 0);
      }
    }
    output.port.onmessage({ data: null });
    assert.equal(output.process([[block(1)]], [[silent]]), false);
    assert.equal(frames[0], 512);
  }
  const fx = new Effects({ processorOptions: { hz: [32, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] } });
  fx.port.postMessage = () => {};
  const pcm = [block(.1), block(-.05)], result = [block(0), block(0)];
  let previous = .1;
  for (const levelHalfDb of [-24, 13, 24, null]) {
    fx.configure({ equalizer: { enabled: true, halfDb: Array(10).fill(0), levelHalfDb: levelHalfDb ?? 24 },
      bypassed: levelHalfDb === null });
    for (let frame = 0; frame < sampleRate * .1; frame += 128) {
      fx.process([pcm], [result]);
      for (let i = 0; i < 128; i++) {
        assert.ok(Math.abs(result[0][i] - previous) < .001, 'ramp the EQ level');
        assert.equal(result[1][i], -result[0][i] / 2);
        previous = result[0][i];
      }
    }
    assert.ok(Math.abs(20 * Math.log10(previous / .1) - (levelHalfDb ?? 0) / 2) < .01, 'EQ gain and bypass');
  }
  for (const saturation of [0, 100, 0]) {
    fx.configure({ bass: { enabled: true, gainTenths: 180, frequency: 60, widthTenths: 20, saturation } });
    const signal = block(0), silence = block(0);
    let harmonic = 0;
    for (let frame = 0; frame < sampleRate; frame += 128) {
      for (let i = 0; i < 128; i++) signal[i] = .1 * Math.sin(2 * Math.PI * 60 * (frame + i) / sampleRate);
      fx.process([[signal, silence]], [result]);
      for (let i = 0; i < 128 && frame + i < sampleRate; i++) {
        if (frame + i < sampleRate / 2) continue;
        assert.ok(result[1][i] === 0 && Math.abs(result[0][i]) <= 1, 'saturation channel isolation and headroom');
        harmonic += result[0][i] * Math.sin(2 * Math.PI * 180 * (frame + i) / sampleRate);
      }
    }
    const amplitude = Math.abs(4 * harmonic / sampleRate);
    assert.ok(saturation ? amplitude > .01 : amplitude < 1e-5, 'bass harmonics follow saturation');
  }
  function render(seconds, main, alt) {
    const inputs = [[block(alt), block(-alt / 2)], [block(main), block(-main / 2)]];
    const output = [block(0), block(0)];
    let peak = 0;
    for (let n = 0; n < seconds * sampleRate; n += 128) {
      output[0].fill(0);
      output[1].fill(0);
      guard.process(inputs, [output]);
      for (let i = 0; i < 128; i++) {
        assert.ok(output[1][i] === -output[0][i] / 2, 'preserve stereo balance and polarity');
        peak = Math.max(peak, Math.abs(output[0][i]));
      }
    }
    return peak;
  }
  assert.equal(render(.5, 0, 1), 0, 'no reference: keep the site track');
  assert.equal(render(.1, .002, .02), 0, 'measure before switching');
  assert.equal(switches, 0);
  const peak = render(.4, .002, .02);
  assert.equal(peak, Math.fround(.002), 'match a much louder master to the float32 reference from the first audible block');
  assert.equal(render(.4, 0, 0), 0);
  assert.equal(render(.4, .002, .02), Math.fround(.002), 'no surge on resume');
  assert.ok(render(1, .02, .0001) <= .0001, 'never amplify a quieter recording');
  assert.equal(switches, 1);
  guard = new Guard();
  assert.equal(render(.5, .125, .125), .125, 'identical masters must switch at unity gain');
  guard = new Guard();
  assert.equal(render(.5, .125, .0625), .0625, 'keep the quieter master at its own level');

  const start = () => new Guard({ processorOptions: { atStart: true } });
  guard = start();
  assert.equal(render(.25, 0, .02), 0, 'a pending intro must respect mute');
  assert.equal(render(.04, .002, .02), Math.fround(.002), 'first syllable uses measured attenuation');
  assert.equal(render(.25, .002, .02), Math.fround(.002), 'do not lift a genuinely quiet reference');
  guard = start();
  assert.equal(render(.25, .0002, .02), Math.fround(.0002), 'quiet opening stays quiet');
  render(.15, .02, .02);
  const voice = render(.01, .02, .02);
  assert.ok(voice > .018 && voice <= .02, 'an early fade must not duck the following words for seconds');
  assert.equal(render(.2, 0, 0), 0, 'mute during the opening');
  assert.ok(render(.4, .02, .001) <= Math.fround(.001), 'no startup boost');
  guard = start();
  render(.08, .0002, .00001);
  assert.ok(render(.05, .0002, .1) <= Math.fround(.0002), 'decoder noise must not let a loud attack through');
}
console.log('Recording level: intro, quiet reference, stereo gain, mute and resume passed.');
