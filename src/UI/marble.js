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

// Rasterize the extended sheet once. Each panel is a window onto the same
// drawing, with the original 600 x 128 area centred on the navigation bar.
const navigationGlass = $('nav .glass-layer');
const stoneSheet = new Image();
stoneSheet.src = 'marble.svg';
// Texture pixels are independent of the drawing's coordinates and orbit.
const stoneTexture = stoneSheet.decode().then(() => rasterize(stoneSheet, stoneSheet.naturalWidth * 2));

function rasterize(image, width) {
  const surface = document.createElement('canvas');
  surface.width = width;
  surface.height = Math.round(width * image.naturalHeight / image.naturalWidth);
  surface.getContext('2d').drawImage(image, 0, 0, width, surface.height);
  return surface;
}

function stoneWindow(layer) {
  const nav = navigationGlass.getBoundingClientRect();
  const box = layer === navigationGlass ? nav : layer.getBoundingClientRect();
  const scale = Math.max((nav.width + 18) / 600, (nav.height + 10) / 128);
  return {
    width: box.width + 18,
    height: box.height + 10,
    x: box.left + box.width / 2 - nav.left - nav.width / 2,
    y: box.top + box.height / 2 - nav.top - nav.height / 2,
    scale,
  };
}

// Without WebGL, draw the front layer of the same sheet on the shared clock.
function flatMarble(layer, canvas, view, card) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  let stone;
  stoneTexture.then((source) => {
    stone = source;
    canvas.className = 'flat-stone';
    layer.append(canvas);
    wakeFrame();
  }).catch((error) => console.warn('LiveChanger marble:', error));
  const resize = new ResizeObserver(wakeFrame);
  resize.observe(layer);
  return {
    get ready() { return !!stone; },
    tint() {},
    paint(time, tick) {
      if (!stone || (view && !view.classList.contains('active')) || (card && !card.classList.contains('active'))) return;
      const { width, height, x, y, scale } = stoneWindow(layer);
      if (canvas.width !== Math.ceil(width * devicePixelRatio)) canvas.width = Math.ceil(width * devicePixelRatio);
      if (canvas.height !== Math.ceil(height * devicePixelRatio)) canvas.height = Math.ceil(height * devicePixelRatio);
      const angle = tick * 2 * Math.PI / 9600;
      const density = stone.width / stoneSheet.naturalWidth;
      const ratio = (0.89 + Math.sin(angle) * 0.024) / scale * density;
      const sx = stone.width / 2 + (x - width / 2) * ratio + Math.cos(angle) * 600 * 0.038 * density;
      const sy = stone.height / 2 + (y - height / 2) * ratio + Math.sin(angle) * 128 * 0.038 * density;
      ctx.drawImage(stone, sx, sy, width * ratio, height * ratio, 0, 0, canvas.width, canvas.height);
    },
  };
}

function startMarble(panel) {
  const layer = panel.querySelector('.glass-layer');
  const audio = panel.classList.contains('audio');
  const view = panel.closest('.view');
  const card = panel.closest('.effect-panel');
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false });
  if (!gl) return audio ? null : flatMarble(layer, canvas, view, card);
  const vertexSource = `
    attribute vec2 point;
    uniform vec2 crop;
    uniform vec2 offset;
    uniform vec2 orbit;
    uniform vec2 travel;
    varying vec2 front, back;
    varying float across;
    void main() {
      gl_Position = vec4(point, 0.0, 1.0);
      vec2 local = vec2(point.x, -point.y) * crop + offset;
      front = 0.5 + local * (0.445 + orbit.y * 0.012) + orbit * travel * 0.038;
      back = 0.5 - local * 0.37 + vec2(orbit.y, -orbit.x) * travel * 0.11;
      across = 0.56 + 0.5 * point.x - 0.06 * point.y;
    }`;
  const fragmentSource = `
    precision highp float;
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
    ['crop', 'offset', 'tint', 'orbit', 'travel', 'sweep'].map((name) => [name, gl.getUniformLocation(program, name)]),
  );
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  let textureSource = stoneTexture;
  if (audio) {
    const grain = new Image();
    grain.src = 'marble-wide.svg';
    textureSource = grain.decode().then(() => rasterize(grain, Math.min(3840, gl.getParameter(gl.MAX_TEXTURE_SIZE))));
  }

  const tone = [0.57, 0.57, 0.59];
  let from = [...tone],
    target = [...tone],
    tintStart = 0;
  const period = audio ? 18800 : 9600;
  let pendingStone;
  let ready = false,
    dirty = true;
  const resize = new ResizeObserver(() => {
    dirty = true;
    wakeFrame();
  });
  let sweepStart = -1000,
    towardRight = false;
  if (panel.classList.contains('tab-strip')) {
    // Capture runs before the button's click handler updates the selection.
    panel.addEventListener('click', (event) => {
      const tab = event.target.closest('button');
      if (!tab || reduceMotion.matches || tab.matches('.nav-edge, [aria-selected=true], [aria-pressed=true]')) return;
      sweepStart = performance.now();
      const box = tab.getBoundingClientRect();
      const strip = panel.getBoundingClientRect();
      towardRight = box.left + box.width / 2 > strip.left + strip.width / 2 + 1;
    }, { capture: true });
  }
  function paint(time, tick) {
    if (!ready || (audio && reduceMotion.matches && !dirty)) return;
    if (view && !view.classList.contains('active')) return;
    if (card && !card.classList.contains('active')) return;
    dirty = false;
    // Cover the full panel, including the parallax margin. Grow in blocks
    // so a window drag doesn't reallocate on every pixel.
    const width = Math.min(4096, Math.ceil(canvas.clientWidth * devicePixelRatio / 128) * 128);
    const height = Math.min(audio ? 384 : 1024, Math.ceil(canvas.clientHeight * devicePixelRatio / 16) * 16);
    if (!width || !height) return;
    if (pendingStone) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gl.LUMINANCE, gl.UNSIGNED_BYTE, pendingStone);
      pendingStone = null;
    }
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    if (audio) {
      const ratio = canvas.clientWidth / canvas.clientHeight / (3840 / 205);
      gl.uniform2f(u.crop, Math.min(1, ratio), Math.min(1, 1 / ratio));
    } else {
      const box = stoneWindow(layer);
      const w = box.scale * stoneSheet.naturalWidth, h = box.scale * stoneSheet.naturalHeight;
      gl.uniform2f(u.crop, box.width / w, box.height / h);
      gl.uniform2f(u.offset, (2 * box.x) / w, (2 * box.y) / h);
    }
    const blend = reduceMotion.matches ? 1 : Math.max(0, Math.min(1, (time - tintStart) / 1250));
    const weight = blend * blend * (3 - 2 * blend);
    for (let i = 0; i < tone.length; i++) tone[i] = from[i] + (target[i] - from[i]) * weight;
    gl.uniform3fv(u.tint, tone);
    const angle = (tick * 2 * Math.PI) / period;
    gl.uniform2f(u.orbit, Math.cos(angle), Math.sin(angle));
    const progress = Math.max(0, Math.min(1, (time - sweepStart) / 570));
    gl.uniform2f(
      u.sweep,
      -0.08 + 1.28 * (towardRight ? progress : 1 - progress),
      Math.sin(Math.PI * progress),
    );
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  textureSource.then((source) => {
    if (audio) {
      gl.uniform2f(u.travel, 0.25, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    } else {
      gl.uniform2f(u.travel, 600 / stoneSheet.naturalWidth, 128 / stoneSheet.naturalHeight);
      pendingStone = source; // Upload on first visible paint, not at app startup.
    }
    layer.append(canvas);
    ready = true;
    resize.observe(layer);
    wakeFrame();
  }).catch((error) => console.warn('LiveChanger marble:', error));
  canvas.addEventListener('webglcontextlost', () => {
    ready = false;
    resize.disconnect();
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
