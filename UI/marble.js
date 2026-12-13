// Prefer a populated hue band over the mean RGB of a multicoloured cover.
// This also keeps neutral highlights, black margins and tiny bright flecks from dominating.
function artworkTone(image) {
  const sample = document.createElement('canvas');
  sample.width = sample.height = 36;
  const ctx = sample.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, 36, 36);
  const { data } = ctx.getImageData(0, 0, 36, 36);
  const bands = Array.from({ length: 12 }, () => ({ weight: 0, rgb: [0, 0, 0] }));
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    const high = Math.max(r, g, b),
      low = Math.min(r, g, b),
      chroma = high - low;
    if (high < 38 || chroma < 18) continue;
    const hue = high === r ? (g - b) / chroma : high === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma;
    const band = bands[(Math.round(hue * 2) + 12) % 12];
    const weight = (chroma * Math.sqrt(high / 255) * data[i + 3]) / 255;
    band.weight += weight;
    band.rgb[0] += r * weight;
    band.rgb[1] += g * weight;
    band.rgb[2] += b * weight;
  }
  const best = bands.reduce((a, b) => (a.weight > b.weight ? a : b));
  if (best.weight < 800) return [146, 146, 152];
  const rgb = best.rgb.map((value) => value / best.weight);
  const low = Math.min(...rgb),
    high = Math.max(...rgb);
  const span = Math.min(163, 1.28 * (high - low));
  return rgb.map((value) => Math.round(147 + span * ((value - low) / (high - low) - 0.5)));
}

function startMarble(nav) {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false });
  if (!gl) return null;
  const vertexSource = `
    attribute vec2 point;
    uniform vec2 crop;
    uniform vec2 orbit;
    varying vec2 front, back;
    varying float across;
    void main() {
      gl_Position = vec4(point, 0.0, 1.0);
      vec2 local = vec2(point.x, -point.y) * crop;
      front = 0.5 + local * (0.445 + orbit.y * 0.012) + orbit * 0.038;
      back = 0.5 - local * 0.37 + vec2(orbit.y, -orbit.x) * 0.11;
      across = 0.56 + 0.5 * point.x - 0.06 * point.y;
    }`;
  const fragmentSource = `
    precision mediump float;
    varying vec2 front, back;
    varying float across;
    uniform sampler2D pattern;
    uniform vec3 tint;
    uniform vec2 sweep;

    void main() {
      float top = texture2D(pattern, front).g;
      float under = texture2D(pattern, back).g;
      float veins = mix(top, max(top, under), 0.32);
      vec3 ink = tint * 0.15 + 0.024;
      vec3 pearl = mix(tint, vec3(1.0), 0.44);
      float reflection = 1.0 - smoothstep(0.0, 0.24, abs(across - sweep.x));
      vec3 color = mix(ink, pearl, clamp(veins - 0.07, 0.0, 1.0));
      gl_FragColor = vec4(color + pearl * reflection * sweep.y * 0.16, 1.0);
    }`;

  function compile(kind, source) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('LiveChanger marble:', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  const vertex = compile(gl.VERTEX_SHADER, vertexSource);
  const fragment = compile(gl.FRAGMENT_SHADER, fragmentSource);
  if (!vertex || !fragment) return null;
  const program = gl.createProgram();
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const point = gl.getAttribLocation(program, 'point');
  gl.enableVertexAttribArray(point);
  gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0);

  const u = Object.fromEntries(
    ['crop', 'tint', 'orbit', 'sweep'].map((name) => [name, gl.getUniformLocation(program, name)]),
  );
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const grainWidth = 640,
    grainHeight = 137;
  const grain = new Image();
  grain.src = 'marble.svg';

  canvas.className = 'nav-marble';
  canvas.setAttribute('aria-hidden', 'true');
  const tone = [0.57, 0.57, 0.59];
  let from = [...tone],
    target = [...tone],
    tintStart = 0,
    last = 0,
    tick = 0;
  let ready = false,
    dirty = true;
  const resize = new ResizeObserver(() => {
    dirty = true;
    wakeFrame();
  });
  let sweepStart = -1000,
    towardSettings = false;
  nav.addEventListener('click', (event) => {
    const tab = event.target.closest('[role=tab]');
    if (!tab || reduceMotion.matches) return;
    sweepStart = performance.now();
    towardSettings = tab.dataset.view === 'config';
  });
  function paint(time) {
    if (!ready || (reduceMotion.matches && !dirty)) return;
    dirty = false;
    const delta = Math.min(100, time - (last || time));
    last = time;
    if (!reduceMotion.matches) tick += delta;
    // Keep the backing store stable while CSS scales the pill during a window drag.
    const width = Math.round(370 * devicePixelRatio),
      height = Math.round(56 * devicePixelRatio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    const ratio = nav.clientWidth / nav.clientHeight / (grainWidth / grainHeight);
    gl.uniform2f(u.crop, Math.min(1, ratio), Math.min(1, 1 / ratio));
    const blend = reduceMotion.matches ? 1 : Math.max(0, Math.min(1, (time - tintStart) / 1250));
    const weight = blend * blend * (3 - 2 * blend);
    for (let i = 0; i < tone.length; i++) tone[i] = from[i] + (target[i] - from[i]) * weight;
    gl.uniform3fv(u.tint, tone);
    const angle = (tick * 2 * Math.PI) / 9600;
    gl.uniform2f(u.orbit, Math.cos(angle), Math.sin(angle));
    const progress = Math.max(0, Math.min(1, (time - sweepStart) / 570));
    gl.uniform2f(
      u.sweep,
      -0.08 + 1.28 * (towardSettings ? progress : 1 - progress),
      Math.sin(Math.PI * progress),
    );
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  grain.onload = () => {
    const surface = document.createElement('canvas');
    surface.width = grainWidth;
    surface.height = grainHeight;
    surface.getContext('2d').drawImage(grain, 0, 0, grainWidth, grainHeight);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, surface);
    nav.prepend(canvas);
    nav.dataset.marble = '';
    ready = true;
    resize.observe(nav);
    wakeFrame();
  };
  canvas.addEventListener('webglcontextlost', () => {
    ready = false;
    resize.disconnect();
    delete nav.dataset.marble;
    canvas.remove();
  });

  return {
    paint,
    get ready() {
      return ready;
    },
    tint(rgb) {
      from = [...tone];
      target = rgb.map((channel) => channel / 255);
      tintStart = performance.now();
      dirty = true;
      wakeFrame();
    },
  };
}
