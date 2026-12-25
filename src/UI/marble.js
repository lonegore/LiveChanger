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

// Each panel is a window onto the same drawing, including the speed strip.
const navigationGlass = $('nav .glass-layer');
const stoneHost = navigationGlass.closest('.app');
const stoneWidth = 2560, stoneHeight = 1440;
let stoneSheet, stoneTexture, pendingStone, stoneVersion = 0;
let trimTimer;
function trimHiddenMarble() {
  clearTimeout(trimTimer);
  // Keep the outgoing tab warm during a quick round trip or a transition.
  trimTimer = setTimeout(() => {
    for (const surface of marbles) surface.trim?.();
  }, 8000);
}
async function loadMarble(pattern) {
  const crystals = pattern === 'bismuth';
  bismuth.active = crystals && bismuth.available;
  stoneHost.toggleAttribute('data-bismuth', bismuth.active);
  $('#bismuth-unavailable').hidden = !crystals || bismuth.available;
  $('#bismuth-settings').hidden = !marbleVisible || !bismuth.active;
  for (const surface of marbles) surface.trim?.(true);
  bismuth.pointer = null;
  bismuth.releaseAt = 0;
  if (bismuth.active) {
    pendingStone = stoneSheet = stoneTexture = null;
    stoneHost.style.removeProperty('--stone-pattern');
    wakeFrame();
    return;
  }
  bismuth.scene = null;
  const image = new Image();
  pendingStone = image;
  image.src = `marble-${crystals ? 'onyx' : pattern}.png`;
  try {
    await image.decode();
    // Keep painting the current sheet until the last selection is ready.
    if (pendingStone !== image) return;
    stoneSheet = image;
    stoneTexture = null;
    stoneVersion++;
    stoneHost.style.setProperty('--stone-pattern', `url("${image.src}")`);
    wakeFrame();
  } catch (error) {
    console.warn('LiveChanger marble:', error);
  }
}
// Keep the site's static rim separate from the animated panels.
const rim = new Image();
rim.src = 'marble-wide.svg';
rim.decode().then(() => {
  const canvas = rasterize(rim, rim.naturalWidth);
  canvas.setAttribute('aria-hidden', 'true');
  $('.music-site').prepend(canvas);
}).catch(error => console.warn('LiveChanger rim:', error));
// Texture pixels are independent of the drawing's coordinates and orbit.
function packStone() {
  // Read strips so a 4K sheet never needs two full-size RGBA scratch buffers.
  const { naturalWidth: width, naturalHeight: height } = stoneSheet;
  const surface = document.createElement('canvas');
  surface.width = width;
  surface.height = 128;
  const ctx = surface.getContext('2d', { willReadFrequently: true });
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y += surface.height) {
    const rows = Math.min(surface.height, height - y);
    ctx.drawImage(stoneSheet, 0, y, width, rows, 0, 0, width, rows);
    const { data } = ctx.getImageData(0, 0, width, rows);
    for (let i = 0, dst = y * width; i < data.length; i += 4) pixels[dst++] = data[i];
  }
  surface.width = 0;
  return { width, height, pixels };
}

// Hidden panels must rejoin a colour transition at exactly the same point,
// even if the Wave has changed the target several times in the meantime.
const marbleTone = [0.57, 0.57, 0.59];
let tintFrom = [...marbleTone], tintTarget = [...marbleTone], tintStart = 0;
function tintMarble(rgb, ambient) {
  tintFrom = [...marbleTone];
  tintTarget = rgb.map(channel => channel / 255);
  tintStart = performance.now();
  if (ambient || reduceMotion.matches) wakeFrame();
  else interactiveFrames(1260);
}
function paintMarbles(time, tick) {
  const blend = reduceMotion.matches ? 1 : Math.max(0, Math.min(1, (time - tintStart) / 1250));
  const weight = blend * blend * (3 - 2 * blend);
  for (let i = 0; i < 3; i++) marbleTone[i] = tintFrom[i] + (tintTarget[i] - tintFrom[i]) * weight;
  const frame = stoneFrame(tick);
  if (bismuth.active) bismuth.advance(tick, frame.host);
  marbles.forEach(surface => surface.paint(time, frame));
}

function rasterize(image, width) {
  const surface = document.createElement('canvas');
  surface.width = width;
  surface.height = Math.round(width * image.naturalHeight / image.naturalWidth);
  surface.getContext('2d').drawImage(image, 0, 0, width, surface.height);
  return surface;
}

function stoneFrame(tick) {
  const nav = navigationGlass.getBoundingClientRect();
  const host = stoneHost.getBoundingClientRect();
  // Keep the nav anchor until the bottom edge would run off the sheet.
  const scale = Math.max(Math.min(1, (nav.width + 18) / 600), (nav.height + 10) / 128,
    (host.width + 18) / stoneWidth, (host.height + 10) / stoneHeight);
  const centerY = Math.max(nav.top + nav.height / 2, host.bottom + 5 - stoneHeight * scale / 2);
  const angle = tick * 2 * Math.PI / 24000;
  return { nav, host, scale, centerY, orbitX: Math.cos(angle), orbitY: Math.sin(angle) };
}

function stoneWindow(layer, { nav, scale, centerY }) {
  const box = layer === navigationGlass ? nav : layer.getBoundingClientRect();
  return {
    width: box.width + 18,
    height: box.height + 10,
    x: box.left + box.width / 2 - nav.left - nav.width / 2,
    y: box.top + box.height / 2 - centerY,
    scale,
  };
}

// Without WebGL, draw the front layer of the same sheet on the shared clock.
function flatMarble(layer, canvas, visibleLayer) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  canvas.className = 'flat-stone';
  const resize = new ResizeObserver(wakeFrame);
  resize.observe(layer);
  return {
    get ready() { return !!stoneSheet; },
    paint(time, frame) {
      const stone = stoneSheet;
      if (!stone) return;
      const layer = visibleLayer();
      if (!layer) return;
      const { width, height, x, y, scale } = stoneWindow(layer, frame);
      if (canvas.width !== Math.ceil(width * devicePixelRatio)) canvas.width = Math.ceil(width * devicePixelRatio);
      if (canvas.height !== Math.ceil(height * devicePixelRatio)) canvas.height = Math.ceil(height * devicePixelRatio);
      const density = stone.naturalWidth / stoneWidth;
      const ratio = (0.89 + frame.orbitY * 0.006) / scale * density;
      const sx = stone.width / 2 + (x - width / 2) * ratio + frame.orbitX * 600 * 0.038 * density;
      const sy = stone.height / 2 + (y - height / 2) * ratio + frame.orbitY * 128 * 0.038 * density;
      ctx.drawImage(stone, sx, sy, width * ratio, height * ratio, 0, 0, canvas.width, canvas.height);
    },
  };
}

function startMarble(panel, wing, bannerLayer) {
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
        (card && !bannerLayer && !card.classList.contains('active'))) return;
    const target = bannerLayer ? bannerLayer() : catalog?.inert ? wingLayer : layer;
    if (!target || (target === wingLayer && !view.hasAttribute('data-split'))) return;
    if (canvas.parentElement !== target) target.append(canvas);
    return target;
  }
  const options = { alpha: false, antialias: false, depth: false };
  const gl = canvas.getContext('webgl2', options) || canvas.getContext('webgl', options);
  if (!gl) {
    bismuth.available = false;
    return flatMarble(layer, canvas, visibleLayer);
  }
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
      front = 0.5 + local * (0.445 + orbit.y * 0.003) + orbit * travel * 0.038;
      back = 0.5 - local * 0.37 + vec2(orbit.y, -orbit.x) * travel * 0.06;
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
      float top = texture2D(pattern, sampleAt(front)).r;
      float under = texture2D(pattern, sampleAt(back)).r;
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
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const point = gl.getAttribLocation(program, 'point');
  gl.enableVertexAttribArray(point);
  gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0);

  const u = Object.fromEntries(
    ['crop', 'offset', 'tint', 'orbit', 'travel', 'sweep'].map((name) => [name, gl.getUniformLocation(program, name)]),
  );
  const texture = gl.createTexture();
  function upload(width, height, pixels) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8 ?? gl.LUMINANCE, width, height, 0,
      gl.RED ?? gl.LUMINANCE, gl.UNSIGNED_BYTE, pixels);
  }
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  let uploaded = 0;
  let crystals;
  let ready = true;
  const resize = new ResizeObserver(wakeFrame);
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
  function paint(time, frame) {
    if (!ready || (!stoneSheet && !bismuth.active)) return;
    const surface = visibleLayer();
    if (!surface) return;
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
    if (bismuth.active) {
      try {
        crystals ??= createBismuth(gl);
        crystals.paint(frame.host, surface.getBoundingClientRect());
      } catch (error) {
        console.warn('LiveChanger bismuth:', error);
        bismuth.available = false;
        loadMarble('bismuth');
      }
      return;
    }
    // Resizing a context can wait for outstanding GPU transfers. Size the
    // drawing buffer before submitting the sheet, especially on first use.
    if (uploaded !== stoneVersion) {
      stoneTexture ??= packStone();
      const { width, height, pixels } = stoneTexture;
      upload(width, height, pixels);
      uploaded = stoneVersion;
    }
    const box = stoneWindow(surface, frame);
    const w = box.scale * stoneWidth, h = box.scale * stoneHeight;
    gl.uniform2f(u.crop, box.width / w, box.height / h);
    gl.uniform2f(u.offset, (2 * box.x) / w, (2 * box.y) / h);
    gl.uniform3fv(u.tint, marbleTone);
    gl.uniform2f(u.orbit, frame.orbitX, frame.orbitY);
    const progress = material && surface !== materialLayer ? 1 : Math.max(0, Math.min(1, (time - sweepStart) / 570));
    gl.uniform2f(
      u.sweep,
      -0.08 + 1.28 * (towardRight ? progress : 1 - progress),
      Math.sin(Math.PI * progress),
    );
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  gl.uniform2f(u.travel, 600 / stoneWidth, 128 / stoneHeight);
  resize.observe(layer);
  if (wingLayer) resize.observe(wingLayer);
  if (materialLayer) resize.observe(materialLayer);
  canvas.addEventListener('webglcontextlost', () => {
    ready = false;
    resize.disconnect();
    canvas.remove();
  });

  return {
    paint,
    trim(switching = false) {
      // Keep the current view ready to present. Inactive tabs can reuse the shared sheet later.
      if (!ready || (!switching && marbleVisible && visibleLayer())) return;
      if (crystals) {
        crystals.dispose();
        crystals = null;
        gl.useProgram(program);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.bindBuffer(gl.ARRAY_BUFFER, quad);
        gl.enableVertexAttribArray(point);
        gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0);
      }
      if (uploaded && (!switching || bismuth.active)) {
        upload(1, 1, null);
        uploaded = 0;
      }
    },
    get ready() {
      return ready && (bismuth.active ? bismuth.moving || lastFrame < tintStart + 1250 : !!stoneSheet);
    },
  };
}
