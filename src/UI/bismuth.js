// One scene on the player's clock. Each visible panel draws only its own slice.
const bismuth = {
  active: false,
  available: true,
  scene: null,
  colors: new Float32Array(9),
  density: 100,
  palette: 0,
  x: 0,
  y: 0,
  leadX: 0,
  leadY: 0,
  pointer: null,
  releaseAt: 0,
  clock: 0,
  tick: 0,
  get moving() {
    return this.active && marbleVisible && stoneHost.hasAttribute('data-motion') && !reduceMotion.matches;
  },
  advance(tick, host) {
    const elapsed = Math.max(0, Math.min(100, tick - this.tick));
    this.tick = tick;
    if (!this.moving) return;
    this.clock += elapsed * 0.0008;
    if (this.releaseAt && tick >= this.releaseAt) {
      this.pointer = null;
      this.releaseAt = 0;
    }
    const x = this.pointer ? 0.45 * ((2 * (this.pointer.clientX - host.left)) / host.width - 1) : 0;
    const y = this.pointer ? 0.45 * ((2 * (this.pointer.clientY - host.top)) / host.height - 1) : 0;
    // Two exponential stages integrated together keep velocity continuous on entry, reversal and exit.
    const k = elapsed * 0.0075;
    const decay = Math.exp(-k);
    this.x = x + (this.x - x + k * (this.leadX - x)) * decay;
    this.y = y + (this.y - y + k * (this.leadY - y)) * decay;
    this.leadX = x + (this.leadX - x) * decay;
    this.leadY = y + (this.leadY - y) * decay;
  },
};

function connectBismuth(app) {
  const density = $('#bismuth-density'),
    blur = $('#bismuth-blur'),
    palette = $('#bismuth-palette');
  const colors = $$('#bismuth-custom input');
  if (Number.isInteger(appearance.bismuthDensity)) density.value = appearance.bismuthDensity;
  if (Number.isFinite(appearance.bismuthBlur)) blur.value = appearance.bismuthBlur;
  palette.value = appearance.bismuthPalette ?? 'natural';
  if (!palette.value) palette.value = 'natural';
  function applyDensity() {
    bismuth.density = density.valueAsNumber;
    $('output[for=bismuth-density]').textContent = `${density.value}%`;
    wakeFrame();
  }
  function applyBlur() {
    const value = blur.valueAsNumber;
    const label = `${bilingual(blur.value.replace('.', ','), blur.value)} px`;
    $('output[for=bismuth-blur]').textContent = label;
    blur.setAttribute('aria-valuetext', label);
    app.style.setProperty('--bismuth-filter', value ? `blur(${value}px)` : 'none');
  }
  function applyPalette() {
    bismuth.palette = palette.selectedIndex;
    $('#bismuth-custom').hidden = palette.value !== 'custom';
    colors.forEach((input, i) => {
      for (let j = 0; j < 3; j++) {
        bismuth.colors[3 * i + j] = parseInt(input.value.slice(1 + 2 * j, 3 + 2 * j), 16) / 255;
      }
    });
    wakeFrame();
  }
  colors.forEach((input, i) => {
    const hex = appearance.bismuthColors?.[i];
    if (/^#[0-9a-f]{6}$/i.test(hex)) input.value = hex;
    input.oninput = applyPalette;
    input.onchange = () => saveAppearance();
  });
  palette.onchange = () => {
    applyPalette();
    saveAppearance();
  };
  fastSliders.push(makeSlider(density, applyDensity, () => saveAppearance()));
  fastSliders.push(makeSlider(blur, applyBlur, () => saveAppearance()));
  language.addEventListener('change', applyBlur);
  applyDensity();
  applyBlur();
  applyPalette();
  function follow(event) {
    if (!bismuth.moving || event.pointerType === 'touch') return;
    activity();
    bismuth.releaseAt = 0;
    bismuth.pointer = event;
  }
  app.addEventListener('pointerenter', follow);
  app.addEventListener('pointermove', follow);
  app.addEventListener('pointerleave', () => {
    // Ignore brief trips across the edge, including crossings into the site's WebView.
    if (bismuth.pointer) {
      activity();
      bismuth.releaseAt = bismuth.tick + 280;
    }
  });
  return () => ({
    bismuthDensity: density.valueAsNumber,
    bismuthBlur: blur.valueAsNumber,
    bismuthPalette: palette.value,
    bismuthColors: colors.map((input) => input.value),
  });
}

function createBismuth(gl) {
  const program = gl.createProgram();
  function attach(kind, text, target = program) {
    // WebGL 2 exposes fwidth through GLSL ES 3.00 instead of the WebGL 1 extension.
    if (gl.blitFramebuffer) {
      const preamble =
        kind === gl.VERTEX_SHADER
          ? '#define attribute in\n#define varying out'
          : '#define varying in\n#define texture2D texture\nout highp vec4 pixel;\n#define gl_FragColor pixel';
      text = `#version 300 es\n${preamble}\n${text}`;
    }
    const obj = gl.createShader(kind);
    gl.shaderSource(obj, text);
    gl.compileShader(obj);
    if (!gl.getShaderParameter(obj, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(obj));
    gl.attachShader(target, obj);
    gl.deleteShader(obj);
  }
  attach(
    gl.VERTEX_SHADER,
    `
    attribute vec3 pos,norm;
    attribute vec4 info;
    attribute vec2 coord;
    uniform vec3 rot,center;
    uniform vec2 scale;
    varying vec3 normal,local;
    varying vec4 mat;
    varying vec2 st;
    mat2 turn(float a){float c=cos(a),s=sin(a);return mat2(c,s,-s,c);}
    vec3 rotate(vec3 v){
      v.xz=turn(rot.y)*v.xz;
      v.yz=turn(rot.x)*v.yz;
      v.xy=turn(rot.z)*v.xy;
      return v;
    }
    void main(){
      vec3 p=rotate(pos);
      gl_Position=vec4(center.xy+p.xy*scale,center.z-p.z*.08,1.);
      normal=rotate(norm);local=pos;mat=info;st=coord;
    }`,
  );
  const derivatives = !gl.blitFramebuffer && gl.getExtension('OES_standard_derivatives');
  attach(
    gl.FRAGMENT_SHADER,
    `${derivatives ? '#extension GL_OES_standard_derivatives : enable' : ''}
    precision highp float;
    uniform float t,finish;
    uniform vec3 colors[3];
    uniform vec2 mineral;
    uniform vec2 mouse;
    varying vec3 normal,local;
    varying vec4 mat;
    varying vec2 st;
    vec3 film(float a){
      float s=fract(a);
      if(finish>2.5){
        vec3 custom=mix(colors[0],colors[1],smoothstep(.0,.32,s));
        custom=mix(custom,colors[2],smoothstep(.30,.64,s));
        return mix(custom,colors[0],smoothstep(.62,1.,s));
      }
      vec3 blue=vec3(.25,.36,.66),violet=vec3(.52,.305,.60);
      vec3 rose=vec3(.84,.375,.385),gold=vec3(1.,.755,.365);
      vec3 mint=vec3(.215,.704,.659),opal=vec3(.9,.84,.62);
      if(finish>.5){
        if(finish<1.5){
          blue=vec3(.41,.25,.32);violet=vec3(.67,.293,.255);
          rose=vec3(.98,.54,.304);gold=vec3(1.,.77,.495);
          mint=vec3(.4,.292,.315);opal=vec3(.93,.68,.56);
        }else{
          blue=vec3(.34,.48,.71);violet=vec3(.61,.55,.81);
          rose=vec3(.875,.64,.78);gold=vec3(.97,.84,.79);
          mint=vec3(.39,.75,.80);opal=vec3(.79,.89,.92);
        }
      }
      vec3 v=mix(mint,blue,smoothstep(.03,.20,s));
      v=mix(v,violet,smoothstep(.17,.335,s));
      v=mix(v,rose,smoothstep(.31,.44,s));
      v=mix(v,gold,smoothstep(.43,.58,s));
      v=mix(v,opal,smoothstep(.60,.71,s));
      return mix(v,mint,smoothstep(.70,.97,s));
    }
    void main(){
      vec3 n=normalize(normal);
      if(n.z<0.)n=-n;
      float px=${derivatives || gl.blitFramebuffer ? 'max(.0001,fwidth(st.y))' : '.007'};
      float s=st.y*150.+mat.z*80.+.25*sin(st.x*14.+mat.z);
      float grain=sin(s)*.028*(1.-smoothstep(.004,.016,px));
      float edge=(1.-smoothstep(0.,.013+px,min(st.y,mat.w-st.y)))*.013/(.013+px);
      float ang=dot(n,vec3(.065,.056,-.124));
      float phase=mat.x+mineral.x*.78+ang+.09*local.x+.136*local.y+.185*local.z+
        .022*sin(5.*local.y+3.*local.x)+.013*sin(t*.18+local.x*2.+n.y)+dot(mouse,vec2(.017,.011));
      vec3 color=film(phase);
      vec3 view=normalize(vec3(.03*mouse.x,-.03*mouse.y,1.));
      vec3 r=reflect(-view,n);
      float env=r.y*.71+r.x*.63+.58*local.x-.19*local.y+.08*sin(t*.21);
      float soft=1.-smoothstep(.045,.65,abs(env+.25));
      float line=1.-smoothstep(.008,.127,abs(env-.35));
      line+=.51*(1.-smoothstep(.012,.18,abs(env+.81)));
      float grazing=1.-n.z;
      float key=max(0.,dot(n,normalize(vec3(-.65,.85,.58))));
      float l=.34+.41*key+.39*soft+.14*grazing;
      float ao=mat.y*clamp(.81+.57*local.z,.29,1.1);
      float cavity=smoothstep(0.,.10,min(st.y,mat.w-st.y));
      float bevel=1.-smoothstep(.014,.04,mat.w);
      ao*=mix(.76+.24*cavity,1.,bevel);
      color=mix(color,vec3(.72,.75,.80),.08+.085*grazing);
      float polish=.32*line+.086*soft+.065*grazing+.12*edge;
      vec3 c=(color*(l+.22*line)*(1.+grain)+vec3(1.,.972,.929)*polish)*ao*mineral.y;
      c=min(c,vec3(.78))+.22*(1.-exp(-4.54*max(c-.78,0.)));
      c+=vec3(.012,.014,.025);
      gl_FragColor=vec4(c,1.);
    }`,
  );
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  return buildCrystalRenderer(gl, program, attach, (bismuth.scene ??= crystalScene()));
}

function crystalScene() {
  const raw = [],
    parts = [];
  let seed = 8122337;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const range = (a, b) => a + (b - a) * rand();
  const { sin, cos, min, max, hypot } = Math;
  function face(A, B, C, D, hue, value) {
    const [a, b, c] = B.map((v, i) => v - A[i]),
      [d, e, f] = D.map((v, i) => v - A[i]);
    const normal = [b * f - c * e, c * d - a * f, a * e - b * d],
      w = hypot(a, b, c),
      h = hypot(d, e, f);
    const data = [...normal.map((v) => v / hypot(...normal)), hue, value, rand(), h];
    raw.push(
      ...A,
      ...data,
      0,
      0,
      ...B,
      ...data,
      w,
      0,
      ...C,
      ...data,
      w,
      h,
      ...A,
      ...data,
      0,
      0,
      ...C,
      ...data,
      w,
      h,
      ...D,
      ...data,
      0,
      h,
    );
  }
  // Each growth ledge has a narrow polished lip and a rough, fractured end.
  function bar(x0, y0, z0, w, h, depth, hue, lum = 1, axis = 0) {
    const b = min(0.019, w * 0.16, h * 0.16, depth * 0.16);
    z0 += 0.00072 * sin(8.7 * x0 + 31 * y0 + 13.8 * depth);
    const cut = range(0, min(w, h) * 0.52);
    const corners = (k, z) =>
      [
        [k + cut, k, z],
        [w - k, k, z],
        [w - k - cut * 0.56, h - k, z],
        [k, h - k, z],
      ].map(([u, v, z]) => (axis ? [x0 + v, y0 + u, z0 + z] : [x0 + u, y0 + v, z0 + z]));
    let rim = corners(b, 0);
    face(...rim, hue, lum);
    const strip = (next, tint, gain) => {
      for (let j = 0; j < 4; j++) face(rim[j], rim[(j + 1) % 4], next[(j + 1) % 4], next[j], tint, lum * gain);
      rim = next;
    };
    strip(corners(0, -b), hue + 0.014, 1.32);
    strip(corners(0, -depth + b), hue + 0.067, 0.76);
    strip(corners(b, -depth), hue + 0.12, 1.09);
    face(...rim, hue + 0.15, lum * 0.7);
  }
  function hopper(cx, cy, cz, r, ratio, n, hue, broken, light = 1) {
    const shift = range(0.1, 0.24) * (rand() < 0.5 ? 1 : -1);
    let a = cx - r,
      b = cx + r,
      c = cy - r * ratio,
      d = cy + r * ratio,
      H = cz;
    const across = range(0.76, 1.21);
    for (let i = 0; i < n; i++) {
      const u = i / n,
        step = ((b - a) * range(0.41, 0.54)) / (n - i + 0.48),
        v = ((d - c) * range(0.41, 0.53)) / (n - i + 0.49);
      const t = hue + u * shift,
        k = light * (1 - 0.42 * u),
        drop = (r * range(0.48, 0.92)) / n,
        thick = drop + r * range(0.18, 0.37);
      const gap = broken ? range(0.28, 0.64) * (1 - u * 0.74) : 0.01;
      const len = (b - a) * (1 - gap);
      bar(a, c, H, len, v, thick, t, k);
      bar(a, d - v, H + r * 0.012, b - a, v, thick * 0.92, t + 0.012, k);
      bar(a, c + v * 0.93, H - 0.004 * r, d - c - v * 1.88, step, thick * 1.03, t + 0.022, k, 1);
      bar(
        b - step,
        c + (d - c) * max(gap, (v / (d - c)) * 0.95),
        H - 0.014 * r,
        (d - c) * (1 - max(gap, (v / (d - c)) * 0.95)) - v * 0.91,
        step,
        thick,
        t - 0.034,
        k,
        1,
      );
      a += step * 0.94;
      b -= step * across;
      c += v * 0.98;
      d -= v * 0.95;
      H -= drop;
    }
    if (!broken) bar(a, c, H, b - a, d - c, r * 0.21, hue + shift, 0.43);
  }
  const shape = (fn) => {
    const start = raw.length / 12;
    fn();
    return [start, raw.length / 12 - start];
  };
  const hero = shape(() => {
    hopper(0, 0, 0.32, 0.88, 0.89, 8, 0.52, true);
    hopper(-0.75, -0.53, 0.07, 0.45, 0.72, 5, 0.31, true);
    hopper(0.56, 0.72, 0.03, 0.44, 0.7, 4, 0.65, false);
    hopper(-0.53, 0.88, -0.15, 0.36, 1.06, 5, 0.58, true);
    hopper(-1.04, -0.23, 0.31, 0.17, 0.92, 3, 0.54, false);
    for (let j = 0; j < 21; j++) {
      let a = range(-1.27, 0.85),
        b = (j % 2 ? 1 : -1) * range(0.83, 1.02);
      bar(
        a,
        b,
        range(-0.49, -0.13),
        range(0.18, 0.56),
        range(0.075, 0.21),
        range(0.1, 0.32),
        range(0.22, 0.7),
        0.97,
      );
    }
    for (let j = 0; j < 7; j++)
      bar(
        -1.14 + j * 0.13,
        -0.86,
        -0.24 - j * 0.052,
        range(1.1, 1.92),
        range(0.09, 0.24),
        0.135,
        0.49 + j * 0.025,
        0.81,
        1,
      );
    const start = seed;
    for (let i = 0; i < 6; i++)
      bar(-0.94 + i * 0.088, 0.63, -0.21 + i * 0.032, range(0.39, 0.69), 0.096, 0.18, 0.61 + i * 0.013, 0.92, 1);
    hopper(-0.63, 1.01, 0.018, 0.22, 0.85, 3, 0.49, false);
    hopper(-0.16, -0.87, -0.065, 0.16, 1.1, 3, 0.28, true);
    hopper(0.9, 0.22, -0.13, 0.185, 0.88, 3, 0.62, true);
    seed = start;
  });
  const wing = shape(() => {
    hopper(0.38, 0.17, 0.09, 0.56, 0.71, 5, 0.18, true);
    hopper(-0.47, -0.12, 0.28, 0.61, 0.89, 6, 0.47, false);
    hopper(-0.62, 0.45, 0.04, 0.32, 0.88, 4, 0.34, true);
    for (let i = 0; i < 11; i++)
      bar(
        range(-1.1, -0.38),
        -0.62 + i * 0.102,
        -0.17 - i * 0.036,
        range(1.2, 2.1),
        range(0.08, 0.14),
        0.21,
        0.25 + i * 0.026,
      );
    const start = seed;
    hopper(0.45, -0.49, -0.12, 0.34, 0.88, 4, 0.34, false);
    hopper(0.93, 0.18, -0.21, 0.3, 1.1, 4, 0.53, true);
    seed = start;
  });
  const arch = shape(() => {
    for (let i = 0; i < 6; i++) {
      const v = i * 0.143;
      bar(-0.89 + v, 0.78 - v, -i * 0.103, range(1.28, 1.89) - v, 0.16, 0.28, 0.66 - v * 0.21);
      bar(-0.89 + v, -0.89 + v * 0.64, -i * 0.103, 1.68 - v * 1.64, 0.15, 0.28, 0.69 - v * 0.21, 1, 1);
    }
    hopper(-0.72, -0.52, -0.18, 0.39, 0.62, 4, 0.61, true);
    const start = seed;
    hopper(-0.91, 0.54, -0.22, 0.39, 1.2, 4, 0.54, true);
    for (let j = 0; j < 12; j++)
      bar(-1.22 + j * 0.062, 0.31, -0.34, range(0.38, 0.94), 0.077, 0.19, 0.52 + j * 0.013, 0.86, 1);
    seed = start;
  });
  const fan = shape(() => {
    for (let i = 0; i < 12; i++) {
      bar(
        -0.95 + range(-0.28, 0.34),
        -0.48 + i * 0.084,
        -0.014 * i,
        range(0.85, 1.98),
        0.088,
        range(0.125, 0.33),
        0.14 + i * 0.018,
        1.02,
      );
    }
    hopper(-0.23, -0.27, 0.17, 0.4, 0.68, 4, 0.34, true);
  });
  const chip = shape(() => {
    for (let i = 0; i < 5; i++)
      bar(
        -0.94 + range(0.08, 0.6),
        -0.38 + 0.142 * i,
        0.14 - i * 0.037,
        range(0.61, 1.56),
        0.15,
        range(0.17, 0.43),
        0.42 + 0.026 * i,
      );
  });
  const shard = shape(() => bar(-0.85, -0.22, 0.0, 1.47, 0.38, 0.28, 0.37));
  const geode = shape(() => {
    hopper(0.18, -0.07, 0.33, 0.79, 0.87, 10, 0.37, false);
    hopper(-0.8, 0.26, 0.15, 0.39, 1.48, 5, 0.45, true);
    hopper(-0.55, -0.58, -0.06, 0.54, 0.63, 6, 0.22, true);
    hopper(0.53, 0.58, 0.21, 0.38, 0.92, 4, 0.26, true);
    for (let i = 0; i < 34; i++) {
      const side = i % 2 ? 1 : -1;
      const width = range(0.04, 0.11);
      bar(
        -1.1 + 0.065 * i,
        side * range(0.74, 1.04) - 0.2,
        range(-0.34, 0.06),
        range(0.23, 0.72),
        width,
        0.28,
        0.31 + 0.083 * sin(i * 0.27),
        0.94,
        1,
      );
    }
    for (let i = 0; i < 9; i++)
      bar(
        0.69 + i * 0.044,
        -0.69 + 0.02 * i,
        -0.12 - 0.07 * i,
        range(0.95, 1.68),
        0.077,
        0.21,
        0.28 + 0.018 * i,
        0.8,
        1,
      );
  });
  const seam = shape(() => {
    for (let i = 0; i < 14; i++) {
      const k = i * 0.071;
      bar(-0.91 + k * 0.27, -0.67 + k, 0.13 - k * 0.41, range(0.91, 1.89), 0.079, 0.22, 0.46 + 0.11 * sin(k * 4));
      bar(-1 + k, 0.15 - k * 0.4, -0.17 - k * 0.2, range(0.3, 0.84), 0.092, 0.3, 0.39 + k * 0.21, 0.92, 1);
    }
    hopper(0.24, 0.25, 0.04, 0.47, 0.77, 5, 0.44, true);
    hopper(-0.71, -0.27, 0.14, 0.29, 1.16, 4, 0.55, false);
    hopper(0.63, -0.35, -0.1, 0.3, 0.59, 4, 0.27, true);
  });
  // Generate everything once. Density controls membership, never radius or phase.
  const add = (mesh, u, v, rad, rx, ry, rz, float, drift = 0, tint = 0, light = 1) => {
    parts.push({
      mesh,
      u,
      v,
      rad,
      rx,
      ry,
      rz,
      float,
      drift,
      tint,
      light,
      offset: rand() * 6.28,
      vel: range(0.15, 0.26),
    });
  };
  add(hero, 0.438, 0.454, 0.302, 0.44, 0.47, 0.59, 0.72);
  add(geode, 0.864, 0.32, 0.233, -0.49, 0.47, -0.37, 0.9, 0, 0.043, 0.94);
  add(wing, 0.065, 0.647, 0.248, -0.53, 0.2, -0.66, 0.85, 0, 0.14, 0.93);
  add(seam, 0.72, 0.772, 0.21, 0.42, -0.45, 0.64, 1.13, 0, -0.09);
  add(geode, 0.29, 0.967, 0.178, 0.59, 0.28, 0.46, 0.74, 0, 0.19, 0.84);
  add(wing, 0.567, -0.01, 0.161, 0.46, 0.52, -0.65, 1.2, 0, 0.03, 0.77);
  add(seam, 0.21, 0.176, 0.198, -0.73, 0.54, -0.54, 0.89, 0, -0.24, 0.92);
  add(hero, 1.01, 0.86, 0.178, 0.35, -0.47, -0.56, 0.88, 0, 0.06, 0.8);
  add(arch, 0.546, 0.797, 0.117, 0.52, 0.33, 0.51, 1.18, 1, -0.28);
  add(fan, 0.621, 0.479, 0.106, 0.5, 0.28, 2.01, 1.12, 1, 0.21);
  add(arch, 0.266, 0.559, 0.096, 0.42, 0.17, -1.62, 1.19, -1, -0.13);
  add(arch, 0.027, 0.169, 0.162, -0.56, 0.22, 0.41, 0.92, 0, 0.1, 0.76);
  add(seam, 0.135, 0.984, 0.115, 0.7, -0.43, 0.34, 1.2, 0, -0.22);
  add(wing, 0.724, 0.025, 0.113, 0.39, 0.45, 0.62, 1.16, 0, 0.17);
  add(fan, 0.345, 0.013, 0.126, 0.53, -0.4, -0.7, 0.9, 0, 0.19);
  add(wing, 0.476, 1.032, 0.13, -0.45, 0.27, 0.15, 0.94, 0, 0.22, 0.72);
  add(seam, 1.015, 0.082, 0.122, 0.5, 0.44, -0.62, 0.86, 0, 0.02, 0.78);
  add(arch, 0.865, 0.661, 0.092, 0.66, 0.54, 1.36, 1.06, 0, -0.33, 0.81);
  add(chip, 0.227, 0.71, 0.075, 0.22, 0.54, -0.9, 1.02, 0, 0.1);
  add(fan, 0.695, 0.304, 0.085, 0.68, -0.51, -0.66, 1.12, 0, 0.1, 0.92);
  add(fan, 0.884, 0.914, 0.105, 0.28, -0.34, -0.4, 0.9, 0, 0.17, 0.72);
  const clusters = parts.length;
  for (let i = 0; i < 133; i++) {
    const side = i % 2 ? 1 : -1,
      k = i / 98;
    const u = i < 28 ? 0.44 + side * range(0.12, 0.25) : rand(),
      v = i < 28 ? 0.49 + side * 0.155 + range(-0.15, 0.12) : rand();
    add(
      i % 8 === 1 ? fan : i % 3 ? chip : shard,
      u,
      v,
      range(0.008, 0.045),
      rand(),
      rand(),
      k * 11,
      range(0.82, 1.73),
      i < 28 ? side : 0,
      range(-0.23, 0.17),
      range(0.49, 1.04),
    );
  }
  const fragments = parts.splice(clusters);
  for (const [u, v] of [
    [0.62, 0.92],
    [0.39, 0.06],
    [0.12, 0.84],
    [0.83, 0.085],
    [0.35, 0.76],
    [0.04, 0.36],
    [0.93, 0.96],
  ]) {
    add(
      [arch, wing, fan, seam][Math.floor(rand() * 4)],
      u,
      v,
      range(0.085, 0.14),
      0.54,
      -0.48,
      range(-1, 1),
      1.2,
      0,
      range(-0.3, 0.3),
    );
  }
  return { vertices: new Float32Array(raw), parts, fragments };
}

function buildCrystalRenderer(gl, program, attach, { vertices, parts, fragments }) {
  const { canvas } = gl;
  const { sin, cos } = Math;
  const meshBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, meshBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  const attrs = [
    ['pos', 3, 0],
    ['norm', 3, 3],
    ['info', 4, 6],
    ['coord', 2, 10],
  ].map(([name, size, offset]) => [gl.getAttribLocation(program, name), size, offset * 4]);
  const [rot, center, scale, time, mouse, mineral] = ['rot', 'center', 'scale', 't', 'mouse', 'mineral'].map((k) =>
    gl.getUniformLocation(program, k),
  );
  const palette = gl.getUniformLocation(program, 'finish');
  const colors = gl.getUniformLocation(program, 'colors[0]');
  // Resolve subpixel highlights before the browser scales the canvas into the panels.
  const resolve = gl.createProgram();
  attach(
    gl.VERTEX_SHADER,
    `attribute vec2 p;varying vec2 uv;
    void main(){uv=p*.5+.5;gl_Position=vec4(p,0.,1.);}`,
    resolve,
  );
  attach(
    gl.FRAGMENT_SHADER,
    `precision highp float;varying vec2 uv;
    uniform sampler2D frame;uniform vec2 stepUV;
    void main(){
      vec2 u=stepUV*vec2(.79,.34),v=stepUV*vec2(-.34,.79);
      vec4 c=(texture2D(frame,uv+u)+texture2D(frame,uv-u)+texture2D(frame,uv+v)+texture2D(frame,uv-v))*.25;
      gl_FragColor=vec4(c.rgb*.58+vec3(.025,.030,.055),1.);
    }`,
    resolve,
  );
  gl.linkProgram(resolve);
  if (!gl.getProgramParameter(resolve, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(resolve));
  const coord = gl.getAttribLocation(resolve, 'p'),
    stepUV = gl.getUniformLocation(resolve, 'stepUV');
  const triangle = gl.createBuffer(),
    frame = gl.createTexture();
  gl.bindBuffer(gl.ARRAY_BUFFER, triangle);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.bindTexture(gl.TEXTURE_2D, frame);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const target = gl.createFramebuffer(),
    depth = gl.createRenderbuffer();
  const samples = gl.blitFramebuffer ? Math.min(4, gl.getParameter(gl.MAX_SAMPLES)) : 0;
  const color = samples ? gl.createRenderbuffer() : null;
  const resolved = samples ? gl.createFramebuffer() : target;
  let fw = 0,
    fh = 0;
  function resize(w, h) {
    fw = w;
    fh = h;
    gl.bindTexture(gl.TEXTURE_2D, frame);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, resolved);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, frame, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    if (samples) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, color);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    }
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    if (samples) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT16, w, h);
    else gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('Bismuth framebuffer');
  }
  function paint(host, box) {
    const { clock, x, y, density } = bismuth;
    const ratio = host.width / host.height,
      fit = Math.sqrt(ratio / 2);
    const cx = host.left + host.width / 2 - box.left - box.width / 2;
    const cy = host.top + host.height / 2 - box.top - box.height / 2;
    const w = box.width + 18,
      h = box.height + 10;
    const width = Math.min(4096, canvas.width * 2),
      height = canvas.height * 2;
    if (width !== fw || height !== fh) resize(width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.useProgram(program);
    gl.enable(gl.DEPTH_TEST);
    gl.bindBuffer(gl.ARRAY_BUFFER, meshBuffer);
    for (const [id, size, offset] of attrs) {
      gl.enableVertexAttribArray(id);
      gl.vertexAttribPointer(id, size, gl.FLOAT, false, 48, offset);
    }
    gl.viewport(0, 0, fw, fh);
    // Only the space between crystals follows the shared panel tint.
    gl.clearColor(marbleTone[0] * 0.3, marbleTone[1] * 0.3, marbleTone[2] * 0.3, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform1f(time, clock);
    gl.uniform2f(mouse, x, y);
    gl.uniform1f(palette, bismuth.palette);
    gl.uniform3fv(colors, bismuth.colors);
    const separation = 0.5 + 0.5 * sin(clock * 0.36 - 0.7);
    function draw(o) {
      const t = clock * o.vel + o.offset,
        driftWeight = o.float;
      const split = o.drift * separation;
      const dx = fit * (0.034 * driftWeight * sin(t) + split * 0.037 - x * 0.016 * driftWeight);
      const dy = fit * (0.034 * driftWeight * cos(t * 0.81) + split * 0.038 - y * 0.018 * driftWeight);
      const u = cx + (o.u - 0.5) * host.width + dx * host.height;
      const v = cy + (o.v - 0.5 + dy) * host.height;
      const r = o.rad * fit * host.height;
      if (Math.abs(u) > w / 2 + r * 2.2 || Math.abs(v) > h / 2 + r * 2.2) return;
      gl.uniform2f(mineral, o.tint, o.light);
      gl.uniform3f(center, (2 * u) / w, (-2 * v) / h, -o.rad * 2);
      gl.uniform2f(scale, (2 * r) / w, (2 * r) / h);
      gl.uniform3f(
        rot,
        o.rx + 0.17 * driftWeight * sin(t * 0.72) - y * 0.19,
        o.ry + 0.23 * driftWeight * cos(t * 0.69) + x * 0.24,
        o.rz + 0.12 * driftWeight * sin(t * 0.69) + split * 0.21,
      );
      gl.drawArrays(gl.TRIANGLES, ...o.mesh);
    }
    for (let i = 0; i < Math.round(density * 0.21); i++) draw(parts[i]);
    for (let i = 0; i < Math.round(density * 0.98); i++) draw(fragments[i]);
    for (const [id] of attrs) gl.disableVertexAttribArray(id);
    if (samples) {
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resolved);
      gl.blitFramebuffer(0, 0, fw, fh, 0, 0, fw, fh, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.bindTexture(gl.TEXTURE_2D, frame);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(resolve);
    gl.uniform2f(stepUV, 1 / fw, 1 / fh);
    gl.bindBuffer(gl.ARRAY_BUFFER, triangle);
    gl.enableVertexAttribArray(coord);
    gl.vertexAttribPointer(coord, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disableVertexAttribArray(coord);
  }
  return {
    paint,
    dispose() {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.disable(gl.DEPTH_TEST);
      gl.deleteTexture(frame);
      gl.deleteRenderbuffer(depth);
      if (samples) {
        gl.deleteRenderbuffer(color);
        gl.deleteFramebuffer(resolved);
      }
      gl.deleteFramebuffer(target);
      gl.deleteBuffer(meshBuffer);
      gl.deleteBuffer(triangle);
      gl.deleteProgram(program);
      gl.deleteProgram(resolve);
    },
  };
}
