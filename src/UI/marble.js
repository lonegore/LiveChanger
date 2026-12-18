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
const stoneReady = stoneSheet.decode();
let flatSheet;
const stoneTexture = stoneReady.then(() => {
  // WebGL's LUMINANCE upload from a canvas extracts red. Pack it once,
  // rather than reading back the full sheet when each panel first appears.
  const surface = rasterize(stoneSheet, stoneSheet.naturalWidth * 2);
  const { width, height } = surface;
  const ctx = surface.getContext('2d');
  const pixels = new Uint8Array(width * height);
  const { data } = ctx.getImageData(0, 0, width, height);
  for (let i = 0; i < pixels.length; i++) pixels[i] = data[4 * i];
  surface.width = 0;
  return { width, height, pixels };
});

// Hidden panels must rejoin a colour transition at exactly the same point,
// even if the Wave has changed the target several times in the meantime.
const marbleTone = [0.57, 0.57, 0.59];
let tintFrom = [...marbleTone], tintTarget = [...marbleTone], tintStart = 0;
function tintMarble(rgb) {
  tintFrom = [...marbleTone];
  tintTarget = rgb.map(channel => channel / 255);
  tintStart = performance.now();
  wakeFrame();
}
function paintMarbles(time, tick) {
  const blend = reduceMotion.matches ? 1 : Math.max(0, Math.min(1, (time - tintStart) / 1250));
  const weight = blend * blend * (3 - 2 * blend);
  for (let i = 0; i < 3; i++) marbleTone[i] = tintFrom[i] + (tintTarget[i] - tintFrom[i]) * weight;
  marbles.forEach(surface => surface.paint(time, tick));
}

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
function flatMarble(layer, canvas, visibleLayer) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  let stone;
  stoneReady.then(() => {
    flatSheet ??= rasterize(stoneSheet, stoneSheet.naturalWidth * 2);
    stone = flatSheet;
    canvas.className = 'flat-stone';
    layer.append(canvas);
    wakeFrame();
  }).catch((error) => console.warn('LiveChanger marble:', error));
  const resize = new ResizeObserver(wakeFrame);
  resize.observe(layer);
  return {
    get ready() { return !!stone; },
    paint(time, tick) {
      if (!stone) return;
      const layer = visibleLayer();
      if (!layer) return;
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

function startMarble(panel, wing) {
  const layer = panel.querySelector('.glass-layer');
  const audio = panel.classList.contains('audio');
  const view = panel.closest('.view, .speed-panel');
  const card = panel.closest('.effect-panel');
  const catalog = panel.closest('.service-surface');
  const wingLayer = wing?.querySelector('.glass-layer');
  // The Wave carousel and Settings never overlap. Share a context, not the nav's pixels.
  const material = panel.classList.contains('wheel-stone') ? $('#glass-material') : null;
  const materialLayer = material?.querySelector('.glass-layer');
  const config = material?.closest('.view');
  let inView = false;
  if (material) {
    new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      if (inView) wakeFrame();
    }).observe(material);
    $('.config-scroll').addEventListener('scroll', () => {
      if (inView && marbleVisible) interactiveFrames(80);
    });
  }
  const canvas = document.createElement('canvas');
  if (wingLayer) {
    // Both groups fit the same buffer at the layout breakpoint. Allocate
    // it before creating the context, not midway through the first slide.
    canvas.width = Math.ceil(160 * devicePixelRatio / 128) * 128;
    canvas.height = Math.ceil(55 * devicePixelRatio / 16) * 16;
  }
  function visibleLayer() {
    if (inView && config.classList.contains('active') && material.closest('[data-liquid]')) {
      if (canvas.parentElement !== materialLayer) materialLayer.append(canvas);
      return materialLayer;
    }
    if (panel.inert || (view && !view.classList.contains('active')) ||
        (card && !card.classList.contains('active'))) return;
    const target = catalog?.inert ? wingLayer : layer;
    if (!target || (target === wingLayer && !view.hasAttribute('data-split'))) return;
    if (canvas.parentElement !== target) target.append(canvas);
    return target;
  }
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false });
  if (!gl) return audio ? null : flatMarble(layer, canvas, visibleLayer);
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

    // Mirror the sheet beyond its edge on wide or tall Settings windows.
    vec2 sampleAt(vec2 uv) {
      return ${material ? 'abs(mod(uv + 1.0, 2.0) - 1.0)' : 'uv'};
    }
    void main() {
      float top = texture2D(pattern, sampleAt(front)).g;
      float under = texture2D(pattern, sampleAt(back)).g;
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

  let paintedTarget;
  const period = audio ? 18800 : 9600;
  let sheet, uploaded = false;
  let ready = false,
    dirty = true;
  const resize = new ResizeObserver(() => {
    dirty = true;
    wakeFrame();
  });
  let sweepStart = -1000,
    towardRight = false;
  function sweep(strip, tab) {
    if (!marbleVisible || reduceMotion.matches) return;
    sweepStart = performance.now();
    const box = tab.getBoundingClientRect();
    const bounds = strip.getBoundingClientRect();
    towardRight = box.left + box.width / 2 > bounds.left + bounds.width / 2 + 1;
    if (material) interactiveFrames(570);
  }
  material?.addEventListener('change', event => sweep(material, event.target.closest('label')));
  if (panel.classList.contains('tab-strip')) {
    // Capture runs before the button's click handler updates the selection.
    panel.addEventListener('click', (event) => {
      const tab = event.target.closest('button');
      if (!tab || tab.matches('.nav-edge, [aria-selected=true], [aria-pressed=true]')) return;
      sweep(panel, tab);
    }, { capture: true });
  }
  function paint(time, tick) {
    if (!ready || (audio && reduceMotion.matches && !dirty && paintedTarget === tintTarget)) return;
    const surface = visibleLayer();
    if (!surface) return;
    dirty = false;
    // Cover the full panel, including the parallax margin. Grow in blocks
    // so a window drag doesn't reallocate on every pixel.
    const width = Math.min(4096, Math.ceil(canvas.clientWidth * devicePixelRatio / 128) * 128);
    const height = Math.min(audio ? 384 : 1024, Math.ceil(canvas.clientHeight * devicePixelRatio / 16) * 16);
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    // Resizing a context can wait for outstanding GPU transfers. Size the
    // drawing buffer before submitting the sheet, especially on first use.
    if (sheet && !uploaded) {
      const { width, height, pixels } = sheet;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, width, height, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, pixels);
      uploaded = true;
    }
    if (audio) {
      const ratio = canvas.clientWidth / canvas.clientHeight / (3840 / 205);
      gl.uniform2f(u.crop, Math.min(1, ratio), Math.min(1, 1 / ratio));
    } else {
      const box = stoneWindow(surface);
      const w = box.scale * stoneSheet.naturalWidth, h = box.scale * stoneSheet.naturalHeight;
      gl.uniform2f(u.crop, box.width / w, box.height / h);
      gl.uniform2f(u.offset, (2 * box.x) / w, (2 * box.y) / h);
    }
    gl.uniform3fv(u.tint, marbleTone);
    paintedTarget = tintTarget;
    const angle = (tick * 2 * Math.PI) / period;
    gl.uniform2f(u.orbit, Math.cos(angle), Math.sin(angle));
    const progress = material && surface !== materialLayer ? 1 : Math.max(0, Math.min(1, (time - sweepStart) / 570));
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
      // Reuse the raster for the rim instead of filtering an SVG at the
      // WebView's changing aspect ratio on every resize.
      source.setAttribute('aria-hidden', 'true');
      $('.music-site').prepend(source);
    } else {
      gl.uniform2f(u.travel, 600 / stoneSheet.naturalWidth, 128 / stoneSheet.naturalHeight);
      sheet = source; // Upload on first visible paint, not at app startup.
    }
    layer.append(canvas);
    ready = true;
    resize.observe(layer);
    if (wingLayer) resize.observe(wingLayer);
    if (materialLayer) resize.observe(materialLayer);
    wakeFrame();
  }).catch((error) => console.warn('LiveChanger marble:', error));
  canvas.addEventListener('webglcontextlost', () => {
    ready = false;
    resize.disconnect();
    canvas.remove();
  });

  return {
    paint,
    trim() {
      // Keep the current view ready to present. Inactive tabs can reuse the shared sheet later.
      if (!ready || !uploaded || (marbleVisible && visibleLayer())) return;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, 1, 1, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, null);
      uploaded = false;
    },
    get ready() {
      return ready;
    },
  };
}
