/*! liquid-glass 1.3.1 | MIT | github.com/millkivey/liquid-glass */

// src/optics.js
var profiles = {
  /** A quarter of a circle. Crisp, reads as a solid bead of glass. */
  round: (t) => Math.sqrt(1 - (1 - t) ** 2),
  /** A quarter of a squircle. Melts into the flat top with no visible seam. */
  soft: (t) => (1 - (1 - t) ** 4) ** 0.25,
  /** A drop of water: steep at the rim, then a long gentle dome. */
  drop: (t) => 0.55 * Math.sqrt(1 - (1 - t) ** 2) + 0.45 * Math.sin(t * Math.PI / 2),
  /**
   * A saucer: the rim stands a little higher than the middle. It slopes the other way, so it
   * bends light the other way. At the edge you see a strip of what lies around, stretched out.
   * The slope starts from nothing, is steepest half way and dies away again: so there is no seam.
   */
  lip: (t) => 1 + 0.15 * (1 + Math.cos(Math.PI * t))
};
function slopeAt(d, { bezel, depth, profile }) {
  if (d >= bezel) return 0;
  const h = profiles[profile] || profiles.soft;
  const e = 1e-3;
  const t = Math.min(1 - e, Math.max(e, d / bezel));
  return (h(t + e) - h(t - e)) / (2 * e) * (depth / bezel);
}
function bendAt(d, o) {
  if (d >= o.bezel) return 0;
  const h = profiles[o.profile] || profiles.soft;
  const a = Math.atan(slopeAt(d, o));
  const b = Math.asin(Math.sin(a) / o.ior);
  return (h(Math.max(0, d) / o.bezel) * o.depth + o.gap) * Math.tan(a - b);
}
function bendTable(o) {
  const n = Math.max(2, Math.ceil(o.bezel * 2) + 1);
  const table = new Float32Array(n), most = o.most || Infinity;
  let max = 0, out = 0;
  for (let i = 0; i < n; i++) {
    table[i] = Math.max(-most, Math.min(most, bendAt(i / 2, o)));
    max = Math.max(max, Math.abs(table[i]));
    out = Math.max(out, -table[i] - i / 2);
  }
  return { table, max, out, at: (d) => lerpTable(table, d * 2) };
}
function lerpTable(table, x) {
  if (x <= 0) return table[0];
  const i = Math.floor(x);
  if (i >= table.length - 1) return 0;
  return table[i] + (table[i + 1] - table[i]) * (x - i);
}

// src/field.js
function boxField(x, y, w, h, r, out) {
  const px2 = x - w / 2, py = y - h / 2;
  const qx = Math.abs(px2) - (w / 2 - r), qy = Math.abs(py) - (h / 2 - r);
  const sx = px2 < 0 ? 1 : -1, sy = py < 0 ? 1 : -1;
  if (qx > 0 && qy > 0) {
    const len = Math.hypot(qx, qy) || 1e-6;
    out.x = sx * qx / len;
    out.y = sy * qy / len;
    return r - len;
  }
  if (qx > qy) {
    out.x = sx;
    out.y = 0;
    return r - qx;
  }
  out.x = 0;
  out.y = sy;
  return r - qy;
}
var FAR = 1e12;
var HALF = 127.5;
function* outlineField(a, w, h) {
  const out = new Float32Array(w * h), near = new Int32Array(w * h).fill(-1), X = [], Y = [], nx = [], ny = [];
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    if (!x && !(y & 31)) yield;
    const v2 = a[i] - HALF, r = x < w - 1 ? a[i + 1] - HALF : v2, l = x ? a[i - 1] - HALF : v2, d = y < h - 1 ? a[i + w] - HALF : v2, u = y ? a[i - w] - HALF : v2, up = v2 > 0;
    const R = r > 0 !== up, L = l > 0 !== up, D = d > 0 !== up, U = u > 0 !== up;
    if (!R && !L && !D && !U) continue;
    const g = Math.hypot(r - l, d - u) || 1, gx = (r - l) / g, gy = (d - u) / g;
    const cross = (R || L) && (Math.abs(gx) >= Math.abs(gy) || !(D || U)) ? (R ? -v2 / (v2 - r) : v2 / (v2 - l)) * gx : (D ? -v2 / (v2 - d) : v2 / (v2 - u)) * gy;
    near[i] = X.length;
    X.push(x - cross * gx);
    Y.push(y - cross * gy);
    nx.push(gx);
    ny.push(gy);
  }
  const pass = (i, from, y) => {
    const o = near[from], m = near[i];
    if (o >= 0 && (m < 0 || Math.abs(Y[o] - y) < Math.abs(Y[m] - y))) near[i] = o;
  };
  for (let y = 1, i = w; y < h; y++) for (let x = 0; x < w; x++, i++) pass(i, i - w, y);
  yield;
  for (let y = h - 2; y >= 0; y--) for (let x = 0, i = y * w; x < w; x++, i++) pass(i, i + w, y);
  const f = new Float64Array(w), v = new Int32Array(w), z = new Float64Array(w + 1);
  for (let y = 0, i = 0; y < h; y++) {
    if (!(y & 15)) yield;
    let k = -1;
    for (let q = 0; q < w; q++) {
      const o = near[y * w + q];
      if (o < 0) continue;
      const x = X[o], e = (Y[o] - y) ** 2;
      let s = -FAR, worse = false;
      while (k >= 0) {
        const p = X[v[k]], gap = x - p;
        if (gap < 1e-3) {
          if (e >= f[k]) {
            worse = true;
            break;
          }
          k--;
          continue;
        }
        s = (e + x * x - f[k] - p * p) / (2 * gap);
        if (s > z[k]) break;
        k--;
      }
      if (!worse) {
        v[++k] = o;
        f[k] = e;
        z[k] = k ? s : -FAR;
        z[k + 1] = FAR;
      }
    }
    for (let q = 0, j = 0; q < w; q++, i++) {
      const up = a[i] > HALF ? 1 : -1;
      if (k < 0) {
        out[i] = up * (w + h);
        continue;
      }
      while (z[j + 1] < q) j++;
      const o = v[j], dx = q - X[o], dy = y - Y[o], far = Math.sqrt(dx * dx + dy * dy), t = Math.min(1, far / 2);
      out[i] = (dx * nx[o] + dy * ny[o]) * (1 - t) + up * far * t;
    }
  }
  return out;
}
function* smooth(src, w, h, radius) {
  const a = new Float32Array(src), b = new Float32Array(src.length);
  for (let pass = 0; pass < 3; pass++) {
    across(a, b, w, h, radius);
    yield;
    down(b, a, w, h, radius);
    yield;
  }
  return a;
}
function across(src, dst, w, h, radius) {
  const r = Math.floor(radius), part2 = radius - r, k = 1 / (2 * radius + 1), end = w - 1;
  for (let at = 0; at < w * h; at += w) {
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += src[at + Math.min(end, Math.max(0, i))];
    for (let i = 0; i < w; i++) {
      const next = src[at + Math.min(end, i + r + 1)];
      dst[at + i] = (sum + part2 * (next + src[at + Math.max(0, i - r - 1)])) * k;
      sum += next - src[at + Math.max(0, i - r)];
    }
  }
}
function down(src, dst, w, h, radius) {
  const r = Math.floor(radius), part2 = radius - r, k = 1 / (2 * radius + 1), row = (y) => Math.min(h - 1, Math.max(0, y)) * w, sum = new Float64Array(w);
  for (let i = -r; i <= r; i++) for (let x = 0, at = row(i); x < w; x++) sum[x] += src[at + x];
  for (let y = 0; y < h; y++) {
    const at = y * w, next = row(y + r + 1), before = row(y - r - 1), last2 = row(y - r);
    for (let x = 0; x < w; x++) {
      const n = src[next + x];
      dst[at + x] = (sum[x] + part2 * (n + src[before + x])) * k;
      sum[x] += n - src[last2 + x];
    }
  }
}

// src/paint.js
function canvas(w, h) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}
var pen = (c) => c.getContext("2d", { willReadFrequently: true });
var shelf = /* @__PURE__ */ new Map();
function once(key, make2) {
  key = key.join();
  const kept = shelf.get(key) || make2();
  shelf.delete(key);
  shelf.set(key, kept);
  if (shelf.size > 80) shelf.delete(shelf.keys().next().value);
  return kept;
}
function tileOf(w, h, r, edge) {
  const c = Math.ceil(Math.max(r, edge)) + 1;
  const cx = Math.min(c, Math.floor(w / 2)), cy = Math.min(c, Math.floor(h / 2));
  return { cx, cy, w: w > 2 * cx ? 2 * cx + 1 : w, h: h > 2 * cy ? 2 * cy + 1 : h };
}
function walkBox(w, h, r, edge, [x0, X, W], [y0, Y, H], fn) {
  const r2 = Math.min(Math.max(r, edge), w / 2, h / 2), c = Math.max(r, edge), n = { x: 0, y: 0 }, q = { x: 0, y: 0, round: 0 };
  for (let j = 0; j < H; j++) {
    const y = y0 + (j + 0.5) * Y / H, flat = y > edge && y < h - edge;
    for (let i = 0; i < W; i++) {
      const x = x0 + (i + 0.5) * X / W;
      if (flat && x > c && x < w - c) {
        i = Math.max(i, Math.floor((w - c - x0) * W / X) - 1);
        continue;
      }
      const e = boxField(x, y, w, h, r2, q), d = r2 > r ? boxField(x, y, w, h, r, n) : e;
      if (d >= edge) continue;
      q.round = q.x && q.y ? r2 - e : 1e9;
      fn(j * W + i, d, q);
    }
  }
}
var grain = (x, y) => {
  const v = 52.9829189 * ((0.06711056 * x + 583715e-8 * y) % 1);
  return v - Math.floor(v);
};
function bendImage(W, H, max, walk) {
  const c = canvas(W, H), x = pen(c);
  x.fillStyle = "rgb(128,128,0)";
  x.fillRect(0, 0, W, H);
  const img = x.getImageData(0, 0, W, H), p = img.data;
  walk((i, bx, by, cover = 1, near = 0) => {
    const g = grain(i % W, i / W | 0), q = grain(i % W + 47, (i / W | 0) + 17);
    p[i * 4] = Math.floor(127.5 + 127.5 * bx / max + g);
    p[i * 4 + 1] = Math.floor(127.5 + 127.5 * by / max + q);
    if (near) p[i * 4 + 2] = Math.round(255 * near);
    if (cover < 1) p[i * 4 + 3] = Math.round(255 * cover);
  });
  x.putImageData(img, 0, 0);
  return { parts: [{ x: ALL, y: ALL, url: c.toDataURL() }], scale: 2 * max };
}
var ALL = 0;
var START = 1;
var MID = 2;
var END = 3;
var MIDDLE = { x: MID, y: MID };
var spanOf = (part2, size, c, m) => part2 === START ? [-m, c + m] : part2 === MID ? [c - 1, Math.max(0, size - 2 * c + 2)] : part2 === END ? [size - c, c + m] : [-m, size + m * 2];
var SMALL = 16e3;
function cutOf(w, h, r, edge, k) {
  const c = Math.ceil(Math.max(r, edge)) + 1, long = [w, h].map((v) => v > 2 * c + 8);
  return w * h * k * k > SMALL && (long[0] || long[1]) ? { c, long } : null;
}
var sizeOf = (w, h, cut2) => [(cut2 == null ? void 0 : cut2.long[0]) ? "long" : w, (cut2 == null ? void 0 : cut2.long[1]) ? "long" : h];
function drawMap(cut2, w, h, r, edge, k, m, max, at, cover = () => 1, near = () => 0) {
  const { c = 0, long = [] } = cut2 || {}, v = { x: 0, y: 0 }, parts = [];
  const span = (part2, size) => {
    const [from, size2] = spanOf(part2, size, c, m);
    return [from, size2, part2 === MID ? 1 : Math.max(1, Math.round(size2 * k))];
  };
  for (const y of long[1] ? [MID, START, END] : [ALL]) for (const x of long[0] ? [MID, START, END] : [ALL]) {
    if (x === MID && y === MID) continue;
    const across2 = span(x, w), down2 = span(y, h);
    parts.push({ x, y, url: bendImage(across2[2], down2[2], max, (put) => walkBox(w, h, r, edge, across2, down2, (i, d, q) => {
      at(d, q, v);
      put(i, v.x, v.y, cover(d), near(d));
    })).parts[0].url });
  }
  parts.sort((a, b) => (b.x === MID || b.y === MID) - (a.x === MID || a.y === MID));
  return { m, parts, c, flat: long[0] && long[1], scale: 2 * max };
}
var fine = (w, h, dpr2) => w * h * dpr2 * dpr2 < 4e5 ? dpr2 : 1;
var ZOOMED = 0.5;
function boxBend(w, h, r, o, dpr2 = 1, m = 0, light = false, aside = 0) {
  const pull = 1 - 1 / (o.zoom || 1), k = light && pull ? ZOOMED : fine(w, h, dpr2), cut2 = light && !pull ? cutOf(w, h, r, o.bezel, k) : null;
  return once(["bend", ...sizeOf(w, h, cut2), r, k, m, light, aside, o.bezel, o.depth, o.gap, o.ior, o.profile, o.most, o.near, pull], () => {
    const bend = bendTable(o), max = Math.hypot(bend.max, 2 * aside) + Math.abs(pull) * (Math.max(w, h) / 2 + m) || 1, band = bandOf(w, h, o);
    const shaped = !!(light && m), cover = shaped ? (d) => Math.max(0, Math.min(1, d * k + 0.5)) : void 0, made3 = { m, shaped, out: bend.out };
    const near = o.near && ((d) => {
      const t = Math.max(0, Math.min(1, (1 - d / o.bezel) / 0.35));
      return t * t * (3 - 2 * t);
    });
    if (!pull) return { ...made3, ...drawMap(cut2, w, h, r, o.bezel, k, m, max, (d, q, v) => {
      const s = bend.at(d), t = aside && aside * fade(d, band) * Math.max(-2, Math.min(2, 1 - s / q.round));
      v.x = q.x * s + q.y * t;
      v.y = q.y * s - q.x * t;
    }, cover, near || void 0) };
    const W = Math.round((w + m * 2) * k), H = Math.round((h + m * 2) * k), px2 = (i) => w / 2 + m - (i % W + 0.5) / k, py = (i) => h / 2 + m - ((i / W | 0) + 0.5) / k;
    return { ...made3, ...bendImage(W, H, max, (put) => {
      for (let i = 0; i < W * H; i++) put(i, px2(i) * pull, py(i) * pull);
      walkBox(w, h, r, o.bezel, [-m, w + m * 2, W], [-m, h + m * 2, H], (i, d, q) => {
        const s = bend.at(d);
        put(i, q.x * s + px2(i) * pull, q.y * s + py(i) * pull, cover == null ? void 0 : cover(d));
      });
    }) };
  });
}
var fade = (d, band) => {
  const t = Math.max(0, Math.min(1, (d / band - 0.68) / 0.32));
  return 1 - t * t * (3 - 2 * t);
};
var bandOf = (w, h, o) => Math.min(o.bezel * 0.5, w / 2, h / 2);
function boxTurn(w, h, r, o, dpr2 = 1, m = 0, light = false) {
  const b = bandOf(w, h, o), k = light ? 1 : fine(w, h, dpr2), cut2 = light ? cutOf(w, h, r, b, k) : null;
  return once(["turn", ...sizeOf(w, h, cut2), r, k, m, b], () => drawMap(cut2, w, h, r, b, k, m, 1, (d, q, v) => {
    const s = fade(d, b);
    v.x = q.y * s;
    v.y = -q.x * s;
  }));
}
function boxTwins(w, h, r, o, dpr2, m, light) {
  return { ...boxBend(w, h, r, o, dpr2, m, light, -o.rainbow), blue: boxBend(w, h, r, o, dpr2, m, light, o.rainbow) };
}
function slopeOf(f, W, H, i, n) {
  const x = i % W, y = i / W | 0;
  const gx = f[x < W - 1 ? i + 1 : i] - f[x ? i - 1 : i], gy = f[y < H - 1 ? i + W : i] - f[y ? i - W : i], len = Math.hypot(gx, gy);
  n.x = len > 1e-4 ? gx / len : 0;
  n.y = len > 1e-4 ? gy / len : 0;
  return len;
}
function fieldBend(d, soft2, W, H, k, o) {
  const bend = bendTable(o), n = { x: 0, y: 0 }, full = 2 / k;
  return { m: 0, ...bendImage(W, H, bend.max || 1, (put) => {
    for (let i = 0; i < d.length; i++) {
      if (d[i] <= 0) continue;
      const flat = Math.min(1, slopeOf(soft2, W, H, i, n) / full), v = bend.at(d[i]) * flat;
      put(i, n.x * v, n.y * v);
    }
  }) };
}
function fieldTurn(d, soft2, W, H, k, band) {
  const n = { x: 0, y: 0 };
  return { m: 0, ...bendImage(W, H, 1, (put) => {
    for (let i = 0; i < d.length; i++) {
      if (d[i] <= 0 || d[i] >= band) continue;
      slopeOf(soft2, W, H, i, n);
      const v = fade(d[i], band);
      put(i, n.y * v, -n.x * v);
    }
  }) };
}
function fieldLight(x, d, soft2, alpha, W, H, k, o) {
  const img = x.createImageData(W, H), p = img.data, n = { x: 0, y: 0 }, full = 2 / k;
  for (let i = 0; i < d.length; i++) {
    if (!alpha[i]) continue;
    const flat = Math.min(1, slopeOf(soft2, W, H, i, n) / full), at = Math.max(0.4, d[i]);
    putLight(p, i, beadAt(d[i], n.x, n.y, slopeAt(at, o) * flat, o), 0.5 * o.shade * Math.exp(-((d[i] / 0.8) ** 2)) + 0.32 * o.shade * Math.exp(-d[i] / (o.bezel * 0.3)));
    p[i * 4 + 3] = p[i * 4 + 3] * alpha[i] / 255;
  }
  x.putImageData(img, 0, 0);
}
function beadAt(d, nx, ny, slope, o) {
  if (d < -0.5) return 0;
  const a = o.light * Math.PI / 180, facing = ny * Math.cos(a) - nx * Math.sin(a);
  const lit = Math.max(0, facing), far = Math.max(0, -facing), cover = Math.min(1, d + 0.5);
  const line = Math.exp(-(((d / o.rim - 0.6) / 0.62) ** 2)) * (0.1 + 0.9 * lit ** 2.4 + 0.66 * far ** 2.6);
  const hx = 0.8192, hz = 1.5736, hl = Math.hypot(hx, hz), len = Math.hypot(slope, 1);
  const shine = (f, p) => Math.max(0, (slope * f * hx + hz) / (len * hl)) ** p - (hz / hl) ** p;
  const soft2 = d < o.bezel ? 0.4 * Math.max(0, shine(facing, 26)) + 0.22 * Math.max(0, shine(-facing, 34)) : 0;
  return Math.min(1, (line + soft2) * o.shine * cover);
}
function lightAt(d, nx, ny, o) {
  if (d < -0.5) return 0;
  const a = o.light * Math.PI / 180, f = ny * Math.cos(a) - nx * Math.sin(a), e = d / (o.scale || 1);
  const lit = (f > 0 ? 1 : o.back) * Math.abs(f) ** 1.6, cover = Math.min(1, d + 0.5);
  const line = Math.min(1, o.shine) * Math.exp(-(((e / o.rim - 0.75) / 0.62) ** 2)) * (o.side + (1 - o.side) * lit);
  const glow2 = Math.min(1, o.glow) * Math.exp(-((Math.max(0, e - 0.8) / 2.8) ** 2)) * lit;
  return (line + glow2 - line * glow2) * cover;
}
var shadeAt = (d, o) => o.shade * Math.exp(-(((d + 0.2) / 0.55) ** 2));
function putLight(p, i, white, black) {
  const a = white + black * (1 - white), v = a > 1e-4 ? Math.round(255 * white / a) : 255;
  p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = v;
  p[i * 4 + 3] = Math.round(a * 255);
}
var HAIR = 1;
var EDGE = 9;
function boxLight(w, h, r, o, dpr2, whole = false) {
  const edge = EDGE * Math.max(1, o.scale || 1), t = whole ? { w, h, cx: 0, cy: 0 } : tileOf(w, h, r, edge);
  return once(["light", t.w, t.h, r, dpr2, whole, o.light, o.shine, o.glow, o.rim, o.shade, o.back, o.side, o.scale], () => {
    const c = canvas(Math.round((t.w + HAIR * 2) * dpr2), Math.round((t.h + HAIR * 2) * dpr2)), x = pen(c), img = x.createImageData(c.width, c.height);
    walkBox(t.w, t.h, r, edge, [-HAIR, t.w + HAIR * 2, c.width], [-HAIR, t.h + HAIR * 2, c.height], (i, d, q) => putLight(img.data, i, lightAt(d, q.x, q.y, o), shadeAt(d, o)));
    x.putImageData(img, 0, 0);
    return { url: c.toDataURL(), cx: t.cx + HAIR, cy: t.cy + HAIR, out: HAIR, dpr: dpr2, whole };
  });
}

// src/base.js
function engineOf() {
  if (typeof navigator === "undefined" || typeof CSS === "undefined") return "none";
  return /Chrom(e|ium)\//.test(navigator.userAgent) && CSS.supports("backdrop-filter", "url(#a)") ? "live" : "copy";
}
var config = { engine: engineOf(), source: null, speed: 1 };
var numeric = ["bezel", "depth", "gap", "ior", "blur", "saturate", "rainbow", "light", "shine", "glow", "rim", "scale", "shade", "back", "side", "radius", "amount", "zoom", "bright", "round", "grow", "wide", "rush", "glint", "speed", "stretch", "bar", "smear", "veil", "frost"];
function cssOptions(el, prefix = "--glass-") {
  const cs = getComputedStyle(el), out = {};
  for (const k of numeric) {
    const v = parseFloat(cs.getPropertyValue(prefix + k));
    if (!Number.isNaN(v)) out[k] = v;
  }
  const p = cs.getPropertyValue(prefix + "profile").trim();
  if (p) out.profile = p;
  return out;
}
var make = (cls, parent, tag = "lg-layer") => {
  const el = document.createElement(tag);
  el.className = cls;
  return parent ? parent.appendChild(el) : el;
};
function radiusOf(el, w, h) {
  const v = getComputedStyle(el).borderTopLeftRadius, n = parseFloat(v) || 0;
  return Math.min(v.includes("%") ? n / 100 * Math.min(w, h) : n, w / 2, h / 2);
}
function rgba(colour) {
  const m = /rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+))?/.exec(colour || "");
  return m ? [+m[1], +m[2], +m[3], m[4] === void 0 ? 1 : +m[4]] : [0, 0, 0, 0];
}
var isDark = (colour) => {
  const [r, g, b] = rgba(colour);
  return (0.3 * r + 0.59 * g + 0.11 * b) / 255 < 0.55;
};
var visible = (blur) => blur * (window.devicePixelRatio || 1) < 0.7 ? 0 : blur;
function filterCss(o, url) {
  return `${o.blur > 0 ? `blur(${o.blur}px) ` : ""}${url ? url + " " : ""}saturate(${o.saturate})${(o.bright ?? 1) !== 1 ? ` brightness(${o.bright})` : ""}`;
}
function setBackdrop(el, value) {
  el.style.webkitBackdropFilter = value;
  el.style.backdropFilter = value;
}
function setLight(el, t) {
  el.style.inset = -t.out + "px";
  if (t.whole) {
    el.style.borderWidth = 0;
    el.style.background = `url(${t.url}) 0 0/100% 100% no-repeat`;
    return;
  }
  el.style.borderWidth = `${t.cy}px ${t.cx}px`;
  el.style.borderImage = `url(${t.url}) ${t.cy * t.dpr} ${t.cx * t.dpr} fill / ${t.cy}px ${t.cx}px / 0 stretch`;
}
function sourceOf(el, own) {
  var _a;
  const s = own || (((_a = el.closest("[data-glass-source]")) == null ? void 0 : _a.dataset.glassSource) ?? config.source);
  if (typeof s !== "string") return s || null;
  for (let p = s && el.parentElement; p; p = p.parentElement) {
    const found = [...p.querySelectorAll(s)].find((e) => !isOurs(e));
    if (found) return found;
  }
  return s && [...document.querySelectorAll(s)].find((e) => !isOurs(e)) || null;
}
var panes = /* @__PURE__ */ new WeakMap();
function paneUnder(el) {
  for (let p = el.parentElement; p; p = p.parentElement) if (panes.has(p)) return panes.get(p);
  return null;
}
function rectIn(host, item) {
  const a = host.getBoundingClientRect(), b = item.getBoundingClientRect(), k = a.width / host.offsetWidth || 1;
  return { x: (b.left - a.left) / k - host.clientLeft, y: (b.top - a.top) / k - host.clientTop, w: b.width / k, h: b.height / k };
}
var isOurs = (el) => {
  var _a;
  return !!((_a = el.closest) == null ? void 0 : _a.call(el, "lg-layer"));
};
var themed = /* @__PURE__ */ new Set();
var watching = false;
function onTheme(fn) {
  var _a, _b;
  themed.add(fn);
  if (!watching) {
    watching = true;
    const all3 = () => requestAnimationFrame(() => themed.forEach((f) => f()));
    (_b = (_a = matchMedia("(prefers-color-scheme: dark)")).addEventListener) == null ? void 0 : _b.call(_a, "change", all3);
    new MutationObserver(all3).observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-mode", "data-color-scheme"] });
  }
  return () => themed.delete(fn);
}
var clean = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== void 0));
function nudge(el) {
  const cs = getComputedStyle(el), t = (cs.translate || "none") === "none" ? ["0px"] : cs.translate.split(" "), k = (cs.scale || "none") === "none" ? [1] : cs.scale.split(" ");
  el.dataset.lgBusy = "";
  return {
    put(x, y, sx, sy) {
      el.style.translate = `calc(${t[0]} + ${x.toFixed(2)}px) calc(${t[1] || "0px"} + ${y.toFixed(2)}px)`;
      el.style.scale = `${(k[0] * sx).toFixed(4)} ${((k[1] || k[0]) * sy).toFixed(4)}`;
    },
    end() {
      el.style.translate = el.style.scale = "";
      delete el.dataset.lgBusy;
    }
  };
}
var listener = (off) => (t, n, f, o) => {
  t.addEventListener(n, f, o);
  off.push(() => t.removeEventListener(n, f, o));
};
function onSet(el, prop, fn) {
  const own = Object.getOwnPropertyDescriptor(el, prop), d = own || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), prop);
  if (!(d == null ? void 0 : d.set)) return () => {
  };
  Object.defineProperty(el, prop, { configurable: true, enumerable: d.enumerable, get() {
    return d.get.call(this);
  }, set(v) {
    d.set.call(this, v);
    fn();
  } });
  return () => {
    if (own) Object.defineProperty(el, prop, own);
    else delete el[prop];
  };
}
var setValue = (input, v) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, v);
function keepStyle(el, names) {
  const was = names.map((n) => [n, el.style.getPropertyValue(n)]);
  return () => {
    for (const [n, v] of was) if (v) el.style.setProperty(n, v);
    else el.style.removeProperty(n);
    for (const a of ["style", "class"]) if (el.getAttribute(a) === "") el.removeAttribute(a);
  };
}

// src/lens.js
var NS = "http://www.w3.org/2000/svg";
var store;
var count = 0;
function node(tag, attrs, parent) {
  const el = document.createElementNS(NS, tag);
  for (const k in attrs) el.setAttribute(k, attrs[k]);
  return parent ? parent.appendChild(el) : el;
}
function shelf2() {
  if (store && store.isConnected) return store;
  store = node("svg", { width: 0, height: 0, "aria-hidden": "true", class: "lg-store" });
  store.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
  return document.body.appendChild(store);
}
var PRISM = [[-1, 1, 0, 0], [0, 0, 1, 0], [1, 0, 0, 1]];
var nextId = () => "lg-" + ++count;
function pictures(m, result, kids) {
  const names = m.parts.length > 1 ? m.parts.map((p, i) => result + i) : [result], list = [];
  if (m.flat) {
    list.push([m, MIDDLE, node("feFlood", { "flood-color": "rgb(128,128,0)", result: result + "-" }, kids)]);
    names.unshift(result + "-");
  }
  m.parts.forEach((p, i) => list.push([m, p, node("feImage", { href: p.url, preserveAspectRatio: "none", result: names[i + !!m.flat] }, kids)]));
  if (names.length > 1) {
    const all3 = node("feMerge", { result }, kids);
    for (const n of names) node("feMergeNode", { in: n }, all3);
  }
  return list;
}
var Lens = class {
  constructor() {
    this.id = nextId();
    this.url = `url(#${this.id})`;
    this.boxed = config.engine === "copy";
    this.bends = [];
    this.taps = [];
    this.last = [];
    this.el = node("filter", {
      id: this.id,
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      filterUnits: this.boxed ? "objectBoundingBox" : "userSpaceOnUse",
      primitiveUnits: "userSpaceOnUse",
      "color-interpolation-filters": "sRGB"
    }, shelf2());
  }
  /** A pane rarely ends exactly between two pixels, and Chromium draws the last ones as well. With a hole in it nothing may be left there. */
  size(w, h) {
    this.w = w;
    this.h = h;
    if (!this.boxed) {
      const more = this.gap ? 1 : 0;
      this.el.setAttribute("width", w + more);
      this.el.setAttribute("height", h + more);
    }
  }
  /**
   * map: { parts, scale, m }, box: w x h in CSS px, `pad` px of extra room on every side.
   * `turn`, a second map, says which way the rim runs; with it the colours part. Or the map brings its twin,
   * map.blue, and the colours are parted already.
   * `blur` puts the frost inside the filter. Safari misplaces url() when it comes after
   * a blur() in the same list, so copies are blurred here and only live glass uses blur().
   * `melt` is a last blur that hides the single pixels; glass that magnifies needs a little more.
   */
  set(map, w, h, { turn = null, pad = 0, blur = null, melt = 0.4, on = null } = {}) {
    this.map = map;
    this.turned = turn;
    this.pad = pad;
    this.on = on;
    this.pictures = [];
    this.gap = null;
    this.size(w + pad * 2, h + pad * 2);
    if (on) this.over(on, w, h);
    const kids = document.createDocumentFragment();
    const picture = (m, result) => this.pictures.push(...pictures(m, result, kids));
    const push = (from, by, result) => node("feDisplacementMap", { in: from, in2: by, xChannelSelector: "R", yChannelSelector: "G", result }, kids);
    const only2 = (from, r, g, b, result) => node("feColorMatrix", { in: from, type: "matrix", values: `${r} 0 0 0 0 0 ${g} 0 0 0 0 0 ${b} 0 0 0 0 0 1 0`, result }, kids);
    const add = (a, b, result) => node("feComposite", { in: a, in2: b, operator: "arithmetic", k1: 0, k2: 1, k3: 1, k4: 0, result }, kids);
    picture(map, "map");
    if (turn) picture(turn, "turn");
    else if (map.blue) picture(map.blue, "blue");
    this.fog = blur === null ? null : node("feGaussianBlur", { in: "SourceGraphic", stdDeviation: blur, result: "page" }, kids);
    const page = this.fog ? "page" : "SourceGraphic";
    this.bends = [push(page, "map", "bent")];
    this.taps = [];
    if (turn) {
      PRISM.forEach(([at, ...rgb], i) => {
        if (at) this.taps.push([at, push("bent", "turn", "t" + i)]);
        only2(at ? "t" + i : "bent", ...rgb, "c" + i);
        if (i) add(i > 1 ? "s1" : "c0", "c" + i, "s" + i);
      });
    } else if (map.blue) {
      this.bends.push(push(page, "blue", "bent2"));
      only2("bent", 1, 0.5, 0, "c0");
      only2("bent2", 0, 0.5, 1, "c1");
      add("c0", "c1", "s1");
    }
    this.last = this.boxed ? [node("feGaussianBlur", { stdDeviation: melt }, kids)] : ["across", "down"].map(() => node("feGaussianBlur", {}, kids));
    this.melt(melt);
    if (map.shaped) node("feComposite", { in2: "map", operator: "in" }, kids);
    kids.lastChild.setAttribute("result", "glass");
    this.lay(w, h);
    this.el.replaceChildren(kids);
    this.strength(1);
    this.part(0);
  }
  /** The filter sits on something that lies at `on` under the glass, and covers all of the glass, not just that. */
  over(on, w, h) {
    const a = { filterUnits: "objectBoundingBox", x: -on.x / on.w, y: -on.y / on.h, width: w / on.w, height: h / on.h };
    for (const k in a) this.el.setAttribute(k, a[k]);
  }
  /** Puts the maps, or the parts they are cut into, where they belong. */
  lay(w, h) {
    const { pad, on } = this;
    for (const [m, p, el] of this.pictures) {
      const [x, W] = spanOf(p.x, w, m.c, m.m), [y, H] = spanOf(p.y, h, m.c, m.m), a = { x: pad + x - ((on == null ? void 0 : on.x) || 0), y: pad + y - ((on == null ? void 0 : on.y) || 0), width: W, height: H };
      for (const k in a) el.setAttribute(k, a[k]);
    }
  }
  /**
   * Leaves a hole in the glass, where the page is seen as it is. A hole cut with CSS would do, if Chromium did not
   * forget it as soon as one of the parents has round corners and hides what sticks out of them.
   * map: one that ends where its glass does, made for w x h. rect: where in this glass that lies now, null for no hole.
   * k: how far the hole is open, 0..1.
   */
  hole(map, w, h, rect, k) {
    var _a;
    if (!this.gap || !rect || this.gap.map !== map) {
      (_a = this.gap) == null ? void 0 : _a.nodes.forEach((e) => e.remove());
      this.gap = null;
      if (!rect || !this.pictures) {
        if (this.pictures) this.size(this.w, this.h);
        return;
      }
      const kids = document.createDocumentFragment(), list = pictures(map, "hole", kids), open3 = node("feColorMatrix", { in: "hole", result: "open" }, kids);
      node("feComposite", { in: "glass", in2: "open", operator: "out" }, kids);
      this.gap = { map, list, open: open3, nodes: [...kids.children] };
      this.el.append(kids);
      this.size(this.w, this.h);
    }
    if (this.gap.k !== k) {
      this.gap.k = k;
      this.gap.open.setAttribute("values", `0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 ${k.toFixed(3)} 0`);
    }
    const kx = rect.w / w, ky = rect.h / h;
    for (const [m, p, el] of this.gap.list) {
      const [x, W] = spanOf(p.x, w, m.c, m.m), [y, H] = spanOf(p.y, h, m.c, m.m), a = { x: this.pad + rect.x + x * kx, y: this.pad + rect.y + y * ky, width: W * kx, height: H * ky };
      for (const k2 in a) el.setAttribute(k2, a[k2].toFixed(3));
    }
  }
  /** Fits the maps it already has to another size. */
  stretch(w, h) {
    if (!this.pictures) return;
    this.size(w + this.pad * 2, h + this.pad * 2);
    this.lay(w, h);
  }
  /** 0 = flat window, 1 = the full bend. Cheap: no map is redrawn. */
  strength(k) {
    for (const e of this.bends) e.setAttribute("scale", (this.map.scale * k).toFixed(2));
  }
  /** How far the colours part along the rim, px to each side. Just as cheap. */
  part(px2) {
    for (const [at, el] of this.taps) el.setAttribute("scale", (2 * px2 * at).toFixed(2));
  }
  frost(blur) {
    var _a;
    (_a = this.fog) == null ? void 0 : _a.setAttribute("stdDeviation", blur);
  }
  melt(blur) {
    this.last.forEach((e, i) => e.setAttribute("stdDeviation", this.boxed ? blur : i ? `0 ${blur}` : `${blur} 0`));
  }
  destroy() {
    this.el.remove();
  }
};

// src/print.js
var SPILL = 60;
var glass = (scale, most) => ({ bezel: Math.min(10.5 * scale, most), depth: 4 * scale, gap: 23.5 * scale, ior: 1.5, profile: "round", most: 13 * scale, near: true });
var INSET = 0.3;
var PART = 0.2;
var ALONG = 1.4;
var SOFT = 0.3;
var READINGS = [[-0.85, 0.6, 0, 0], [-0.3, 0.4, 0.5, 0], [0.3, 0, 0.5, 0.4], [0.85, 0, 0, 0.6]];
var PLENTY = 0.6;
var ONCE = [[0, 1, 1, 1]];
var safari = () => typeof GestureEvent !== "undefined";
var FINE = 2;
var NEGATIVE = "-1 0 0 0 1 0 -1 0 0 1 0 0 -1 0 1 0 0 0 1 0";
var only = (blue) => `0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 ${blue}`;
var Print = class {
  /**
   * For a drop of W x H with round corners R. `night`: the bar is dark.
   * In Chromium the filter sits on the print, which stays where it is, and what moves over it are the maps. Elsewhere it
   * sits on a window as large as the drop, which moves, and the print is kept in its place behind that. That window is
   * laid out smaller, `size` times, and drawn larger again: so it has fewer pixels.
   */
  constructor({ W, H, R, z = 1 }, scale, night) {
    const dpr2 = window.devicePixelRatio || 1;
    this.window = config.engine === "copy";
    const k = this.small = this.window ? Math.min(1, FINE / dpr2 / z) : 1;
    W *= k;
    H *= k;
    R *= k;
    scale *= k;
    const inset = INSET * scale, size = this.size = { W: W - inset * 2, H: H - inset * 2, inset }, o = glass(scale, Math.min(size.W, size.H) / 2);
    const id = nextId(), kids = document.createDocumentFragment(), set = (tag, a) => node(tag, a, kids), matrix = (from, values, result) => set("feColorMatrix", { in: from, values, result });
    const mix2 = (a, operator, b, result) => set("feComposite", { in: a, in2: b, operator, result, ...operator === "arithmetic" && { k1: 0, k2: 1, k3: 1, k4: 0 } });
    this.url = `url(#${id})`;
    this.pictures = [];
    this.rim = o.bezel + inset;
    const readings = this.window && safari() ? ONCE : READINGS, split = readings.length > 1;
    this.el = node("filter", { id, x: 0, y: 0, width: 1, height: 1, filterUnits: "objectBoundingBox", primitiveUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" }, shelf2());
    if (split) {
      if (!night) matrix("SourceGraphic", NEGATIVE, "negative");
      set("feFlood", { "flood-color": "#000", result: "black" });
      mix2(night ? "SourceGraphic" : "negative", "over", "black", "print");
    }
    this.bends = readings.map(([at, ...rgb], i) => {
      const map = boxBend(size.W, size.H, Math.max(0, R - inset), o, 1 / k, 2, true, at * ALONG * scale);
      this.pictures.push(...pictures(map, "map" + i, kids));
      const el = set("feDisplacementMap", { in: split ? "print" : "SourceGraphic", in2: "map" + i, xChannelSelector: "R", yChannelSelector: "G", result: "b" + i });
      if (split) {
        matrix("b" + i, rgb.map((v, c) => [0, 1, 2, 3, 4].map((n) => n === c ? +(v / PLENTY).toFixed(4) : 0).join(" ")).join(" ") + ` 0 0 0 0 ${PLENTY}`, "c" + i);
        if (i) mix2(i > 1 ? "s" + (i - 1) : "c0", "arithmetic", "c" + i, "s" + i);
      }
      return [map.scale * (1 + at * PART), el];
    });
    if (split) {
      for (const i of [0, 1, 2]) {
        matrix("s" + (readings.length - 1), [0, 1, 2].map((c) => `0 0 0 0 ${+(c === i)}`).join(" ") + " " + [0, 1, 2, 3, 4].map((n) => +(n === i)).join(" "), "p" + i);
        if (i) set("feBlend", { in: "p" + i, in2: i > 1 ? "q1" : "p0", mode: "lighten", result: "q" + i });
      }
      if (!night) matrix("q2", NEGATIVE, "q2");
    }
    const melt = Math.max(SOFT * scale, 0.65 / dpr2).toFixed(3);
    if (this.window) {
      set("feGaussianBlur", { in: split ? "q2" : "b0", stdDeviation: melt });
      this.lay(inset, inset, 1, 1);
      this.el.replaceChildren(kids);
      return;
    }
    mix2(split ? "q2" : "b0", "in", "map0", "soft");
    for (const by of [`${melt} 0`, `0 ${melt}`]) set("feGaussianBlur", { in: "soft", stdDeviation: by, result: "soft" });
    matrix("map0", only("1 0 0"), "rim");
    mix2("soft", "in", "rim", "outer");
    matrix("map0", only("-1 1 0"), "mid");
    mix2("SourceGraphic", "in", "mid", "inner");
    mix2("outer", "arithmetic", "inner", "all");
    this.el.replaceChildren(kids);
  }
  /** Puts the maps, or the parts they are cut into, where the drop is. */
  lay(x0, y0, kx, ky) {
    const { W, H } = this.size;
    for (const [m, p, el] of this.pictures) {
      const [x, w] = spanOf(p.x, W, m.c, m.m), [y, h] = spanOf(p.y, H, m.c, m.m), a = { x: x0 + x * kx, y: y0 + y * ky, width: w * kx, height: h * ky };
      for (const k in a) el.setAttribute(k, a[k].toFixed(3));
    }
  }
  /** rect: where the drop is in its host, px. `pull`: 0 is a flat window, 1 the full bend. */
  draw(rect, host, pull) {
    const { W, H, inset } = this.size, kx = rect.w / (W + inset * 2), ky = rect.h / (H + inset * 2);
    if (!this.window) {
      const w = host.w + SPILL * 2, h = host.h + SPILL * 2, x = rect.x + SPILL + inset * kx, y = rect.y + SPILL + inset * ky;
      const a = { x: (x - 2) / w, y: (y - 2) / h, width: (W * kx + 4) / w, height: (H * ky + 4) / h };
      for (const k in a) this.el.setAttribute(k, a[k].toFixed(4));
      this.lay(x, y, kx, ky);
    }
    for (const [scale, el] of this.bends) el.setAttribute("scale", (scale * pull * (this.window ? 1 : (kx + ky) / 2)).toFixed(2));
  }
  destroy() {
    this.el.remove();
  }
};

// src/copy.js
var KEEP = `display position top right bottom left float box-sizing width height min-width min-height max-width max-height aspect-ratio
margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left
border-top-width border-right-width border-bottom-width border-left-width border-top-style border-right-style border-bottom-style border-left-style
border-top-left-radius border-top-right-radius border-bottom-left-radius border-bottom-right-radius
flex-direction flex-wrap flex-grow flex-shrink flex-basis order align-items align-self align-content justify-content justify-items justify-self row-gap column-gap
grid-template-columns grid-template-rows grid-auto-flow grid-column-start grid-column-end grid-row-start grid-row-end column-count
font-family font-size font-weight font-style font-stretch font-variation-settings font-feature-settings line-height letter-spacing word-spacing
text-align text-transform text-decoration-line text-indent text-shadow white-space overflow-x overflow-y text-overflow vertical-align direction writing-mode
transform transform-origin translate rotate scale opacity visibility object-fit object-position z-index list-style-type box-shadow filter mix-blend-mode clip-path
background-image background-size background-position background-repeat background-clip background-origin mask-image mask-size mask-position mask-repeat
stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset fill-opacity stroke-opacity fill-rule`.split(/\s+/);
var COLOURS = ["color", "background-color", "border-top-color", "border-right-color", "border-bottom-color", "border-left-color", "fill", "stroke"];
var DROP = /* @__PURE__ */ new Set(["id", "name", "role", "tabindex", "for", "href", "autofocus", "autoplay"]);
function print(from, to, ink2) {
  const cs = getComputedStyle(from), s = to.style;
  if (!s) return;
  for (const p of KEEP) {
    const v = cs.getPropertyValue(p);
    if (v) s.setProperty(p, v);
  }
  if (cs.visibility === (from.parentElement ? getComputedStyle(from.parentElement).visibility : "visible")) s.removeProperty("visibility");
  for (const p of COLOURS) {
    const v = cs.getPropertyValue(p);
    if (v) s.setProperty(p, v === ink2 ? p === "color" ? "inherit" : "currentColor" : v);
  }
  s.setProperty("transition", "none");
  s.setProperty("animation", "none");
}
var strip = (el) => {
  for (const a of [...el.attributes]) if (DROP.has(a.name) && !(a.name === "href" && el instanceof SVGElement) || /^(aria-|data-|on)/.test(a.name)) el.removeAttribute(a.name);
};
var family = (el) => [el, ...el.querySelectorAll("*")];
var painted = (el) => {
  const cs = getComputedStyle(el);
  return cs.backgroundImage !== "none" || rgba(cs.backgroundColor)[3] > 0;
};
function inkOf(items) {
  const layer = make("lg-ink");
  layer.setAttribute("aria-hidden", "true");
  layer.inert = true;
  for (const it of items) {
    const copy = it.el.cloneNode(true), from = family(it.el), to = family(copy), ink2 = getComputedStyle(it.el).color;
    const own = /* @__PURE__ */ new Set();
    from.forEach((el, i) => {
      if (i && (own.has(el.parentElement) || painted(el))) own.add(el);
      print(el, to[i], own.has(el) ? null : ink2);
      strip(to[i]);
    });
    Object.assign(copy.style, {
      position: "absolute",
      left: it.x + SPILL + "px",
      top: it.y + SPILL + "px",
      right: "auto",
      bottom: "auto",
      width: it.w + "px",
      height: it.h + "px",
      boxSizing: "border-box",
      margin: 0,
      transform: "none",
      background: "none",
      boxShadow: "none",
      borderColor: "transparent",
      color: "inherit",
      clipPath: "none",
      maxWidth: "none",
      minWidth: 0
    });
    layer.appendChild(copy);
  }
  return layer;
}
function pageOf(source) {
  const copy = source.cloneNode(true), from = family(source), to = family(copy), all3 = from.length <= 700, films2 = [];
  from.forEach((el, i) => {
    var _a;
    const c = to[i], tag = c.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "TEMPLATE") {
      c.remove();
      return;
    }
    if (!c.isConnected && i && !copy.contains(c)) return;
    if (i && (el.hasAttribute("data-glass") || el.classList.contains("lg-host"))) {
      c.replaceChildren();
      c.removeAttribute("class");
      print(el, c);
      c.style.visibility = "hidden";
      strip(c);
      return;
    }
    if (all3 || !i) print(el, c);
    if (!i && getComputedStyle(el).visibility !== "visible") c.style.visibility = "hidden";
    if (!i && ((_a = el.getAnimations) == null ? void 0 : _a.call(el).length)) c.style.opacity = 1;
    strip(c);
    if (tag === "CANVAS") {
      try {
        c.getContext("2d").drawImage(el, 0, 0);
      } catch {
      }
    }
    if (tag === "VIDEO") {
      const still = make("lg-film", null, "canvas");
      still.style.cssText = c.style.cssText;
      c.replaceWith(still);
      films2.push(el);
    }
  });
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  return { copy, films: films2 };
}

// src/film.js
var films = /* @__PURE__ */ new WeakMap();
function open(video) {
  const users = /* @__PURE__ */ new Set(), all3 = (shown) => users.forEach((draw) => draw(shown));
  const f = { users, still: null }, frames = "requestVideoFrameCallback" in video;
  let running2 = false;
  const next = () => frames ? video.requestVideoFrameCallback(step) : requestAnimationFrame(step);
  const step = () => {
    all3(frames || video.readyState > 1);
    if (users.size && (frames || !video.paused)) next();
    else running2 = false;
  };
  f.run = () => {
    if (!running2 && users.size && (frames || !video.paused)) {
      running2 = true;
      next();
    }
  };
  for (const n of ["loadeddata", "seeked", "playing", "resize", "emptied"]) video.addEventListener(n, () => {
    if (users.size) {
      all3();
      f.run();
    }
  });
  const lend3 = () => {
    if (!video.poster) return;
    const p = new Image(), there = () => {
      f.still = p;
      all3();
    };
    p.src = video.poster;
    p.decode().then(there, () => {
      if (p.complete && p.naturalWidth) there();
      else p.onload = there;
    });
  };
  lend3();
  new MutationObserver(lend3).observe(video, { attributes: true, attributeFilter: ["poster"] });
  films.set(video, f);
  return f;
}
function follow(video, draw) {
  const f = films.get(video) || open(video);
  f.users.add(draw);
  f.run();
  return () => f.users.delete(draw);
}
var PICTURES = { IMG: (e) => [e.naturalWidth, e.naturalHeight], VIDEO: (e) => [e.videoWidth, e.videoHeight], CANVAS: (e) => [e.width, e.height] };
function fitted(el, w, h, as = el) {
  const [iw, ih] = PICTURES[as.tagName](as);
  if (!iw || !ih) return null;
  const cs = getComputedStyle(el), fit = cs.objectFit, a = w / iw, b = h / ih;
  let kx = a, ky = b;
  if (fit === "cover") kx = ky = Math.max(a, b);
  else if (fit === "contain") kx = ky = Math.min(a, b);
  else if (fit === "none") kx = ky = 1;
  else if (fit === "scale-down") kx = ky = Math.min(1, a, b);
  const at = cs.objectPosition.split(" ").map((v, i) => {
    const n = parseFloat(v);
    return v.includes("%") ? (i ? h - ih * ky : w - iw * kx) * n / 100 : n;
  });
  return { x: at[0], y: at[1] ?? at[0], w: iw * kx, h: ih * ky };
}
var shownOf = (video) => {
  var _a;
  return video.readyState > 1 ? video : (_a = films.get(video)) == null ? void 0 : _a.still;
};
function shoot(video, pen2, x, y, w, h) {
  const what = shownOf(video), at = what && fitted(video, w, h, what);
  if (at) pen2.drawImage(what, x + at.x, y + at.y, at.w, at.h);
}

// src/moves.js
var lookers = /* @__PURE__ */ new Set();
var queued = false;
var wired = false;
var until = 0;
var rounds = 0;
var LONG = 900;
var AFTER = 250;
function look() {
  queued = false;
  let moved = false;
  lookers.forEach((fn) => {
    if (fn()) moved = true;
  });
  if (moved) stay(AFTER);
  if (performance.now() < until) lookSoon();
}
function lookSoon() {
  if (!queued) {
    queued = true;
    requestAnimationFrame(look);
  }
}
var stay = (ms) => {
  until = Math.max(until, performance.now() + ms);
};
function lookOn() {
  stay(LONG);
  lookSoon();
}
function patrol() {
  clearTimeout(rounds);
  if (lookers.size && !document.hidden && !document.documentElement.hasAttribute("data-sleeping")) {
    lookSoon();
    rounds = setTimeout(patrol, 280);
  }
}
function onMove(fn) {
  lookers.add(fn);
  if (wired) return;
  wired = true;
  addEventListener("scroll", lookSoon, { capture: true, passive: true });
  addEventListener("resize", lookSoon, { passive: true });
  addEventListener("pointermove", (e) => {
    if (e.buttons) lookSoon();
  }, { capture: true, passive: true });
  for (const n of ["transitionrun", "transitionstart", "animationstart"]) addEventListener(n, lookOn, { capture: true, passive: true });
  for (const n of ["click", "keydown"]) addEventListener(n, lookSoon, { capture: true, passive: true });
  document.addEventListener("visibilitychange", patrol);
  new MutationObserver(patrol).observe(document.documentElement, { attributeFilter: ["data-sleeping"] });
  patrol();
}

// src/mirror.js
var live = /* @__PURE__ */ new Set();
var afloat = /* @__PURE__ */ new Set();
function syncAll() {
  let moved = false;
  live.forEach((m) => {
    if (m.place(true)) moved = true;
  });
  afloat.forEach((it) => {
    if (moved && [...live].some((m) => m.source === it.source && !m.hidden)) it.draw();
  });
  return moved;
}
var float = { add: (it) => afloat.add(it), delete: (it) => {
  afloat.delete(it);
  live.forEach((m) => m.forget(it));
} };
var spill = (it) => live.forEach((m) => {
  if (m.source === it.source) m.take(it);
});
var originals = /* @__PURE__ */ new WeakMap();
function original(source) {
  let o = originals.get(source);
  if (!o) {
    o = { copy: null, users: /* @__PURE__ */ new Set() };
    o.watch = new MutationObserver((list) => {
      if (list.every((m) => {
        var _a, _b;
        return (_b = (_a = m.target).closest) == null ? void 0 : _b.call(_a, ".lg-host,[data-glass]");
      })) return;
      lookSoon();
      clearTimeout(o.later);
      o.later = setTimeout(() => {
        o.copy = null;
        o.users.forEach((m) => m.copy());
      }, 120);
    });
    originals.set(source, o);
  }
  return o;
}
var Mirror = class {
  /**
   * find() names the source anew. A page that fades one picture into another often puts a new element in the old one's place.
   * `more`: what looks at the copy reaches this many px out of the frame. Only a film has to know that.
   */
  constructor(source, frame2, look3 = "", find = null, more = 0) {
    this.frame = frame2;
    this.look = look3;
    this.more = more;
    this.over = /* @__PURE__ */ new Map();
    this.zoom = 1;
    onMove(syncAll);
    this.size = new ResizeObserver(() => this.sync());
    this.nest = new MutationObserver(() => {
      const s = find == null ? void 0 : find();
      if (!s || s === this.source) return;
      clearTimeout(this.later);
      this.later = setTimeout(() => {
        if (live.has(this) && find() === s && s !== this.source) {
          this.leave();
          this.join(s);
        }
      }, this.source.isConnected ? 240 : 0);
    });
    live.add(this);
    this.join(source);
  }
  join(source) {
    this.source = source;
    const o = this.o = original(source);
    if (!o.users.size) o.watch.observe(source, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "src", "style", "hidden"] });
    o.users.add(this);
    this.size.observe(source);
    if (source.parentNode) this.nest.observe(source.parentNode, { childList: true });
    this.copy();
  }
  leave() {
    this.o.users.delete(this);
    if (!this.o.users.size) this.o.watch.disconnect();
    this.size.disconnect();
    this.nest.disconnect();
  }
  copy() {
    var _a;
    if (this.el && !this.source.isConnected) return;
    const film = this.source.tagName === "VIDEO", page = film ? null : this.o.copy ||= pageOf(this.source), next = film ? make("lg-film", null, "canvas") : page.copy.cloneNode(true);
    (_a = this.films) == null ? void 0 : _a.forEach((f) => f.end());
    this.film = film;
    this.films = film ? [{ end: follow(this.source, () => this.place()) }] : page.films.map((v, i) => {
      const c = next.querySelectorAll(".lg-film")[i], draw = () => {
        const w = v.clientWidth, h = v.clientHeight;
        if (!w || this.hidden) return;
        if (c.width !== w || c.height !== h) {
          c.width = w;
          c.height = h;
        }
        shoot(v, c.getContext("2d"), 0, 0, w, h);
      };
      draw();
      return { end: follow(v, draw) };
    });
    next.style.cssText += ";position:absolute!important;right:auto!important;bottom:auto!important;margin:0!important;transform:none!important;pointer-events:none!important;max-width:none!important;max-height:none!important;min-width:0!important;min-height:0!important";
    if (this.el) this.el.replaceWith(next);
    else this.frame.prepend(next);
    this.el = next;
    this.seen = this.was = null;
    this.sync();
  }
  sync() {
    this.place();
    afloat.forEach((it) => {
      if (it.source === this.source) it.draw();
    });
  }
  /** Nobody sees it: melted away, or off the screen. */
  get hidden() {
    const f = this.frame.getBoundingClientRect();
    return !f.width || f.bottom < -60 || f.top > innerHeight + 60 || !!this.frame.closest("[data-lg-away]");
  }
  /** `only`: only if something has moved. Returns whether it has. */
  place(only2) {
    if (!this.source.isConnected) return false;
    const s = this.source.getBoundingClientRect(), f = this.frame.getBoundingClientRect();
    const k = f.width / (this.frame.offsetWidth || f.width || 1) || 1, z = this.zoom;
    const from = (a, size) => (size / 2 + (a - size / 2) * z) / k;
    const picture = /^(IMG|VIDEO|CANVAS)$/.test(this.source.tagName), q = picture ? z / k : 1;
    const put = { width: (picture ? s.width : this.source.offsetWidth) * q, height: (picture ? s.height : this.source.offsetHeight) * q, left: from(s.left - f.left, f.width), top: from(s.top - f.top, f.height) };
    const own = getComputedStyle(this.source).filter, look3 = `${own === "none" ? "" : own} ${this.look}`.trim();
    if (look3 !== this.seen) this.el.style.filter = this.seen = look3;
    const key = [put.left, put.top, put.width, put.height, f.width, f.height, f.top > innerHeight + 60 || f.bottom < -60].map((v) => Math.round(v * 20)).join(), moved = key !== this.was;
    this.was = key;
    if (only2 && !moved) return false;
    if (this.film) {
      if (this.hidden) return moved;
      const c = this.el, m = this.more, d = Math.min(2, window.devicePixelRatio || 1), w = this.frame.offsetWidth + m * 2, h = this.frame.offsetHeight + m * 2, W = Math.round(w * d), H = Math.round(h * d);
      for (const [p, v] of [["left", -m], ["top", -m], ["width", w], ["height", h]]) c.style.setProperty(p, v + "px", "important");
      if (c.width !== W || c.height !== H) {
        c.width = W;
        c.height = H;
      }
      shoot(this.source, c.getContext("2d"), (put.left + m) * d, (put.top + m) * d, put.width * d, put.height * d);
      return moved;
    }
    if (!picture) {
      this.el.style.transformOrigin = "0 0";
      this.el.style.scale = Math.abs(k - 1) < 1e-4 ? "" : 1 / k;
    }
    for (const p in put) this.el.style.setProperty(p, put[p].toFixed(2) + "px", "important");
    return moved;
  }
  /** The part of the letters that lies in this frame. Copying a shader's canvas is not free, so only if there is any. */
  take(it) {
    const f = this.frame.getBoundingClientRect(), z = this.zoom;
    let c = this.over.get(it);
    if (!f.width || !it.covers(f)) {
      if (c) c.style.display = "none";
      return;
    }
    if (!c) {
      this.over.set(it, c = make("lg-float", null, "canvas"));
      if (this.look) c.style.filter = this.look;
    }
    if (c.previousSibling !== this.el) this.el.after(c);
    c.style.display = "";
    const a = it.canvas.getBoundingClientRect(), q = it.canvas.width / a.width, w = Math.round(f.width * q), h = Math.round(f.height * q), x = c.getContext("2d");
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    } else x.clearRect(0, 0, w, h);
    x.drawImage(it.canvas, (f.width / 2 + (a.left - f.left - f.width / 2) * z) * q, (f.height / 2 + (a.top - f.top - f.height / 2) * z) * q, a.width * q * z, a.height * q * z);
  }
  forget(it) {
    var _a;
    (_a = this.over.get(it)) == null ? void 0 : _a.remove();
    this.over.delete(it);
  }
  destroy() {
    this.over.forEach((c) => c.remove());
    this.films.forEach((f) => f.end());
    live.delete(this);
    clearTimeout(this.later);
    this.leave();
    this.el.remove();
  }
};

// src/shader.js
var HEAD = `#version 300 es
precision highp float;precision highp sampler2D;
`;
var QUAD = `${HEAD}uniform vec4 view,box;out vec2 p;
void main(){p=mix(box.xy,box.zw,vec2(gl_VertexID&1,gl_VertexID>>1));gl_Position=vec4(p.x/view.x*2.-1.,1.-p.y/view.y*2.,0,1);}`;
var LENS = `struct Glass{vec4 spot,form,lens;vec2 part;};
uniform sampler2D T;       // how far glass bends, from the rim to where the flat top begins. Every kind has a row
float rim(vec2 q,vec2 h,float r,out vec2 n){
  vec2 e=abs(q)-h+r,s=vec2(q.x<0.?1.:-1.,q.y<0.?1.:-1.);
  if(min(e.x,e.y)>0.){float l=length(e);n=s*e/l;return r-l;}
  if(e.x>e.y){n=vec2(s.x,0);return r-e.x;}
  n=vec2(0,s.y);return r-e.y;
}
// How deep p is inside the glass, in px of the page. to: what is seen there, aside: how far from that blue looks; red looks as far the other way
float through(Glass g,vec2 p,out vec2 to,out vec2 aside){
  vec2 q=(p-g.spot.xy)/g.spot.zw,n,m;float e=rim(q,g.form.xy,g.form.w,n),d=e;m=n;if(g.form.w>g.form.z)d=rim(q,g.form.xy,g.form.z,m);
  float s=d<g.lens.x?textureLod(T,vec2((clamp(d/g.lens.x,0.,1.)*255.+.5)/256.,g.lens.w),0.).x:0.,t=clamp((d/g.part.y-.68)/.32,0.,1.);
  to=p+(n*s-q*g.lens.z)*g.lens.y*g.spot.zw;aside=vec2(n.y,-n.x)*g.part.x*(1.-t*t*(3.-2.*t))*g.spot.zw;
  return d*length(m*g.spot.zw);
}
`;
var ROWS = 32;
var Shader = class {
  constructor(canvas2) {
    this.gl = canvas2.getContext("webgl2", { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true });
    if (!this.gl) throw new Error("liquid-glass: no WebGL 2");
    this.canvas = canvas2;
  }
  /** At the beginning, and again when the graphics card comes back after it had been taken away. */
  start() {
    const { gl } = this;
    this.tex = {};
    this.units = 0;
    this.all = [];
    this.rows = null;
    this.most = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.side = gl.getExtension("KHR_parallel_shader_compile");
    this.able = false;
  }
  program(text, textures) {
    const { gl } = this, p = gl.createProgram();
    [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].forEach((type, i) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, text[i]);
      gl.compileShader(s);
      gl.attachShader(p, s);
    });
    gl.linkProgram(p);
    for (const n of textures) this.blank(this.tex[n] = { unit: this.units++ });
    const it = { p, textures, at: {} };
    this.all.push(it);
    return it;
  }
  /** An empty texture, in the place of the one that was there. */
  blank(t) {
    const { gl } = this;
    if (t.id) gl.deleteTexture(t.id);
    t.id = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + t.unit);
    gl.bindTexture(gl.TEXTURE_2D, t.id);
    for (const [k, w] of [["WRAP_S", "CLAMP_TO_EDGE"], ["WRAP_T", "CLAMP_TO_EDGE"], ["MIN_FILTER", "LINEAR"], ["MAG_FILTER", "LINEAR"]]) gl.texParameteri(gl.TEXTURE_2D, gl["TEXTURE_" + k], gl[w]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  }
  /** Shaders are compiled beside the page, and whoever asks how it went has to wait for them. So the first question is only whether they are done. */
  get ready() {
    const { gl, side, all: all3 } = this;
    if (this.able) return true;
    if (gl.isContextLost() || side && all3.some(({ p }) => !gl.getProgramParameter(p, side.COMPLETION_STATUS_KHR))) return false;
    for (const { p, textures, at } of all3) {
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getAttachedShaders(p).map((s) => gl.getShaderInfoLog(s)).join("") || gl.getProgramInfoLog(p) || "link");
      gl.useProgram(p);
      for (let i = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i--; ) {
        const { name } = gl.getActiveUniform(p, i);
        at[name] = gl.getUniformLocation(p, name);
      }
      for (const n of textures) gl.uniform1i(at[n], this.tex[n].unit);
    }
    return this.able = true;
  }
  /** Numbers, as half floats: those can be smoothed by any WebGL 2. */
  floats(name, w, h, data, single = false) {
    const { gl } = this, t = this.tex[name];
    gl.activeTexture(gl.TEXTURE0 + t.unit);
    gl.texImage2D(gl.TEXTURE_2D, 0, single ? gl.R16F : gl.RGBA16F, w, h, 0, single ? gl.RED : gl.RGBA, gl.FLOAT, data);
  }
  /** The row of this kind of glass in T, as the shader wants it. It is worked out when somebody asks for it the first time. */
  row(o) {
    const { gl } = this, key = [o.bezel, o.depth, o.gap, o.ior, o.profile].join(), rows = this.rows ||= /* @__PURE__ */ new Map();
    let at = rows.get(key);
    if (at === void 0) {
      if (!rows.size) this.floats("T", 256, ROWS, new Float32Array(1024 * ROWS));
      at = rows.size < ROWS ? rows.size : rows.get(rows.keys().next().value);
      if (rows.size === ROWS) rows.delete(rows.keys().next().value);
      const bend = bendTable(o), row = new Float32Array(1024);
      for (let i = 0; i < 256; i++) row[i * 4] = bend.at(o.bezel * i / 255);
      gl.activeTexture(gl.TEXTURE0 + this.tex.T.unit);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, at, 256, 1, gl.RGBA, gl.FLOAT, row);
    } else rows.delete(key);
    rows.set(key, at);
    return (at + 0.5) / ROWS;
  }
  /**
   * Says where a piece of glass is: name is that of a Glass in the shader.
   * g: { x, y: its middle, sx, sy, w, h, r, k, pull, hue, band, o: { bezel, depth, gap, ior, profile } }, see bed.js.
   */
  glass(program, name, g) {
    const { o } = g, wide = Math.min(Math.max(g.r, o.bezel), g.w / 2, g.h / 2);
    this.set(program, { [name + ".spot"]: [g.x, g.y, g.sx, g.sy], [name + ".form"]: [g.w / 2, g.h / 2, g.r, wide], [name + ".lens"]: [Math.max(0.01, o.bezel), g.k, g.pull, this.row(o)], [name + ".part"]: [g.hue, Math.max(0.01, g.band)] });
  }
  /** Takes a picture in. False: the browser does not hand it over, not yet or not at all. `small`: with smaller copies of it, for where it is seen from afar or blurred. */
  picture(el, moving2, t = this.tex.A, small = !moving2) {
    const { gl } = this, ask = !moving2 && config.engine !== "live";
    if (ask) gl.getError();
    gl.activeTexture(gl.TEXTURE0 + t.unit);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el);
    if (ask && gl.getError()) return false;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, small ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    if (small) gl.generateMipmap(gl.TEXTURE_2D);
    return true;
  }
  set({ at }, values) {
    const { gl } = this;
    for (const n in values) {
      const v = [].concat(values[n]);
      if (!at[n]) continue;
      if (v.length === 16) gl.uniformMatrix4fv(at[n], false, v);
      else gl[`uniform${v.length}fv`](at[n], v);
    }
  }
};
function grid(el) {
  const d = window.devicePixelRatio || 1, on = (v, scrolled) => Math.round((v + scrolled) * d) / d - scrolled;
  let left = -scrollX, top = -scrollY;
  for (let e = el; e && e !== document.body; e = e.parentElement) {
    const cs = getComputedStyle(e);
    if (cs.overflow === "visible" && cs.transform === "none") continue;
    const r = e.getBoundingClientRect();
    left = on(r.left + e.clientLeft - e.scrollLeft, scrollX);
    top = on(r.top + e.clientTop - e.scrollTop, scrollY);
    break;
  }
  return { fine: d % 1 ? d : 1, left, top };
}
var px = (v) => (v + 4e-3).toFixed(4) + "px";
var smaller = (el, w, h) => {
  const k = Math.min(1, 4096 / Math.max(w, h)), c = make("", null, "canvas");
  c.width = Math.ceil(w * k);
  c.height = Math.ceil(h * k);
  c.getContext("2d").drawImage(el, 0, 0, c.width, c.height);
  return c;
};

// src/dye.js
var weigh = (r, g, b, k) => [r + (1 - r) * k, g - g * k, b - b * k, r - r * k, g + (1 - g) * k, b - b * k, r - r * k, g - g * k, b + (1 - b) * k];
var even = (k, add = 0) => [[k, 0, 0, 0, k, 0, 0, 0, k], add];
var KINDS = {
  brightness: (v) => even(v),
  contrast: (v) => even(v, (1 - v) / 2),
  invert: (v) => even(1 - 2 * v, v),
  saturate: (v) => [weigh(0.213, 0.715, 0.072, v), 0],
  grayscale: (v) => [weigh(0.2126, 0.7152, 0.0722, 1 - v), 0],
  sepia: (v) => [[0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131].map((m, i) => m * v + (i % 4 ? 0 : 1 - v)), 0],
  "hue-rotate": (v) => {
    const c = Math.cos(v), s = Math.sin(v);
    return [[0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928, 0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283, 0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072], 0];
  }
};
var UNITS = { "%": 0.01, deg: Math.PI / 180, turn: Math.PI * 2, grad: Math.PI / 200 };
var PLAIN = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function dyeOf(css2) {
  var _a;
  let m = PLAIN, blur = 0;
  for (const [, name, value] of (css2 || "").matchAll(/([a-z-]+)\(([^()]*)\)/g)) {
    const n = parseFloat(value);
    if (Number.isNaN(n)) continue;
    if (name === "blur") {
      blur = Math.hypot(blur, n);
      continue;
    }
    if (!KINDS[name]) continue;
    const [k, add] = KINDS[name](n * (UNITS[(_a = /[a-z%]+$/.exec(value.trim())) == null ? void 0 : _a[0]] || 1)), was = m;
    m = PLAIN.slice();
    for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) m[c * 4 + r] = k[r * 3] * was[c * 4] + k[r * 3 + 1] * was[c * 4 + 1] + k[r * 3 + 2] * was[c * 4 + 2] + (c === 3 ? add : 0);
  }
  return { matrix: m, blur };
}

// src/spring.js
var Spring = class {
  constructor(x = 0) {
    this.x = x;
    this.to = x;
    this.v = 0;
  }
  /**
   * The exact answer for a damped spring after `dt` seconds, so the result does not
   * depend on the frame rate. `speed` is in radians per second (12 slow, 30 snappy),
   * `damp` is 1 for a spring that never overshoots and less for a bouncy one.
   */
  step(dt, speed, damp) {
    const z = Math.min(damp, 0.9999), k = z * speed, w = speed * Math.sqrt(1 - z * z);
    const a = this.x - this.to, b = (this.v + k * a) / w;
    const e = Math.exp(-k * dt), c = Math.cos(w * dt), s = Math.sin(w * dt);
    this.x = this.to + e * (a * c + b * s);
    this.v = e * ((b * w - a * k) * c - (a * w + b * k) * s);
    return this.x;
  }
  jump(x) {
    this.x = this.to = x;
    this.v = 0;
  }
  still(near = 0.05) {
    return Math.abs(this.x - this.to) < near && Math.abs(this.v) < near * 20;
  }
};
var running = /* @__PURE__ */ new Set();
var asked = /* @__PURE__ */ new Set();
var frame = 0;
var last = 0;
function tick(now) {
  // Don't skip the lift if the first paint of the destination view takes a long frame.
  const dt = Math.max(1, Math.min(Math.max(1000 / 30, motionPeriod + 4), now - last)) / 1e3 * config.speed;
  last = now;
  frame = 0;
  running.forEach((task) => {
    asked.delete(task);
    if (!task.tick(dt) && !asked.has(task)) running.delete(task);
  });
  if (!running.size) last = 0;
  else if (!frame) frame = requestMotion(tick);
}
function animate(task) {
  if (!last) last = performance.now();
  running.add(task);
  asked.add(task);
  if (!frame) frame = requestMotion(tick);
}
var stop = (task) => {
  running.delete(task);
  asked.delete(task);
};
var moving = () => running.size > 0;
var calm = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

// src/rest.js
var SIGNS = ["pointerdown", "wheel", "scroll", "touchmove", "keydown", "visibilitychange"];
var how = { capture: true, passive: true };
var jobs = [];
var timer = 0;
var wait = (ms) => {
  clearTimeout(timer);
  timer = setTimeout(look2, ms);
};
var again = () => wait(500);
function look2() {
  if (document.hidden) return;
  if (moving()) {
    wait(120);
    return;
  }
  SIGNS.forEach((n) => removeEventListener(n, again, how));
  jobs.splice(0).forEach((fn) => setTimeout(fn));
}
function atRest(fn) {
  if (jobs.push(fn) > 1) return;
  SIGNS.forEach((n) => addEventListener(n, again, how));
  again();
}
function piecesAtRest(step) {
  atRest(() => {
    let calm2 = true;
    const stir = () => {
      calm2 = false;
    }, end = () => SIGNS.forEach((n) => removeEventListener(n, stir, how));
    SIGNS.forEach((n) => addEventListener(n, stir, how));
    (function next() {
      if (!calm2 || moving()) {
        end();
        piecesAtRest(step);
      } else if (step()) setTimeout(next, 50);
      else end();
    })();
  });
}

// src/bed.js
var TAPS = 16;
var GLASS = [QUAD, `${HEAD}${LENS}uniform Glass g;
uniform sampler2D A;       // the picture
uniform vec4 view,at,area; // the size of the canvas and how fine it is; where the picture lies; the middle and half the size of the box it is seen in
uniform vec2 edge;         // how round that box is, and whether the picture ends before the box does
uniform mat4 dye;          // what CSS does to its colours
uniform vec4 look;         // frost, colour, brightness, and how much of the glass is there
in vec2 p;out vec4 o;
vec4 pic(vec2 q,float far){vec2 u=(q-at.xy)/at.zw,i=step(0.,u)*step(u,vec2(1));return texture(A,u,far)*mix(1.,i.x*i.y,edge.y);}
void main(){
  vec2 to,aside,n;float d=through(g,p,to,aside);vec4 c;
  if(look.x*view.z<.35){c=pic(to,0.);if(g.part.x>0.)c.rb=vec2(pic(to-aside,0.).r,pic(to+aside,0.).b);}
  else{
    // Frost: a round handful of places all about, and the near ones count more. Each is looked up in a smaller copy of the picture, as coarse as the places are far apart
    c=vec4(0);float all=0.,far=log2(max(1.,look.x*view.z));vec2 s=vec2(2.2*look.x,0);
    for(int i=0;i<${TAPS};i++){
      float t=(float(i)+.5)/${TAPS}.,w=exp(-2.42*t);vec2 q=to+s*sqrt(t);s=mat2(-.7374,.6755,-.6755,-.7374)*s;
      vec4 b=pic(q,far);if(g.part.x>0.)b.rb=vec2(pic(q-aside,far).r,pic(q+aside,far).b);
      c+=b*w;all+=w;
    }
    c/=all;
  }
  c.rgb=clamp((dye*vec4(c.rgb,1)).rgb,0.,1.);
  c.rgb=clamp(mix(vec3(dot(c.rgb,vec3(.213,.715,.072))),c.rgb,look.y),0.,1.)*look.z;
  float cover=clamp(d*view.z+.5,0.,1.)*clamp(rim(p-area.xy,area.zw,edge.x,n)*view.z+.5,0.,1.)*look.w*c.a;
  o=vec4(min(c.rgb,1.)*cover,cover);
}`];
var Sheet = class extends Shader {
  constructor() {
    const el = make("lg-bed"), c = make("", el, "canvas");
    super(c);
    this.el = el;
    el.setAttribute("aria-hidden", "true");
    c.addEventListener("webglcontextlost", (e) => e.preventDefault());
    c.addEventListener("webglcontextrestored", () => {
      this.start();
      if (el.bed) {
        el.bed.have = el.bed.was = null;
        el.bed.soon();
      }
    });
    this.start();
  }
  start() {
    super.start();
    this.pane = this.program(GLASS, ["A", "T"]);
    this.empty();
  }
  /** Nobody sees it any more, so it shall not take up any room. Making a canvas smaller can hold up the page: that is done when nothing moves. */
  hide() {
    const { el, canvas: c } = this;
    el.style.display = "none";
    atRest(() => {
      var _a;
      if (!((_a = el.bed) == null ? void 0 : _a.area)) c.width = c.height = 1;
    });
  }
  /** Looked at from its edge, a picture goes on as in a mirror. */
  empty() {
    const { gl, tex: { A } } = this;
    this.blank(A);
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, w, gl.MIRRORED_REPEAT);
  }
  /** list: all the glass, from below. */
  draw(list, values) {
    const { gl, canvas: c, pane } = this;
    gl.viewport(0, 0, c.width, c.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(pane.p);
    this.set(pane, values);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const g of list) {
      const x = g.w / 2 * g.sx + 1, y = g.h / 2 * g.sy + 1;
      this.glass(pane, "g", g);
      this.set(pane, { box: [g.x - x, g.y - y, g.x + x, g.y + y], look: [g.blur, g.saturate, g.bright, g.seen] });
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }
};
var MOST = 8;
var FINE2 = 32e5;
var LINGER = 800;
var beds = /* @__PURE__ */ new WeakMap();
var barred = /* @__PURE__ */ new WeakSet();
var all = /* @__PURE__ */ new Set();
var awake = /* @__PURE__ */ new Set();
var idle = [];
var able = true;
var warming = false;
function lend(bed) {
  let s = idle.pop();
  if (!s && awake.size < MOST) s = new Sheet();
  if (!s) {
    const far = [...awake].find((b) => !b.near);
    if (far) {
      far.give();
      s = idle.pop();
    }
  }
  if (s) {
    s.el.bed = bed;
    awake.add(bed);
  }
  return s;
}
var common = (a, b) => {
  let top = b.parentElement;
  while (top && !top.contains(a)) top = top.parentElement;
  return top;
};
function above(a, b, top = common(a, b)) {
  const level2 = (e) => {
    let z = 0;
    for (; e && e !== top; e = e.parentElement) {
      const v = getComputedStyle(e).zIndex;
      if (v !== "auto") z = +v;
    }
    return z;
  }, x = level2(a), y = level2(b);
  return x > y || x === y && !!(b.compareDocumentPosition(a) & 4);
}
function wayUp(el, source) {
  const top = common(el, source), path = [], apart = /fixed|sticky/;
  if (!top || el.contains(source)) return null;
  for (let e = el; e !== top; e = e.parentElement) {
    const cs = getComputedStyle(e);
    path.push(e);
    if (apart.test(cs.position) || e !== el && (cs.overflow.split(" ").some((v) => v !== "visible") || (cs.clipPath || "none") !== "none")) return null;
  }
  for (let e = source; e !== top; e = e.parentElement) {
    const cs = getComputedStyle(e);
    if (apart.test(cs.position) || e !== source && /auto|scroll/.test(cs.overflow)) return null;
  }
  return above(el, source, top) ? path : null;
}
function bedFor(pane, source) {
  if (!able || !PICTURES[source == null ? void 0 : source.tagName] || barred.has(source)) return null;
  const path = wayUp(pane.el, source);
  if (!path) return null;
  let bed = beds.get(source);
  if (!bed) beds.set(source, bed = new Bed(source));
  pane.path = path;
  return bed;
}
async function bedAhead(pic, someDay) {
  if (!able || !all.size || barred.has(pic)) return;
  let bed = beds.get(pic);
  if (!bed) beds.set(pic, bed = new Bed(pic));
  if (pic.tagName === "VIDEO") follow(pic, () => {
  })();
  const until2 = performance.now() + 1500;
  while (!bed.prepare(true) && performance.now() < until2) await new Promise((f) => requestAnimationFrame(f));
  clearTimeout(bed.spare);
  if (!someDay) bed.spare = setTimeout(() => {
    if (!bed.panes.size) bed.close();
  }, 4e3);
}
function warm() {
  if (warming) return;
  warming = true;
  piecesAtRest(() => {
    var _a;
    if (awake.size >= MOST) return warming = false;
    const bed = [...all].find((b) => !b.sheet && b.wanted && b.source.getBoundingClientRect().width);
    if (bed) {
      bed.ahead = true;
      bed.look();
      return true;
    }
    for (const { source: s } of all) for (const n of ((_a = s.parentNode) == null ? void 0 : _a.children) || []) if (PICTURES[n.tagName] && !beds.has(n) && !barred.has(n)) {
      const a = s.getBoundingClientRect(), b = n.getBoundingClientRect();
      if (a.width && Math.abs(a.left - b.left) + Math.abs(a.top - b.top) + Math.abs(a.width - b.width) + Math.abs(a.height - b.height) < 2) {
        bedAhead(n, true);
        return true;
      }
    }
    return warming = false;
  });
}
var lookAll = () => {
  let moved = false;
  for (const b of all) if (b.look()) moved = true;
  return moved;
};
var ease = (t) => t * t * (3 - 2 * t);
var round = (v, k) => Math.round(v * k);
var Bed = class {
  constructor(source) {
    this.source = source;
    this.panes = /* @__PURE__ */ new Set();
    this.going = /* @__PURE__ */ new Map();
    this.in = 0;
    this.tries = 0;
  }
  /** `at once`: the pane comes from another picture, where its glass was already seen. */
  join(pane, atOnce) {
    if (!all.has(this)) this.open();
    this.panes.add(pane);
    this.going.delete(pane);
    this.order = null;
    if (atOnce) this.in = 1;
    if (this.source.tagName === "CANVAS") this.fresh = true;
    this.soon();
  }
  /** `slowly`: it has gone over to another picture, which may still be fading in. Until then its glass is seen here as well. */
  leave(pane, slowly) {
    this.panes.delete(pane);
    this.going.delete(pane);
    this.order = null;
    if (slowly && this.was) {
      this.going.set(pane, {});
      lookOn();
    }
    this.soon();
  }
  /** Is there any glass that shows something of the picture? */
  get wanted() {
    return [...this.panes].some((p) => p.now);
  }
  open() {
    const { source: s } = this;
    all.add(this);
    onMove(lookAll);
    clearTimeout(this.spare);
    this.off = [];
    const on = (o, ...a) => {
      o.observe(...a);
      this.off.push(() => o.disconnect());
    }, hear = (n, fn) => {
      s.addEventListener(n, fn);
      this.off.push(() => s.removeEventListener(n, fn));
    };
    on(new ResizeObserver(() => this.soon()), s);
    on(new MutationObserver(() => this.soon()), s, { attributes: true, attributeFilter: ["class", "style", "src", "srcset", "hidden"] });
    hear("load", () => this.soon());
    this.nest = new MutationObserver(() => {
      for (const p of [...this.panes]) {
        const now = sourceOf(p.el, p.o.source);
        if (now && now !== s) p.refresh();
      }
    });
    this.off.push(() => this.nest.disconnect());
    this.home = null;
    if (s.tagName === "VIDEO") this.off.push(follow(s, () => {
      this.fresh = true;
      this.later ||= requestAnimationFrame(() => {
        this.later = 0;
        this.look();
      });
    }));
  }
  close() {
    var _a;
    stop(this);
    cancelAnimationFrame(this.later);
    clearTimeout(this.echo);
    this.later = 0;
    (_a = this.off) == null ? void 0 : _a.forEach((f) => f());
    this.off = null;
    this.give();
    all.delete(this);
    beds.delete(this.source);
    this.going.clear();
  }
  /** No graphics card, none to spare, or a picture from another site, which no shader may look at. Then the glass has to do with a copy. */
  fail() {
    barred.add(this.source);
    const list = [...this.panes];
    this.panes.clear();
    this.close();
    list.forEach((p) => p.refresh(true));
  }
  /** Somebody has moved or changed. Everything that happens now is drawn together, and still in this frame. */
  soon() {
    if (!this.due) {
      this.due = true;
      queueMicrotask(() => {
        this.due = false;
        if (all.has(this)) this.look();
      });
    }
  }
  /** Where is everything? Draws it, if it is not where it was. Returns whether something has moved. */
  look() {
    const { source, panes: panes2, going } = this, now = performance.now();
    if (!panes2.size && !going.size) {
      this.close();
      return false;
    }
    if (!source.isConnected) {
      if (this.sheet) this.give();
      going.clear();
      return false;
    }
    if (this.home !== source.parentNode) {
      this.nest.disconnect();
      this.nest.observe(this.home = source.parentNode, { childList: true });
    }
    const s = source.getBoundingClientRect(), high = innerHeight, far = s.width ? Math.max(s.top - high, -s.bottom) : Infinity;
    this.near = far < high * (this.area ? 1.5 : 1);
    if (far === Infinity || !this.wanted && !going.size) {
      this.sleep();
      return false;
    }
    if (!this.sheet && far > high * 0.35 && !this.ahead) {
      warm();
      return false;
    }
    if (!this.near && !this.ahead) {
      this.sleep();
      return false;
    }
    const cs = getComputedStyle(source), shown = cs.visibility === "visible" ? +cs.opacity : 0, fades = this.dim != null && this.dim !== shown;
    for (const [p, it] of going) {
      const now2 = shown + "/" + (p.bed ? getComputedStyle(p.bed.source).opacity : "");
      if (now2 !== it.seen) {
        it.seen = now2;
        it.until = now + LINGER;
      }
      if (now > it.until || shown < 0.01) {
        going.delete(p);
        this.order = null;
      }
    }
    const list = this.places(s), q = Math.min(3, window.devicePixelRatio || 1);
    this.small = list.some((g) => g.blur * q > 1.2) || (this.texels || 0) / (s.width * q) > 1.5;
    if (!this.prepare()) return false;
    this.ahead = false;
    if (!this.near) {
      this.sleep();
      return false;
    }
    const { sheet } = this, { el } = sheet;
    if (el.parentNode !== source.parentNode) this.attach();
    if (this.dim !== shown) el.style.opacity = this.dim = shown;
    if (this.level !== cs.zIndex) el.style.zIndex = this.level = cs.zIndex;
    const laid = this.lay(s, list, q), seen = list.filter((g) => g.seen > 0.01 && (g.k > 3e-3 || g.blur || g.saturate !== 1 || g.bright !== 1));
    const key = seen.map((g) => [round(g.x, 50), round(g.y, 50), round(g.sx, 4e3), round(g.sy, 4e3), g.w, g.h, round(g.r, 20), round(g.k, 1e3), round(g.hue, 100), round(g.blur, 50), round(g.saturate, 500), round(g.bright, 500), round(g.seen, 250), g.pull, g.o.bezel, g.o.depth, g.o.gap, g.o.ior, g.o.profile].join()).join(";") + cs.filter + cs.objectPosition + cs.objectFit;
    for (const it of afloat) if (it.source === source) it.under(seen, s.left, s.top);
    const moved = key !== this.was, first = this.was == null;
    if (!moved && !laid && !this.again && !this.drawn) return fades;
    if (far > 60 && !first) return false;
    if (first) {
      warm();
      if (far > 0) this.in = 1;
      else if (this.in < 1) animate(this);
    }
    this.was = key;
    this.drawn = false;
    this.paint(s, seen, cs);
    if (this.again) {
      this.again--;
      this.later ||= requestAnimationFrame(() => {
        this.later = 0;
        this.look();
      });
    } else {
      clearTimeout(this.echo);
      this.echo = setTimeout(() => {
        if (this.was) {
          this.again = 2;
          this.look();
        }
      }, 120);
    }
    return fades || moved && !first;
  }
  /** The bend comes in quickly, but not in a flash, when somebody is already looking. */
  tick(dt) {
    this.in = Math.min(1, this.in + dt / 0.28);
    this.was = "";
    this.soon();
    return this.in < 1;
  }
  /** All the glass on this picture, from below, in px of the window counted from the corner of the picture. */
  places(s) {
    const out = [];
    this.order ||= [...this.panes, ...this.going.keys()].sort((a, b) => a.el.compareDocumentPosition(b.el) & 4 ? -1 : 1);
    for (const p of this.order) {
      const { now, b, o, drop } = p, r = p.pane.getBoundingClientRect();
      if (!now || !b || r.width < 1 || r.height < 1) continue;
      let seen = getComputedStyle(p.el).visibility === "visible" ? 1 : 0;
      for (const e of p.path) seen *= +getComputedStyle(e).opacity;
      const w = p.pane.offsetWidth, h = p.pane.offsetHeight, sx = r.width / w, sy = r.height / h, x = r.left - s.left, y = r.top - s.top, half = Math.min(w, h) / 2;
      const bezel = Math.min(o.bezel, half), gain = drop == null ? void 0 : drop.gain, more = { x: Math.max(12, w * 0.09) + (gain ? gain.x * 1.6 : 0), y: Math.max(12, h * 0.09) + (gain ? gain.y * 1.6 : 0) };
      out.push({ x: x + r.width / 2, y: y + r.height / 2, sx, sy, w, h, r: b.r > Math.min(b.w, b.h) / 2 - 0.5 ? half : Math.min(b.r, half), k: now.k, pull: 1 - 1 / o.zoom, hue: now.hue, band: bezel / 2, blur: now.blur * sx, saturate: now.saturate, bright: now.bright, seen, o: { ...o, bezel }, more, el: p.el });
      const d = drop == null ? void 0 : drop.spot;
      if (!d) continue;
      const { box, shape: f } = d;
      out.push({ x: x + (box.x + box.w / 2) * sx, y: y + (box.y + box.h / 2) * sy, sx: box.w / f.W * sx, sy: box.h / f.H * sy, w: f.W, h: f.H, r: f.R, k: d.k, pull: 0, hue: d.hue, band: f.band, blur: d.blur * sx, saturate: d.saturate, bright: d.bright, seen: seen * d.there, o: f.o });
    }
    return out;
  }
  /** The program is compiled and the picture is here. */
  prepare(small) {
    if (small) this.small = true;
    if (!this.sheet) {
      try {
        this.sheet = lend(this);
      } catch {
        able = false;
      }
      if (!this.sheet) {
        this.fail();
        return false;
      }
      this.have = null;
    }
    let ok;
    try {
      ok = this.sheet.ready;
    } catch {
      able = false;
      this.fail();
      return false;
    }
    if (!ok) {
      if (all.has(this)) this.later ||= requestAnimationFrame(() => {
        this.later = 0;
        this.look();
      });
      return false;
    }
    return this.take();
  }
  /** Takes the picture in, if it is another one. Returns whether there is any. */
  take() {
    const { source, sheet, small } = this, pic = source.tagName === "VIDEO" ? shownOf(source) : source, [w, h] = pic ? PICTURES[pic.tagName](pic) : [];
    if (!w || !h || pic.complete === false) return !!this.have;
    const film = pic.tagName === "VIDEO", alive = film || pic.tagName === "CANVAS", key = alive ? pic.tagName : pic.currentSrc || pic.src, { A } = sheet.tex;
    if (key === this.have && !(alive && (this.fresh || small && !this.mips))) return true;
    if (!alive && pic.decode && !this.unpacked(pic, key)) return !!this.have;
    let ok;
    try {
      ok = Math.max(w, h) <= sheet.most && sheet.picture(pic, film, A, !film || small);
      if (!ok && pic.decode && this.tries++ < 7) {
        pic.decode().catch(() => {
        }).then(() => setTimeout(() => this.soon(), 40 * this.tries));
        return !!this.have;
      }
      ok ||= sheet.picture(smaller(pic, w, h), film, A);
    } catch {
    }
    if (!ok) {
      this.fail();
      return false;
    }
    this.have = key;
    this.pic = pic;
    this.texels = w;
    this.mips = !film || small;
    this.fresh = false;
    this.tries = 0;
    this.drawn = true;
    return true;
  }
  /**
   * Unpacking a large photo makes the page stand still for a tenth of a second, unless the browser is told to do that beside
   * it. And then the picture has to be handed over soon, because nobody keeps it like that for long.
   */
  unpacked(pic, key) {
    const was = this.loose, same = (was == null ? void 0 : was.key) === key;
    if (same) {
      if (!was.at) return false;
      if (was.n > 2 || performance.now() - was.at < 300) return true;
    }
    const it = this.loose = { key, at: 0, n: same ? was.n + 1 : 1 };
    pic.decode().catch(() => {
    }).then(() => {
      it.at = performance.now();
      if (this.loose === it) this.soon();
    });
    return false;
  }
  /**
   * Right on the picture, and on all the other pictures that follow it: one that fades in there must not cover the glass.
   * The canvases lie in the order of their pictures.
   */
  attach() {
    const { source, sheet: { el } } = this;
    let at = source;
    for (let n = at.nextElementSibling; n && (PICTURES[n.tagName] || n.bed); n = n.nextElementSibling) {
      if (n.bed && source.compareDocumentPosition(n.bed.source) & 4) break;
      at = n;
    }
    at.after(el);
    this.dim = this.level = null;
  }
  /** The canvas is as large as the glass needs, with some room to move, and no larger than the picture. Returns whether it has become another. */
  lay(s, list, dpr2) {
    const { sheet: { el, canvas: c } } = this, out = (g, m) => {
      const x = g.w / 2 * g.sx, y = g.h / 2 * g.sy;
      return [Math.max(0, g.x - x - m.x), Math.max(0, g.y - y - m.y), Math.min(s.width, g.x + x + m.x), Math.min(s.height, g.y + y + m.y)];
    };
    let a = this.area, fits = a && Math.abs(a.W - s.width) < 0.02 && Math.abs(a.H - s.height) < 0.02 && a.dpr === dpr2;
    const none = { x: 0, y: 0 };
    if (fits && !a.whole && !list.every((g) => {
      const [l, t, r2, d] = out(g, none);
      return l >= r2 || t >= d || l > a.x - 0.5 && t > a.y - 0.5 && r2 < a.x + a.w + 0.5 && d < a.y + a.h + 0.5;
    })) {
      fits = false;
      this.roams = true;
    }
    if (!fits) {
      const whole = this.roams || !list.length, box = whole ? [0, 0, s.width, s.height] : list.filter((g) => g.more).map((g) => out(g, g.more)).filter(([l, t, r2, d]) => l < r2 && t < d).reduce((p, n2) => [Math.min(p[0], n2[0]), Math.min(p[1], n2[1]), Math.max(p[2], n2[2]), Math.max(p[3], n2[3])], [1e9, 1e9, 0, 0]);
      if (box[0] >= box[2]) return false;
      const { fine: n, left, top } = grid(this.source.parentElement), X = s.left - left, Y = s.top - top, low = (v, from) => Math.floor((v + from) * n + 0.02) / n - from, up = (v, from) => Math.ceil((v + from) * n - 0.02) / n - from, x = low(box[0], X), y = low(box[1], Y), w = up(box[2], X) - x, h = up(box[3], Y) - y;
      const q = Math.min(dpr2, Math.sqrt(FINE2 / (w * h)));
      a = this.area = { x, y, w, h, W: s.width, H: s.height, dpr: dpr2, whole };
      const cw = Math.round(w * q), ch = Math.round(h * q);
      if (c.width !== cw || c.height !== ch) {
        c.width = cw;
        c.height = ch;
      }
      Object.assign(el.style, { display: "", left: "0px", top: "0px", width: px(w), height: px(h) });
      const k = el.getBoundingClientRect().width / w || 1;
      this.k = k;
      this.at = { x: 0, y: 0 };
      if (Math.abs(k - 1) > 1e-4) Object.assign(el.style, { width: px(w / k), height: px(h / k) });
    }
    const r = el.getBoundingClientRect(), dx = s.left + a.x - r.left, dy = s.top + a.y - r.top;
    if (Math.abs(dx) > 0.02 || Math.abs(dy) > 0.02) {
      this.at.x += dx / this.k;
      this.at.y += dy / this.k;
      el.style.left = px(this.at.x);
      el.style.top = px(this.at.y);
    }
    return !fits;
  }
  paint(s, list, cs) {
    const { source, sheet, area: a } = this, w = source.offsetWidth || s.width, h = source.offsetHeight || s.height, kx = s.width / w, ky = s.height / h, f = fitted(source, w, h, this.pic);
    if (!f) return;
    const { matrix, blur } = dyeOf(cs.filter), i = ease(this.in), part2 = (v) => 1 + (v - 1) * i;
    sheet.draw(list.map((g) => ({ ...g, x: g.x - a.x, y: g.y - a.y, k: g.k * i, hue: g.hue * i, blur: Math.hypot(g.blur * i, blur), saturate: part2(g.saturate), bright: part2(g.bright) })), {
      view: [a.w, a.h, sheet.canvas.width / a.w, 0],
      at: [f.x * kx - a.x, f.y * ky - a.y, f.w * kx, f.h * ky],
      area: [s.width / 2 - a.x, s.height / 2 - a.y, s.width / 2, s.height / 2],
      edge: [radiusOf(source, w, h) * kx, /cover|fill/.test(cs.objectFit) ? 0 : 1],
      dye: matrix
    });
  }
  /** Far away it needs no canvas, only what is in it. */
  sleep() {
    if (!this.area) return;
    this.sheet.hide();
    this.area = this.was = null;
    this.roams = false;
  }
  /** Somebody else needs it more. */
  give() {
    var _a;
    const { sheet } = this;
    this.sleep();
    this.sheet = this.have = this.was = null;
    awake.delete(this);
    if (!sheet) return;
    sheet.el.remove();
    sheet.el.bed = null;
    if (idle.length < 2) {
      sheet.empty();
      idle.push(sheet);
    } else (_a = sheet.gl.getExtension("WEBGL_lose_context")) == null ? void 0 : _a.loseContext();
  }
};

// src/style.js
var css = `
:where(.lg-host){position:relative;box-shadow:0 6px 24px rgba(0,0,0,.08)}
.lg-host{isolation:isolate}
.lg-host[data-lg-bare]{background-color:transparent!important}
.lg-host[data-lg-away]{visibility:hidden!important}
.lg-host[data-lg-coming]>:not(lg-layer){opacity:var(--lg-ink-o)!important;filter:var(--lg-ink-f)!important;scale:var(--lg-ink-s)!important;transition:none!important}
.lg-host[data-lg-coming=text]{color:var(--lg-ink-c)!important}
.lg-host[data-lg-busy]{transition-property:color,background-color,border-color,box-shadow,opacity!important}
lg-layer{display:block;box-sizing:border-box;margin:0!important;padding:0!important;min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;float:none!important}
lg-layer,.lg-ink *,.lg-bent *,.lg-glint{pointer-events:none!important}
.lg-pane,.lg-pane>*,.lg-drop>*,.lg-top>*{position:absolute;inset:0;border-radius:inherit}
.lg-pane{z-index:-1}
.lg-view{overflow:hidden}
.lg-shaped{overflow:visible}
.lg-tint::after,.lg-wash::after{content:"";position:absolute;inset:0;border-radius:inherit;background:#fff;opacity:calc(var(--lg-more,0)*var(--lg-held,0))}
.lg-light{border-style:solid;border-color:transparent;border-radius:0!important}
.lg-bent{position:absolute;inset:0;transform:translate(0,0)}
.lg-room{position:absolute;left:0;top:0;transform-origin:0 0}
.lg-space{position:absolute;left:80px;top:80px}
.lg-wash,.lg-ghost{position:absolute;left:0;top:0}
.lg-flood{inset:-80px}
.lg-ghost.lg-ghost{z-index:auto;box-shadow:none}

.lg-bed,.lg-groove{position:absolute}
.lg-groove{z-index:2}
.lg-bed>canvas,.lg-groove>canvas{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;border:0!important;opacity:1!important;transform:none!important;filter:none!important;background:none!important;transition:none!important}

.lg-stage{position:fixed;left:0;top:0;width:200px;height:60px;z-index:2147483647;opacity:.004}
.lg-drop,.lg-top,.lg-rest{position:absolute;left:0;top:0;transform-origin:50% 50%}
.lg-drop,.lg-top,.lg-veil{z-index:2;display:none}
.lg-veil{position:absolute;inset:-60px;border:60px solid transparent}
.lg-top>.lg-glint{width:100%;height:100%}
.lg-drop::after{content:"";position:absolute;inset:0;border-radius:inherit;box-shadow:0 1px 8px rgba(0,0,0,.15);opacity:var(--lg-up,0)}
.lg-ink{position:absolute;inset:-60px;color:var(--lg-accent);border-radius:0}
.lg-sheet{overflow:hidden;transform:translate(0,0)}
.lg-skin,.lg-skin>.lg-wash{position:absolute;inset:0}
.lg-ink>*{scale:var(--lg-big,1)!important}

.lg-tabs{-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent;-webkit-touch-callout:none}
.lg-tabs>.lg-drop,.lg-tabs>.lg-veil,.lg-tabs>.lg-ink,.lg-tabs>.lg-top,.lg-tabs>.lg-pill{z-index:-1}
.lg-tabs [data-lg-item]{background:none!important;box-shadow:none!important}
.lg-tabs[data-lg-accent] [data-lg-on]{color:var(--lg-accent)!important}
.lg-tabs[data-lg-live] [data-lg-item]{color:var(--lg-idle)!important;transition:none!important}
.lg-tabs[data-lg-live] [data-lg-item] *{transition:none!important}
.lg-tabs[data-lg-live=done] [data-lg-on]{color:var(--lg-accent)!important}
.lg-pill{background:var(--glass-pill,var(--lg-pill))}
.lg-host[data-lg-coming]>.lg-pill{opacity:var(--lg-ink-o)}

:where(.lg-switch,.lg-slider,.lg-scrubber){box-shadow:none;vertical-align:middle;-webkit-tap-highlight-color:transparent;--lg-on:var(--glass-accent,#34c759)}
:where(.lg-switch){display:inline-block;width:calc(64px*var(--glass-scale,1));height:calc(28px*var(--glass-scale,1));border-radius:99px;cursor:pointer}
:where(.lg-slider){display:block;height:calc(28px*var(--glass-scale,1));--lg-on:var(--glass-accent,#0a84ff)}
:where(.lg-scrubber){display:block;height:calc(28px*var(--glass-scale,1));cursor:pointer;--lg-on:var(--glass-accent,currentColor)}
.lg-switch{touch-action:pan-y;-webkit-user-select:none;user-select:none}
.lg-scrubber{touch-action:pan-y;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
.lg-scrubber input{pointer-events:none!important}
.lg-switch input,.lg-slider input,.lg-scrubber input{position:absolute;inset:0;z-index:3;width:100%;height:100%;margin:0;padding:0;border:0;opacity:0;cursor:inherit;-webkit-appearance:none;appearance:none}
.lg-switch input{outline-color:transparent;transition:outline-color 1ms}
.lg-switch input:checked{outline-color:#0001}
.lg-slider input{touch-action:pan-y;cursor:pointer}
.lg-slider input::-webkit-slider-thumb{-webkit-appearance:none;width:calc(38px*var(--glass-scale,1));height:calc(28px*var(--glass-scale,1))}
.lg-slider input::-moz-range-thumb{width:calc(38px*var(--glass-scale,1));height:calc(28px*var(--glass-scale,1));border:0}
.lg-switch:has(:focus-visible),.lg-slider:has(:focus-visible),.lg-scrubber:not([data-lg-hand]):has(:focus-visible){outline:2px solid var(--lg-on);outline-offset:3px;border-radius:99px}
.lg-track{position:absolute;border-radius:99px;background:var(--glass-track,rgba(120,120,128,.3))}
.lg-switch .lg-track{inset:0}
.lg-slider .lg-track{left:0;right:0;top:calc(50% - 3px*var(--glass-scale,1));height:calc(6px*var(--glass-scale,1))}
.lg-scrubber .lg-track{overflow:hidden;isolation:isolate;background:var(--glass-track,color-mix(in srgb,currentColor 24%,transparent))}
.lg-fill{position:absolute;inset:0;border-radius:inherit;background:var(--lg-on)}
.lg-knob{z-index:1;background:#fff;box-shadow:0 2px 8px rgba(0,0,0,.16),0 0 1px rgba(0,0,0,.2)}
.lg-switch:has(:disabled),.lg-slider:has(:disabled),.lg-scrubber:has(:disabled){opacity:.45;cursor:default}

:where(.lg-button){cursor:pointer;-webkit-tap-highlight-color:transparent;touch-action:manipulation;box-shadow:0 2px 8px rgba(0,0,0,.08)}
.lg-button{-webkit-user-select:none;user-select:none}
.lg-glow{opacity:0;background:radial-gradient(circle farthest-side at var(--lg-x,50%) var(--lg-y,50%),rgba(255,255,255,.24),rgba(255,255,255,.12) 80%)}

:where(.lg-letters){box-shadow:none}
.lg-letters,.lg-letters *{color:transparent!important;-webkit-text-fill-color:transparent!important}
.lg-letters::selection,.lg-letters ::selection{color:transparent;-webkit-text-fill-color:transparent;background:rgba(255,255,255,.35)}
.lg-letters>.lg-pane,.lg-letters>.lg-pane>*{border-radius:0}
.lg-pic{width:100%;height:100%}
.lg-liquid{touch-action:pan-y;cursor:default;-webkit-tap-highlight-color:transparent;-webkit-touch-callout:none}
.lg-liquid[data-lg-held]{-webkit-user-select:none;user-select:none}
@media (pointer:coarse){.lg-liquid{-webkit-user-select:none;user-select:none}}
.lg-liquid .lg-wet{inset:auto}
.lg-float{position:absolute;inset:0;width:100%;height:100%}

/* LiveChanger glass is opt-in. A solid Canvas override hides marble and feeds dark ink to the lyric shader. */
@media (forced-colors:active){.lg-pane,.lg-drop,.lg-veil{display:none!important}.lg-host{border:1px solid CanvasText}.lg-letters,.lg-letters *{color:CanvasText!important;-webkit-text-fill-color:CanvasText!important}}
`;
var done = false;
function addStyle() {
  if (done || typeof document === "undefined") return;
  done = true;
  const s = document.createElement("style");
  s.dataset.liquidGlass = "";
  s.textContent = css;
  document.head.prepend(s);
}

// src/appear.js
var part = (v) => Math.max(0, Math.min(1, v));
var LARGER = 0.16;
var NEAR = 1.75;
var Appear = class {
  constructor(pane) {
    this.pane = pane;
    this.to = 1;
    this.far = 0;
    this.glass = new Spring(1);
    this.size = new Spring(1);
    this.ink = new Spring(1);
  }
  go(to, now) {
    const { el } = this.pane, all3 = [this.glass, this.size, this.ink];
    if (to === this.to && !now) return;
    this.to = to;
    el.inert = !to;
    delete el.dataset.lgAway;
    if (now || calm()) {
      all3.forEach((s) => s.jump(to));
      this.draw();
      if (now && !to) (window.requestIdleCallback || setTimeout)(() => this.pane.dead || this.grind());
      return this.end();
    }
    if (to && this.ink.x < 0.03) this.far = 1;
    else if (!to && this.ink.x > 0.97) this.far = 0.12;
    this.wait = to ? 0.04 : 0.02;
    this.look();
    this.draw();
    animate(this);
  }
  /**
   * One thing alone in the middle, like the sign on a button, goes through a lens of the same shape as the glass. Safari
   * and Firefox work such a lens out on the processor: there it only comes closer and gets sharp, as CSS can do it.
   */
  grind() {
    var _a;
    const { el } = this.pane, kids = [...el.children].filter((e) => e.localName !== "lg-layer" && getComputedStyle(e).position !== "absolute"), one = this.one = kids.length === 1 && !kids[0].querySelector("input") && kids[0];
    if (config.engine !== "live") return;
    const b = one && this.pane.box(), at = one && rectIn(el, one), key = one && [b.w, b.h, at.x, at.y, at.w, at.h].map(Math.round).join();
    if (!one || b.w < 4) {
      (_a = this.lens) == null ? void 0 : _a.destroy();
      this.lens = this.key = null;
      return;
    }
    if (this.key !== key) {
      const side = Math.min(b.w, b.h) / 2, map = boxBend(b.w, b.h, b.r, { bezel: side, depth: side * 0.9, gap: side * 0.1, ior: 1.5, profile: "drop", zoom: NEAR }, Math.min(2, window.devicePixelRatio || 1));
      this.key = key;
      this.lens ||= new Lens();
      this.lens.set(map, b.w, b.h, { melt: 0, on: at });
    }
  }
  look() {
    const { el } = this.pane;
    this.grind();
    this.text = [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && rgba(getComputedStyle(el).color);
    el.dataset.lgComing = this.text ? "text" : "";
  }
  tick(dt) {
    const { glass: glass3, size, ink: ink2, to } = this, gone = (this.wait -= dt) <= 0;
    if (to) {
      glass3.to = size.to = 1;
      if (gone) ink2.to = 1;
    } else {
      ink2.to = 0;
      if (gone) glass3.to = size.to = 0;
    }
    glass3.step(dt, to ? 34 : 26, 1);
    size.step(dt, to ? 23 : 17, to ? 0.76 : 1);
    ink2.step(dt, to ? 26 : 44, 1);
    const done2 = (to ? [glass3, size, ink2] : [glass3, ink2]).every((s) => s.to === to && s.still(4e-3));
    if (done2) [glass3, size, ink2].forEach((s) => s.jump(to));
    this.draw();
    if (done2) this.end();
    return !done2;
  }
  draw() {
    var _a, _b;
    const { pane, lens, one } = this, i = part(this.ink.x), away = (1 - i) * this.far, s = pane.el.style, soft2 = Math.min(((_a = pane.b) == null ? void 0 : _a.w) || 60, ((_b = pane.b) == null ? void 0 : _b.h) || 60) * 0.1;
    pane.seen = part(this.glass.x);
    pane.larger = 1 + LARGER * (1 - this.size.x);
    pane.apply(pane.o);
    pane.pose();
    const clear = part(i * 1.3 - 0.06), blur = visible(this.to ? soft2 * (1 - i) ** 1.6 : soft2 * 0.9 * (1 - i)).toFixed(2);
    if (lens) {
      lens.strength(away);
      lens.melt(blur);
    }
    s.setProperty("--lg-ink-o", clear.toFixed(3));
    s.setProperty("--lg-ink-f", lens ? lens.url : +blur || config.engine === "live" ? `blur(${blur}px)` : "none");
    s.setProperty("--lg-ink-s", lens ? 1 : (one ? 1 / (1 - (1 - 1 / NEAR) * away) : 1 + 0.1 * away).toFixed(4));
    if (this.text) {
      const [r, g, b, a] = this.text;
      s.setProperty("--lg-ink-c", `rgba(${r},${g},${b},${(a * clear).toFixed(3)})`);
    }
  }
  end() {
    const { el } = this.pane;
    delete el.dataset.lgComing;
    for (const n of ["o", "f", "s", "c"]) el.style.removeProperty("--lg-ink-" + n);
    if (!this.to) el.dataset.lgAway = "";
    el.dispatchEvent(new CustomEvent(this.to ? "glass:shown" : "glass:hidden", { bubbles: true }));
  }
  destroy() {
    var _a;
    stop(this);
    this.to = 1;
    const { el } = this.pane;
    delete el.dataset.lgComing;
    delete el.dataset.lgAway;
    el.inert = false;
    (_a = this.lens) == null ? void 0 : _a.destroy();
  }
};

// src/pane.js
var defaults = {
  bezel: 21,
  // width of the curved edge, px
  depth: 24,
  // how thick the glass is, px
  gap: 10,
  // how far it floats above the page, px: more = stronger bend at the rim
  ior: 1.5,
  // refractive index: 1 air, 1.33 water, 1.5 glass, 2.4 diamond
  profile: "soft",
  // round | soft | drop | lip
  blur: 1,
  // frost, px. This little takes the crumbs out of a busy picture; 0 is perfectly clear
  saturate: 1.5,
  bright: 1,
  // above 1 the page looks brighter through the glass
  rainbow: 0,
  // how far the colours part along the rim, px
  zoom: 1,
  // above 1 the glass also magnifies
  scale: 1,
  // everything above that is in px, times this: for things that are drawn large
  light: 0,
  // where the lamp is, degrees clockwise from the top
  shine: 0.2,
  // the thin bright line on the edge
  glow: 0,
  // the soft light behind it
  rim: 1,
  // thickness of the line, px
  shade: 0.08,
  // the dark hairline around the glass
  back: 1,
  side: 0,
  // how much light comes out at the far side, how much goes all round
  radius: null,
  // px; by default the element's own border-radius
  tint: null,
  // any CSS colour; by default the element's own background, thinned
  tone: null,
  // light | dark; by default the glass is light where the text is dark
  source: null,
  // element or selector to bend in Safari and Firefox
  amount: 1
  // 0..1, fades the whole effect in and out
};
var THIN = 0.5;
var needsMap = ["bezel", "depth", "gap", "ior", "profile", "radius", "zoom", "source"];
var twins = (o) => o.rainbow > 0 && o.rainbow <= o.blur && o.zoom === 1;
var frosted = (o) => o.blur >= 1;
var kind = (o) => [twins(o) && o.rainbow, !o.rainbow, frosted(o)].join();
var needsLight = ["light", "shine", "glow", "rim", "scale", "shade", "back", "side", "radius"];
var Pane = class {
  constructor(el, options = {}) {
    addStyle();
    this.el = el;
    this.own = clean(options);
    this.restore = keepStyle(el, this.touches());
    el.classList.add("lg-host");
    panes.set(el, this);
    this.build();
    this.size = new ResizeObserver(() => this.resized());
    this.size.observe(el);
    this.keep = new MutationObserver(() => {
      if (!this.dead && this.pane.parentNode !== el) el.appendChild(this.pane);
    });
    this.keep.observe(el, { childList: true });
    // Lyrics receive their colours from the cover canvas. A theme refresh here
    // would start cutting every line before the resize observer can reflow it.
    if (!this.own.lyrics) this.offTheme = onTheme(() => this.refresh());
    this.paint();
    this.o = this.resolve();
    this.refresh();
  }
  /** Inline styles this kind of glass will write to the element. */
  touches() {
    return ["scale", "translate"];
  }
  resolve() {
    const o = { ...defaults, ...this.look, ...cssOptions(this.el), ...this.own };
    for (const n of this.grows) o[n] *= o.scale;
    return o;
  }
  /** What `scale` makes larger. The light looks after itself. */
  get grows() {
    return ["bezel", "depth", "gap", "blur", "rainbow"];
  }
  build() {
    this.pane = make("lg-pane", this.el);
    this.pane.setAttribute("aria-hidden", "true");
    this.view = make("lg-view", this.pane);
    this.tint = make("lg-tint", this.pane);
    this.light = make("lg-light", this.pane);
    this.lens = config.engine === "live" ? new Lens() : null;
  }
  // An opaque background would hide the page from the glass, so the element's own
  // background is taken off and laid over the glass as a thin tint of the same colour.
  paint() {
    const el = this.el, was = el.style.transition;
    el.style.transition = "none";
    delete el.dataset.lgBare;
    const cs = getComputedStyle(el), bg = rgba(cs.backgroundColor), tint = (c) => c.getPropertyValue("--glass-tint").trim();
    const own = this.own.tint || (bg[3] > 0 && el.parentElement && tint(cs) === tint(getComputedStyle(el.parentElement)) ? "" : tint(cs));
    this.tone = this.own.tone || cs.getPropertyValue("--glass-tone").trim() || (isDark(cs.color) ? "light" : "dark");
    this.tint.style.background = own || (bg[3] > 0 ? this.thin(bg) : "");
    if (bg[3] > 0) el.dataset.lgBare = "";
    this.full = rgba(getComputedStyle(this.tint).backgroundColor)[3];
    this.look = this.looks(this.tone, this.full);
    void cs.backgroundColor;
    el.style.transition = was;
  }
  thin([r, g, b, a]) {
    return `rgba(${r},${g},${b},${Math.min(a, THIN)})`;
  }
  /** White glass collects light in its edge and glows there. Clear and dark glass only catches a thin line. */
  looks(tone, tint) {
    const milk = tone === "light" ? Math.min(1, tint / THIN) : 0;
    this.tint.style.setProperty("--lg-more", tone === "light" ? 0.12 + 0.28 * milk : 0.045);
    return { glow: 0.95 * milk, shine: 0.2 * (1 - milk), shade: tone === "light" ? 0.11 : 0.06 };
  }
  box() {
    const w = this.pane.offsetWidth, h = this.pane.offsetHeight;
    return { w, h, r: Math.min(Math.max(0, this.o.radius ?? radiusOf(this.el, w, h)), w / 2, h / 2) };
  }
  // While a box is being resized the old pictures are stretched; new ones are drawn
  // when it stops. Drawing on every step would be the only slow thing in here.
  resized() {
    var _a, _b;
    const b = this.box();
    if (!this.b) return this.refresh();
    if (b.w === this.b.w && b.h === this.b.h) return;
    (_a = this.lens) == null ? void 0 : _a.stretch(b.w, b.h);
    (_b = this.bed) == null ? void 0 : _b.soon();
    clearTimeout(this.later);
    this.later = setTimeout(() => this.refresh(), 90);
  }
  /** Re-reads colours, size and options. Only what has changed is drawn again. */
  refresh(force) {
    if (this.dead) return this;
    this.paint();
    const was = this.o;
    this.o = this.resolve();
    const back = this.lie();
    return this.update(was, this.box(), dpr(), force || back);
  }
  // LiveChanger controls only optics, never geometry or the CSS theme.
  tune(options) {
    Object.assign(this.own, options);
    if (!this.b) return;
    const was = this.o;
    this.o = { ...was, ...options };
    this.update(was, this.b, this.dpr);
  }
  update(was, b, dpr2, force) {
    if (b.w < 4 || b.h < 4) return this;
    const o = this.o, opt = { ...o, bezel: Math.min(o.bezel, b.w / 2, b.h / 2) };
    const fresh = force || !this.b || this.b.w !== b.w || this.b.h !== b.h || this.b.r !== b.r || dpr2 !== this.dpr;
    const changed = (list) => fresh || list.some((k) => was[k] !== o[k]);
    if (o.refract === false) {
      this.lens?.destroy();
      this.lens = null;
    } else if (was.refract === false || this.trialMap || changed(needsMap) || kind(was) !== kind(o)) this.bend(b, opt, dpr2);
    if (this.trialLight || changed(needsLight)) this.shine(b, opt, dpr2);
    this.trialMap = this.trialLight = false;
    this.b = b;
    this.dpr = dpr2;
    this.apply(o);
    return this;
  }
  // Separate bend and colour during a drag so both can vary without rasterizing
  // new maps at pointer frequency. tune() restores the exact optical profile.
  preview(name, options) {
    if (!this.b) return;
    const o = { ...this.o, ...options };
    if (name === "shine") {
      if (!this.trialLight) this.shine(this.b, { ...o, shine: 1, glow: 1 / 3 }, this.dpr);
      this.trialLight = true;
      this.light.style.opacity = o.shine;
    } else if (name === "blur") {
      setBackdrop(this.view, filterCss(o, this.lens?.url));
    } else if (this.lens) {
      if (!this.trialMap) {
        const base = name === "refraction" ? { ...o, depth: 27, gap: 11 } : o;
        this.bend(this.b, { ...base, rainbow: name === "aberration" ? 1 : o.rainbow }, this.dpr, true);
        this.trialMap = true;
      }
      this.lens.strength(name === "refraction" ? o.depth / 27 : 1);
      this.lens.part(o.rainbow);
    }
  }
  /** Is it a box? For a box a shader has a formula, for anything else it has none. */
  get simple() {
    return true;
  }
  /** Does its colour hide everything behind it? */
  get covers() {
    return false;
  }
  /**
   * Safari and Firefox. Where there is a picture under it, the glass is drawn on that, see bed.js: then no maps are
   * needed, no filter and no copy. Returns true if it has to go back to those. `canvas: false` keeps it there.
   */
  lie() {
    var _a, _b, _c;
    const was = this.bed, bed = this.bed = config.engine === "copy" && this.simple && !this.covers && this.o.canvas !== false ? bedFor(this, sourceOf(this.el, this.o.source)) : null;
    if (was === bed || !was && !bed) return false;
    was == null ? void 0 : was.leave(this, !!bed);
    if (bed) {
      (_a = this.mirror) == null ? void 0 : _a.destroy();
      (_b = this.bent) == null ? void 0 : _b.remove();
      this.mirror = this.bent = null;
      setBackdrop(this.view, "");
      bed.join(this, !!was);
    } else this.now = null;
    (_c = this.drop) == null ? void 0 : _c.arrange();
    return !bed;
  }
  bend(b, o, dpr2, separate = false) {
    if (this.bed || config.engine === "none") return;
    this.lens ||= new Lens();
    const copy = config.engine === "copy", k = !copy && frosted(o) ? 1 : Math.min(2, dpr2), s = copy && o.zoom !== 1 && sourceOf(this.el, o.source);
    this.pad = copy ? Math.ceil(o.blur * 3) : 0;
    this.near = s && /^(IMG|VIDEO|CANVAS)$/.test(s.tagName) && /cover|contain|fill/.test(getComputedStyle(s).objectFit) ? o.zoom : 1;
    const size = [b.w, b.h, b.r], rest2 = [k, 0, !copy], two = !separate && twins(o), map = two ? boxTwins(...size, o, ...rest2) : boxBend(...size, this.near === 1 ? o : { ...o, zoom: 1 }, ...rest2);
    this.lens.set(map, b.w, b.h, { turn: o.rainbow && !two ? boxTurn(...size, o, ...rest2) : null, pad: this.pad, blur: copy ? o.blur : null, melt: this.near === 1 ? 0.4 + 0.6 * Math.min(1, Math.abs(o.zoom - 1)) : 0.4 });
  }
  shine(b, o, dpr2) {
    const t = boxLight(b.w, b.h, b.r, o, dpr2);
    this.halo = t.out;
    setLight(this.light, t);
  }
  apply(o) {
    var _a, _b, _c, _d;
    if (!this.b) return;
    const k = Math.max(0, Math.min(1, o.amount)) * (this.seen ?? 1), z = this.zoom = 1 / (1 - (1 - 1 / (this.near || 1)) * k);
    (_a = this.lens) == null ? void 0 : _a.strength(k * z);
    (_b = this.lens) == null ? void 0 : _b.part(o.rainbow * k);
    for (const e of [this.light, this.tint, this.cast]) if (e) e.style.opacity = k < 1 ? k : "";
    const f = { ...o, blur: k < 1 ? visible(o.blur * k) : o.blur, saturate: 1 + (o.saturate - 1) * k, bright: 1 + (o.bright - 1) * k };
    if (this.bed) {
      this.now = { k, hue: o.rainbow * k, blur: f.blur, saturate: f.saturate, bright: f.bright };
      return this.bed.soon();
    }
    if (this.covers && (k === 1 || config.engine === "copy")) {
      (_c = this.mirror) == null ? void 0 : _c.destroy();
      (_d = this.bent) == null ? void 0 : _d.remove();
      this.mirror = this.bent = null;
      return setBackdrop(this.view, "none");
    }
    const source = config.engine === "copy" && sourceOf(this.el, o.source);
    if (source) return this.reflect(source, f);
    setBackdrop(this.view, k === 0 ? "none" : filterCss(this.frost(f), config.engine === "live" && this.lens ? this.lens.url : ""));
  }
  // With nothing to bend, clear glass would be an empty frame. Frost takes its place.
  frost(f) {
    return config.engine === "live" ? f : { ...f, blur: Math.max(f.blur, 8 * f.amount) };
  }
  reflect(source, f) {
    var _a, _b;
    if (!this.bent) this.bent = make("lg-bent", this.view);
    this.bent.style.inset = -this.pad + "px";
    if (((_a = this.mirror) == null ? void 0 : _a.source) !== source) {
      (_b = this.mirror) == null ? void 0 : _b.destroy();
      this.mirror = new Mirror(source, this.bent, "", () => sourceOf(this.el, this.o.source));
    }
    this.mirror.zoom = this.zoom;
    this.mirror.sync();
    this.lens.frost(f.blur);
    this.bent.style.filter = filterCss({ ...f, blur: 0 }, this.lens.url);
  }
  set(options) {
    Object.assign(this.own, clean(options));
    return this.refresh();
  }
  /** Lets the glass form out of the light, or melt away. Nothing moves in the layout. `now` skips the show. */
  show(now) {
    (this.come ||= new Appear(this)).go(1, now);
    return this;
  }
  hide(now) {
    (this.come ||= new Appear(this)).go(0, now);
    return this;
  }
  get shown() {
    var _a;
    return ((_a = this.come) == null ? void 0 : _a.to) !== 0;
  }
  /** Moves and stretches the element the way its springs want it, on top of what the page does with it. */
  pose() {
    var _a, _b;
    const [x, y, sx, sy] = this.push || [0, 0, 1, 1], k = this.larger ?? 1;
    if (!this.push && k === 1) {
      (_a = this.hand) == null ? void 0 : _a.end();
      this.hand = null;
    } else (this.hand ||= nudge(this.el)).put(x, y, sx * k, sy * k);
    if (this.bed) this.bed.soon();
    else if (config.engine === "copy") (_b = this.mirror) == null ? void 0 : _b.sync();
  }
  destroy() {
    var _a, _b, _c, _d, _e;
    this.dead = true;
    (_a = this.come) == null ? void 0 : _a.destroy();
    (_b = this.hand) == null ? void 0 : _b.end();
    this.size.disconnect();
    this.keep.disconnect();
    this.offTheme?.();
    clearTimeout(this.later);
    (_c = this.bed) == null ? void 0 : _c.leave(this);
    (_d = this.mirror) == null ? void 0 : _d.destroy();
    (_e = this.lens) == null ? void 0 : _e.destroy();
    this.pane.remove();
    this.el.classList.remove("lg-host");
    delete this.el.dataset.lgBare;
    panes.delete(this.el);
    this.restore();
  }
};

// src/glint.js
function rimAt(x, y, w, h, r) {
  const a = w - 2 * r, b = h - 2 * r, q = Math.PI / 2 * r, all3 = 2 * (a + b + 2 * q);
  const left = x < r, right = x > w - r, top = y < r, low = y > h - r, dx = left ? r - x : x - w + r, dy = top ? r - y : y - h + r;
  if (right && top) return (a + r * Math.atan2(dx, dy)) / all3;
  if (right && low) return (a + q + b + r * Math.atan2(dy, dx)) / all3;
  if (left && low) return (2 * a + 2 * q + b + r * Math.atan2(dx, dy)) / all3;
  if (left && top) return (2 * a + 3 * q + 2 * b + r * Math.atan2(dy, dx)) / all3;
  const near = Math.min(x, y, w - x, h - y);
  return (near === y ? x - r : near === w - x ? a + q + y - r : near === h - y ? a + 2 * q + b + w - r - x : 2 * a + 3 * q + b + h - r - y) / all3;
}
var rimOf = (w, h, r) => 2 * (w + h) - (8 - 2 * Math.PI) * r;
var bow = [[255, 72, 132], [255, 138, 76], [255, 208, 70], [96, 222, 148], [58, 186, 255], [112, 118, 255], [196, 104, 255]];
var LONG2 = 0.62;
var N = 256;
var ink = new Uint8ClampedArray(N * 3);
var glow = new Float32Array(N);
for (let i = 0; i < N; i++) {
  const u = i / (N - 1), p = u * (bow.length - 1), j = Math.min(bow.length - 2, Math.floor(p));
  for (let c = 0; c < 3; c++) ink[i * 3 + c] = bow[j][c] + (bow[j + 1][c] - bow[j][c]) * (p - j);
  glow[i] = Math.sin(Math.PI * u) ** 1.3;
}
var Glint = class {
  constructor(parent) {
    this.el = make("lg-glint", parent, "canvas");
    this.el.style.display = "none";
  }
  /** Gets ready for a drop of this size: which pixels lie on the rim, how far along it, and how much light each one gets. */
  fit(w, h, r, scale, dpr2) {
    const W = Math.round(w * dpr2), H = Math.round(h * dpr2), key = [W, H, r, scale].join();
    if (key === this.key) return;
    this.key = key;
    this.rim = rimOf(w, h, r);
    this.seen = 0;
    const c = this.el;
    c.width = W;
    c.height = H;
    this.pen = c.getContext("2d", { willReadFrequently: true });
    this.img = this.pen.createImageData(W, H);
    const n = { x: 0, y: 0 }, list = [], deep = 8 * scale;
    for (let i = 0; i < W * H; i++) {
      const x = (i % W + 0.5) / dpr2, y = ((i / W | 0) + 0.5) / dpr2, d = boxField(x, y, w, h, r, n);
      if (d < -0.5 || d > deep) continue;
      const e = d / scale, light = (0.92 * Math.exp(-(((e - 1) / 0.95) ** 2)) + 0.3 * Math.exp(-Math.max(0, e - 0.6) / 2.2)) * Math.min(1, d + 0.5);
      if (light > 0.01) list.push(i * 4, rimAt(x, y, w, h, r) * 2 % 1, light * 255);
    }
    this.list = new Float32Array(list);
  }
  /** `at`: how far round the rim they have come, 1 is once round. `light`: 0..1. */
  draw(at, light) {
    const on = light > 0.01;
    if (!on && !this.seen) return;
    if (on !== !!this.seen) this.el.style.display = on ? "" : "none";
    this.seen = on;
    if (!on) return;
    const { list, img } = this, p = img.data, from = (at * 2 % 1 + 1) % 1;
    for (let k = 0; k < list.length; k += 3) {
      const i = list[k], u = (list[k + 1] - from + 1) % 1 / LONG2;
      if (u >= 1) {
        p[i + 3] = 0;
        continue;
      }
      const j = u * N | 0;
      p[i] = ink[j * 3];
      p[i + 1] = ink[j * 3 + 1];
      p[i + 2] = ink[j * 3 + 2];
      p[i + 3] = glow[j] * list[k + 2] * light;
    }
    this.pen.putImageData(img, 0, 0);
  }
};

// src/edge.js
var STEP = 3;
var NEAR2 = 6;
var DEEP = 16;
var smooth2 = (t) => {
  t = Math.max(0, Math.min(1, t));
  return t * t * (3 - 2 * t);
};
var ROUND = [5.8, 4.9, 4.2, 3.7, 3.3, 2.9, 2.4, 1.9, 1.1];
function pullOf(o) {
  const { at } = bendTable(o), list = [];
  let D = 0;
  for (let d = 0; D < o.bezel; d += 0.25) {
    while (D < o.bezel && D + at(D) < d) D += 0.05;
    list.push(D - d);
  }
  return (d) => {
    const i = Math.floor(d * 4), a = list[i];
    return d < 0 || i >= list.length - 1 ? 0 : a + (list[i + 1] - a) * (d * 4 - i);
  };
}
var Edge = class {
  /** veil: a layer of the bar that is cut to the outline of the drop. */
  constructor(veil) {
    this.skin = make("lg-skin", veil);
    this.wash = make("lg-wash", this.skin);
    this.id = nextId();
    this.soft = this.sheet(this.skin);
    this.lines = this.sheet(veil);
    this.X = [];
    this.Y = [];
    this.N = [];
    this.M = [];
  }
  // A page has rules for its own pictures, and these must not get any of that: what is said here is said in `style`.
  sheet(parent) {
    const el = node("svg", { "aria-hidden": "true" }, parent);
    el.style.cssText = "position:absolute;inset:0;width:100%;height:100%;max-width:none;margin:0;padding:0;overflow:visible;display:block;transform:none;transition:none;animation:none";
    return el;
  }
  line(parent, style) {
    const el = node("path", {}, parent);
    el.style.cssText = "fill:none;stroke:none;stroke-linejoin:round;stroke-dasharray:none;transition:none;animation:none;" + style;
    return el;
  }
  /** Takes its look from the pane: the same colour, the same light. */
  fit({ o, b, tint }) {
    const S = o.scale || 1, { h, r } = b, key = [b.w, h, r, S, o.rim, o.shine, o.glow, o.shade, o.back, o.side].join();
    this.wash.style.background = tint.style.background;
    this.wash.style.setProperty("--lg-more", tint.style.getPropertyValue("--lg-more"));
    if (this.key === key) return;
    this.key = key;
    this.S = S;
    this.soft.replaceChildren();
    this.lines.replaceChildren();
    const g = node("linearGradient", { id: this.id, gradientUnits: "userSpaceOnUse", x1: 0, x2: 0, y1: 0, y2: h }, node("defs", {}, this.lines));
    const stop2 = (y, v) => node("stop", { offset: y / h, "stop-color": "#fff", "stop-opacity": v.toFixed(3) }, g), steps = [0, 0.1, 0.22, 0.36, 0.52, 0.72, 1], lit = (t) => o.side + (1 - o.side) * (1 - t) ** 1.6;
    for (const t of steps) stop2(t * r, lit(t));
    for (const t of [...steps].reverse()) stop2(h - t * r, lit(t) * o.back);
    const light = `stroke:url(#${this.id});`, glow2 = Math.min(1, o.glow), shine = Math.min(1, o.shine);
    let all3 = 0;
    this.strokes = [];
    if (glow2) for (const e of ROUND) {
      const want = glow2 * Math.exp(-((Math.max(0, e - 1.1) / 2.8) ** 2)), a2 = 1 - (1 - want) / (1 - all3);
      all3 = want;
      this.strokes.push(this.line(this.soft, `${light}stroke-opacity:${a2.toFixed(3)};stroke-width:${(e * 2 * S).toFixed(2)}px`));
    }
    this.hair = this.line(this.lines, `stroke:#000;stroke-opacity:${o.shade};stroke-width:${(1.1 * S).toFixed(2)}px`);
    const a = glow2 ? 0.55 : 0.4;
    this.hues = ["255,84,70", "96,226,255", "84,120,255", "255,208,72"].map((c) => this.line(this.lines, `fill:rgb(${c});fill-opacity:${a}`));
    this.thin = shine ? this.line(this.lines, `${light}stroke-opacity:${Math.min(1, shine * 1.6).toFixed(3)};stroke-width:${(1.15 * o.rim * S).toFixed(2)}px`) : null;
    this.at = 0.75 * o.rim * S;
  }
  /** The outline of the bar as points, with the way in at each of them. Far from the drop only as many as will do. */
  walk({ w, h, r }, d, step) {
    const { X, Y, N: N2, M } = this, m = step + 1, L = d.x - m, R = d.x + d.w + m, T = d.y - m, B = d.y + d.h + m;
    let n = 0;
    const put = (x, y, nx, ny) => {
      X[n] = x;
      Y[n] = y;
      N2[n] = nx;
      M[n++] = ny;
    };
    const run2 = (from, to, lo, hi, round2, near, at) => {
      at(from);
      const s = Math.sign(to - from);
      if (near) for (const [a, b] of [[lo, lo + m + round2], [hi - m - round2, hi]].slice(0, 2).sort((p, q) => s * (p[0] - q[0]))) {
        const k = Math.max(1, Math.ceil((b - a) / step));
        for (let i = 0; i <= k; i++) {
          const v = s > 0 ? a + (b - a) * i / k : b - (b - a) * i / k;
          if ((v - from) * s > 0 && (to - v) * s > 0) at(v);
        }
      }
      at(to);
    };
    const bow2 = (cx, cy, a) => {
      const near = cx + r > L && cx - r < R && cy + r > T && cy - r < B, k = near ? Math.max(2, Math.ceil(r * 1.571 / step)) : 3;
      for (let i = 1; i < k; i++) {
        const q = a + Math.PI / 2 * (i / k), c = Math.cos(q), s = Math.sin(q);
        put(cx + c * r, cy + s * r, -c, -s);
      }
    };
    run2(r, w - r, L, R, d.rx, T < 0 && B > 0, (x) => put(x, 0, 0, 1));
    bow2(w - r, r, -Math.PI / 2);
    run2(r, h - r, T, B, d.ry, L < w && R > w, (y) => put(w, y, -1, 0));
    bow2(w - r, h - r, 0);
    run2(w - r, r, L, R, d.rx, T < h && B > h, (x) => put(x, h, 0, -1));
    bow2(r, h - r, Math.PI / 2);
    run2(h - r, r, T, B, d.ry, L < 0 && R > 0, (y) => put(0, y, 1, 0));
    bow2(r, r, Math.PI);
    return n;
  }
  /** drop: where it is in the bar, s: its lens, k: how far it is up, hue: px its colours part. */
  draw(pane, drop, s, scale, k, hue) {
    var _a;
    this.fit(pane);
    const { X, Y, N: N2, M, skin } = this, n = this.walk(pane.b, drop, STEP * Math.sqrt(scale)), z = scale * s.z, sx = drop.w / s.W, sy = drop.h / s.H, cx = drop.x, cy = drop.y, q = { x: 0, y: 0 };
    const f = (v) => v.toFixed(2), out = { x: 0, y: 0, d: 0 };
    const seen = (i, e, aside) => {
      const x = X[i] + N2[i] * e, y = Y[i] + M[i] * e, d = boxField((x - cx) / sx, (y - cy) / sy, s.W, s.H, s.R, q), c = s.pull(d) * k;
      out.x = x + (q.x * c + q.y * aside) * sx;
      out.y = y + (q.y * c - q.x * aside) * sy;
      out.d = d;
      return out;
    };
    let edge = "", thin = "";
    const P = new Float64Array(n * 2), D = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const p = seen(i, 0, 0);
      P[i * 2] = p.x;
      P[i * 2 + 1] = p.y;
      D[i] = p.d;
      edge += (i ? "L" : "M") + f(p.x) + " " + f(p.y);
      if (this.thin) {
        seen(i, this.at, 0);
        thin += (i ? "L" : "M") + f(out.x) + " " + f(out.y);
      }
    }
    edge += "z";
    skin.style.clipPath = `path("${edge}")`;
    for (const e of this.strokes) e.setAttribute("d", edge);
    this.hair.setAttribute("d", edge);
    (_a = this.thin) == null ? void 0 : _a.setAttribute("d", thin + "z");
    const paths = ["", "", "", ""], a = hue * z;
    if (a > 0.05) for (const [way, o] of [[1, 0], [-1, 2]]) {
      let there = [], back = [], kind2 = -1;
      const end = () => {
        if (there.length > 1) paths[o + kind2] += `M${there.join("L")}L${back.reverse().join("L")}z`;
        there = [];
        back = [];
      };
      for (let i = 0; i < n; i++) {
        if (D[i] < -STEP * 2 || D[i] > DEEP * z) {
          end();
          continue;
        }
        const p = seen(i, 0, way * a * (1 - smooth2((D[i] / z - NEAR2) / (DEEP - NEAR2)))), x = P[i * 2], y = P[i * 2 + 1], now = (p.x - x) * N2[i] + (p.y - y) * M[i] > 0 ? 1 : 0;
        const here = f(x) + " " + f(y), off = f(p.x) + " " + f(p.y);
        if (now !== kind2 && there.length) {
          there.push(here);
          back.push(off);
          end();
        }
        kind2 = now;
        there.push(here);
        back.push(off);
      }
      end();
    }
    this.hues.forEach((e, i) => e.setAttribute("d", paths[i]));
  }
};

// src/water.js
var water = {
  lag: 0.039,
  // s, how long ago "a moment ago" is
  pull: 107,
  // px/s of difference that already pull it quite hard
  long: 0.21,
  flat: 0.35,
  // speeding up: at most this much longer, and this much flatter
  short: 0.26,
  tall: 0.24,
  // braking: at most this much shorter, and this much taller
  skin: 14.9,
  calm: 0.89,
  // the spring of its skin: how quickly it gives, how little it wobbles after
  tail: 1.2,
  // its front stays with the hand and its tail trails: 1 for exactly that
  land: 0.875,
  // on its own it overshoots a little: 1 for not at all
  keep: 0.5,
  // how much of the hand's speed it has when it is thrown
  size: 130
  // px; a larger drop gives no more than one of this size
};
var ease2 = (dt, time) => 1 - Math.exp(-dt / time);
var Water = class {
  constructor() {
    this.x = new Spring();
    this.y = new Spring();
    this.ex = new Spring();
    this.ey = new Spring();
    this.calm();
  }
  /** Round, still, and with no memory of having moved. */
  calm() {
    this.ex.jump(0);
    this.ey.jump(0);
    this.was = { x: this.x.x, y: this.y.x };
    this.hand = null;
    this.v = this.v1 = this.v2 = this.wx = this.wy = 0;
  }
  jump(x, y) {
    this.x.jump(x);
    this.y.jump(y);
    this.calm();
  }
  /** Sends it to (x, y). In a hand it goes along at once, on its own it flies there. */
  aim(x, y, inHand) {
    if (inHand) {
      this.hand ||= { x: 0, y: 0 };
      this.x.x += x - this.x.to;
      this.y.x += y - this.y.to;
    } else if (this.hand) {
      this.x.v += this.hand.x * water.keep;
      this.y.v += this.hand.y * water.keep;
      this.hand = null;
    }
    this.x.to = x;
    this.y.to = y;
  }
  /** `speed` is how quickly it flies, `stretch` how much it gives: 0 for a stone, 1 for water. `scale`: how much larger than usual everything is. */
  step(dt, speed, stretch = 1, scale = 1) {
    const { x, y, ex, ey, was, hand } = this, c = water;
    x.step(dt, speed, c.land);
    y.step(dt, speed, c.land);
    const vx = (x.x - was.x) / dt, vy = (y.x - was.y) / dt, v = this.v = Math.hypot(vx, vy);
    was.x = x.x;
    was.y = y.x;
    if (hand) {
      const f = ease2(dt, 0.03);
      hand.x += (vx - hand.x) * f;
      hand.y += (vy - hand.y) * f;
    }
    if (v > 30 * scale) {
      const f = ease2(dt, 0.024);
      this.wx += (vx / v - this.wx) * f;
      this.wy += (vy / v - this.wy) * f;
    }
    this.v1 += (v - this.v1) * ease2(dt, c.lag);
    this.v2 += (this.v1 - this.v2) * ease2(dt, c.lag);
    const k = Math.tanh((this.v1 - this.v2) / (c.pull * scale)) * stretch, along = k * (k > 0 ? c.long : c.short), across2 = -k * (k > 0 ? c.flat : c.tall);
    const n = this.wx ** 2 + this.wy ** 2, p = n ? this.wx ** 2 / n : 1;
    ex.to = along * p + across2 * (1 - p);
    ey.to = along * (1 - p) + across2 * p;
    ex.step(dt, c.skin, c.calm);
    ey.step(dt, c.skin, c.calm);
  }
  /** What it fills now if it is w x h at rest. x and y are its middle. */
  box(w, h, scale = 1) {
    const size = water.size * scale, W = w + this.ex.x * Math.min(w, size), H = h + this.ey.x * Math.min(h, size), d = water.tail / 2;
    return { x: this.x.x - this.wx * (W - w) * d, y: this.y.x - this.wy * (H - h) * d, w: W, h: H };
  }
  still() {
    return this.x.still() && this.y.still() && this.ex.still(2e-3) && this.ey.still(2e-3) && this.v2 < 12;
  }
};

// src/drop.js
var dropDefaults = {
  // A narrow rim that is turned up a little. It draws in what lies around it, and the rest of the drop is as flat as a window.
  bezel: 14,
  depth: 9,
  gap: 22,
  ior: 1.5,
  profile: "lip",
  zoom: 1.13,
  // how much larger the label under it gets
  smear: 1,
  // how far the rim draws out a label or a badge it passes over
  veil: 1,
  // how much of its bar's colour stays in it
  frost: 1,
  // and how much of the bar's frost. Both 0: as clear as water
  blur: 0,
  saturate: 1,
  rainbow: 1.1,
  // px the colours part along the rim while it is still
  rush: 2.4,
  // times more than that at full speed
  glint: 0,
  // how bright the pieces of a rainbow are that run along the rim while it travels
  light: 0,
  shine: 0.26,
  glow: 0,
  rim: 1,
  shade: 0.27,
  back: 1,
  side: 0,
  grow: 0.16,
  // how much it gains on every side when it lifts, as a part of its height
  wide: 1.33,
  // and this many times more at its ends
  speed: 16.6,
  // how quickly it flies to another place
  stretch: 1,
  // how much it gives on the way: 0 for a stone, 1 for water
  fine: 0,
  melt: 0,
  // px of map per px of glass, and the last blur in px of the screen: a rim that bends hard needs more of both
  scale: 1
  // makes everything above that is in px larger
};
var STEP2 = 10;
var ROOM = 80;
var BLEED = 4;
var CLEAR = 0.4;
var VIVID = 0.4;
var STRIP = 22;
var SPARE = 1.24;
var dpr = () => Math.min(3, Math.max(1, window.devicePixelRatio || 1));
var flown = /* @__PURE__ */ new Set();
function rehearse(drop, ink2, night) {
  if (config.engine !== "live" || calm()) return;
  const { o, host, pane } = drop, w = ink2 ? drop.w.to : 56, h = ink2 ? drop.h.to : 40, W = ink2 ? host.clientWidth : 200, H = ink2 ? host.clientHeight : 60;
  const kind2 = [o.rainbow > 0, o.glint > 0, o.blur > 0, !!ink2, !!night, w * h > 9e3, pane && [pane.o.blur * o.frost > 0, pane.o.rainbow > 0, pane.o.zoom !== 1]].join();
  if (flown.has(kind2)) return;
  flown.add(kind2);
  atRest(() => {
    const stage = make("lg-stage", document.documentElement), d = new Drop(stage, { ...o, scale: ink2 ? o.scale : 1 }), at = { x: ink2 ? drop.m.x.to - w / 2 : 24, y: ink2 ? drop.m.y.to - h / 2 : 10, w, h };
    stage.setAttribute("aria-hidden", "true");
    Object.assign(stage.style, { width: W + "px", height: H + "px" });
    const bar = pane && new pane.constructor(stage, { ...pane.o, radius: pane.b.r });
    if (bar) d.lie(bar);
    if (ink2) {
      const p = ink2.cloneNode(true);
      p.style.display = "";
      d.print(p, night);
    }
    d.aim(at, drop.radius ?? 20);
    d.lift(true);
    setTimeout(() => d.aim({ ...at, x: at.x + (at.x + w * 2 < W ? w : -w) }, drop.radius ?? 20), 120);
    setTimeout(() => {
      d.onrest = () => {
        d.destroy();
        bar == null ? void 0 : bar.destroy();
        stage.remove();
      };
      d.lift(false);
    }, 380);
  });
}
var Room = class {
  constructor(window2) {
    this.el = make("lg-room", window2);
    this.space = make("lg-space", this.el);
  }
  fit(host) {
    const w = host.clientWidth, h = host.clientHeight;
    Object.assign(this.space.style, { width: w + "px", height: h + "px" });
    Object.assign(this.el.style, { width: w + ROOM * 2 + "px", height: h + ROOM * 2 + "px" });
  }
  /** The window has its middle at (cx, cy), and (x, y) from its own corner. It is stretched by sx and sy. */
  stay(cx, cy, sx, sy, x, y) {
    const left = x - (cx + ROOM) / sx, top = y - (cy + ROOM) / sy, l = Math.round(left), t = Math.round(top);
    Object.assign(this.el.style, { left: l + "px", top: t + "px", transform: `translate(${(left - l).toFixed(3)}px,${(top - t).toFixed(3)}px) scale(${(1 / sx).toFixed(5)},${(1 / sy).toFixed(5)})` });
  }
};
var Drop = class {
  /** onframe(rect, lift) is called whenever the drop is drawn. rect: { x, y, w, h, rx, ry }, in host px. */
  constructor(host, options, onframe) {
    this.host = host;
    this.o = { ...dropDefaults, ...options };
    this.onframe = onframe;
    this.rest = make("lg-rest", host);
    this.el = make("lg-drop", host);
    this.view = make("lg-view", this.el);
    this.top = make("lg-top", host);
    this.light = make("lg-light", this.top);
    this.bent = make("lg-bent", this.view);
    [this.rest, this.el, this.top].forEach((e) => e.setAttribute("aria-hidden", "true"));
    if (config.engine === "copy") {
      this.room = new Room(this.bent);
      this.space = this.room.space;
      this.ghost = make("lg-ghost");
      this.fit();
    }
    this.shapes = /* @__PURE__ */ new Map();
    this.inks = [];
    this.rush = this.gleam = 0;
    this.m = new Water();
    this.w = new Spring();
    this.h = new Spring();
    this.up = new Spring();
    this.draw();
  }
  /**
   * The pane of glass it lies in. Seen through one lens, the page and the edge of the pane would be bent alike, and the
   * edge would cut what is bent in two. So each gets its own. The drop lies under the pane, and the pane opens above it:
   * the drop bends the page itself, as frosted as the pane is. Above that comes the veil, the pane's colour with its
   * edge, see edge.js. Where the drop has a copy of the page, it simply covers the pane.
   */
  lie(pane) {
    this.pane = pane;
    pane.drop = this;
    this.veil = make("lg-veil");
    this.edge = new Edge(this.veil);
    this.arrange();
  }
  /** Is its glass drawn by a shader, together with that of its pane, see bed.js, or by itself, see groove.js? */
  get drawn() {
    var _a;
    return !!this.lent || !!((_a = this.pane) == null ? void 0 : _a.bed);
  }
  lend(on) {
    var _a;
    if (!!this.lent === on) return;
    this.lent = on;
    this.bent.style.display = on ? "none" : "";
    if (on) {
      (_a = this.mirror) == null ? void 0 : _a.destroy();
      this.mirror = null;
    }
    this.forget();
    this.draw();
  }
  /** Does it lie under its pane? In Chromium, and where the glass is drawn on the picture, see bed.js. */
  get deep() {
    var _a;
    return config.engine === "live" || !!((_a = this.pane) == null ? void 0 : _a.bed);
  }
  /** The pane may go from one way to the other. */
  arrange() {
    var _a;
    if (!this.veil) return;
    const { deep } = this;
    this.el.style.zIndex = deep ? -2 : "";
    if (deep) this.rest.before(this.veil);
    else this.el.after(this.veil);
    if (config.engine === "live") return;
    this.bent.style.display = deep ? "none" : "";
    (_a = this.mirror) == null ? void 0 : _a.destroy();
    this.mirror = null;
    this.spot = null;
    this.forget();
    this.draw();
  }
  /** What stays in it of the glass of its pane. */
  get glass() {
    const { o, pane } = this, p = pane == null ? void 0 : pane.o;
    return { blur: visible(o.blur * o.scale + (p ? p.blur * o.frost : 0)), saturate: o.saturate * (1 + (((p == null ? void 0 : p.saturate) ?? 1) - 1) * VIVID), bright: (p == null ? void 0 : p.bright) ?? 1 };
  }
  /** Lying down it looks like the rest of the pane. It has its own look before it has grown over the edge of it. */
  open(k, rect, hue) {
    var _a;
    const { pane, now: s, veil, o } = this, t = Math.min(1, k / CLEAR), h = t * t * (3 - 2 * t);
    veil.style.clipPath = rect ? `path("${boxPath({ ...rect, x: rect.x + SPILL, y: rect.y + SPILL })}")` : "";
    if (rect) {
      veil.style.opacity = pane.tint.style.opacity;
      this.edge.wash.style.opacity = (1 - (1 - o.veil) * h).toFixed(3);
      this.edge.draw(pane, rect, s, o.scale, k, hue);
    }
    if (!this.deep) return;
    const { lens, tint, light, halo, b: { w, h: H } } = pane;
    if (pane.bed) {
      if (this.spot) this.spot.there = h;
    } else lens == null ? void 0 : lens.hole((_a = s.lens) == null ? void 0 : _a.map, s.W, s.H, rect, h);
    cut(tint, rect, 0, 0, w, H);
    cut(light, rect, -halo, -halo, w + halo * 2, H + halo * 2);
  }
  /**
   * A layer of the host with something printed on it. It is seen only through the drop, and it lies right under the
   * glass, so it bends in a way of its own, see print.js. `night`: the host is dark.
   */
  print(ink2, night) {
    var _a;
    // The print is rebuilt on resize. Avoid flushing layout after the transform on every tick.
    this.printSize = { w: this.host.clientWidth, h: this.host.clientHeight };
    this.inks.forEach((e) => e.remove());
    this.inks = [ink2];
    if (this.room) {
      this.sheets ||= [0, 1].map(() => make("lg-sheet"));
      this.desks ||= this.sheets.map((e) => new Room(e));
      this.top.prepend(...this.sheets);
      this.inks.push(ink2.cloneNode(true));
      this.desks.forEach((d, i) => d.space.append(this.inks[i]));
      this.fit();
    } else {
      this.host.insertBefore(ink2, this.top);
      if (this.placed) rehearse(this, ink2, night);
    }
    const other = this.night !== night;
    this.night = night;
    for (const s of this.shapes.values()) {
      if (other) {
        (_a = s.print) == null ? void 0 : _a.destroy();
        s.print = null;
      }
      this.paper(s);
    }
    if (this.now) {
      this.wear(this.now);
      if (this.seen) this.draw();
    }
  }
  /** Puts the print behind the lens for this shape. */
  wear({ W, H, R, print: p }) {
    const { sheets, inks } = this;
    if (!inks.length || !p) return;
    if (!sheets) {
      inks[0].style.filter = p.url;
      return;
    }
    const k = p.small, deep = p.rim / k, box = (by) => boxPath({ x: by * k, y: by * k, w: (W - by * 2) * k, h: (H - by * 2) * k, rx: Math.max(0, R - by) * k, ry: Math.max(0, R - by) * k });
    sheets[0].style.clipPath = `inset(${(deep - 1).toFixed(2)}px round ${Math.max(0, R - deep + 1).toFixed(2)}px)`;
    Object.assign(sheets[1].style, { right: "auto", bottom: "auto", width: W * k + "px", height: H * k + "px", borderRadius: 0, transformOrigin: "0 0", transform: `scale(${1 / k})`, clipPath: `path(evenodd,"${box(INSET * this.o.scale)}${box(deep)}")`, filter: p.url });
  }
  /** Shows what is printed, or hides it: then the labels themselves are back. */
  printed(on) {
    this.inks.forEach((e) => {
      e.style.display = on ? "" : "none";
    });
    this.inked = on;
    if (!on && !this.seen) {
      this.wide = false;
      this.top.style.display = "none";
    }
  }
  /** The lens for what is printed. */
  paper(s) {
    if (s.print || !this.inks.length || config.engine === "none") return;
    s.print = new Print(s, this.o.scale * s.z, this.night);
  }
  fit() {
    var _a, _b;
    (_a = this.room) == null ? void 0 : _a.fit(this.host);
    (_b = this.desks) == null ? void 0 : _b.forEach((d) => d.fit(this.host));
  }
  /** Where it should lie, in px from the host's top left corner. `inHand`: something carries it, so it goes along at once. */
  aim({ x, y, w, h }, radius, inHand) {
    this.m.aim(x + w / 2, y + h / 2, inHand);
    this.w.to = w;
    this.h.to = h;
    if (radius !== void 0) this.radius = radius;
    if (!this.placed || calm()) return this.jump();
    animate(this);
  }
  jump() {
    this.placed = true;
    this.m.jump(this.m.x.to, this.m.y.to);
    this.w.jump(this.w.to);
    this.h.jump(this.h.to);
    if (calm()) this.up.jump(0);
    this.busy = false;
    this.draw();
  }
  lift(on) {
    this.up.to = on && !calm() ? 1 : 0;
    animate(this);
  }
  get lifted() {
    return this.up.to === 1;
  }
  /** The left edge of the place it is meant for. */
  get goal() {
    return this.m.x.to - this.w.to / 2;
  }
  /** How far it still has to go, px. */
  get left() {
    const { x, y } = this.m;
    return Math.hypot(x.x - x.to, y.x - y.to);
  }
  tick(dt) {
    var _a;
    const { m, w, h, up, o } = this;
    m.step(dt, o.speed, o.stretch, o.scale);
    w.step(dt, o.speed, 1);
    h.step(dt, o.speed, 1);
    up.step(dt, 24, 1);
    const v = Math.min(1, m.v / (700 * o.scale));
    this.rush += (v - this.rush) * (1 - Math.exp(-dt * (v > this.rush ? 22 : 7)));
    const go = o.glint ? 1 - Math.exp(-(m.v + Math.abs(up.v) * 24 * o.scale) / (170 * o.scale)) : 0;
    this.gleam += (go - this.gleam) * (1 - Math.exp(-dt * (go > this.gleam ? 20 : 5)));
    const rest2 = m.still() && w.still() && h.still() && up.still(2e-3) && (this.rush < 0.02 && this.gleam < 0.01 || !up.to);
    if (rest2) {
      m.jump(m.x.to, m.y.to);
      for (const s of [w, h, up]) s.jump(s.to);
      this.rush = this.gleam = 0;
    }
    this.busy = !rest2;
    this.draw();
    if (rest2 && !up.still(2e-3)) this.busy = true;
    else if (rest2) (_a = this.onrest) == null ? void 0 : _a.call(this);
    return this.busy;
  }
  /** What it gains on each side when it is up, px. */
  get gain() {
    const y = this.h.to * this.o.grow;
    return { x: y * this.o.wide, y };
  }
  /**
   * Makes the lens for a drop that is w x h when it is up, or takes it from the shelf.
   * Stretching is done by scaling, as water does it: the rim gets thinner where the drop is
   * flat. Items of different widths get a lens for every STEP px between them.
   */
  shape(w, h, radius) {
    var _a;
    const copy = config.engine === "copy", z = copy ? SPARE : 1;
    const W = Math.ceil(w * z / 2) * 2, H = Math.ceil(h * z / 2) * 2, R = Math.min(radius * z, W / 2, H / 2), key = W + "x" + H + "x" + R.toFixed(1);
    let s = this.shapes.get(key);
    if (!s) {
      const a = this.o, q = a.scale * z, o = { ...a, bezel: Math.min(a.bezel * q, W / 2, H / 2), depth: a.depth * q, gap: a.gap * q }, strip2 = { bezel: Math.min(o.bezel, STRIP * q) };
      const lens = config.engine === "none" || this.drawn ? null : new Lens(), k = a.fine || Math.min(2, dpr());
      let pad = BLEED, shaped = false;
      if (lens) {
        const turn = o.rainbow && !(copy && !this.mirror) ? boxTurn(W, H, R, strip2, k, BLEED, !copy) : null, map = boxBend(W, H, R, { ...o, zoom: 1 }, k, BLEED, !copy);
        pad += Math.ceil(map.out);
        shaped = map.shaped;
        lens.set(map, W, H, { turn, pad, blur: copy && this.glass.blur ? this.glass.blur * z : null, melt: Math.max(0.4, a.melt / dpr()) });
      }
      s = { W, H, R, o, lens, pad, band: bandOf(W, H, strip2), pull: pullOf(o), shaped, light: boxLight(W / z, H / z, R / z, a, dpr(), true), z, key };
      this.shapes.set(key, s);
      this.paper(s);
      if (this.shapes.size > 40) {
        const [old] = this.shapes.keys();
        if (old !== ((_a = this.now) == null ? void 0 : _a.key)) {
          this.drown(this.shapes.get(old));
          this.shapes.delete(old);
        }
      }
    }
    return s;
  }
  /** The lens for an item. `now` is the width the drop has while it comes from a wider or a narrower one. */
  lensFor(w, h, r, now = w) {
    const y = h * this.o.grow;
    return this.shape((Math.abs(now - w) < 1 ? w : Math.ceil(now / STEP2) * STEP2) + y * this.o.wide * 2, h + y * 2, r + y);
  }
  /** Makes the lenses a flight will need before it starts. */
  warm(sizes) {
    const list = sizes.map((s) => [s.w, s.h, s.r]), all3 = sizes.map((s) => s.w), least = Math.min(...all3), most = Math.max(...all3);
    if (most - least > 1) for (let k = Math.ceil(least / STEP2) * STEP2; k < most + STEP2 - 1; k += STEP2) list.push([sizes[0].w, sizes[0].h, sizes[0].r, k]);
    clearTimeout(this.later);
    const next = () => {
      const t = performance.now();
      while (list.length && performance.now() - t < 6) this.lensFor(...list.shift());
      if (list.length) this.later = setTimeout(next, 30);
    };
    this.later = setTimeout(next, 120);
  }
  use(s) {
    var _a, _b, _c;
    const g = this.glass, look3 = g.blur + " " + g.saturate + " " + g.bright;
    if (this.now === s && this.look === look3) return;
    this.now = s;
    this.look = look3;
    for (const e of [this.el, this.top]) Object.assign(e.style, { width: s.W + "px", height: s.H + "px", borderRadius: s.R + "px" });
    this.wear(s);
    this.bent.style.inset = -s.pad + "px";
    this.view.classList.toggle("lg-shaped", !!(s.lens && s.shaped));
    setLight(this.light, s.light);
    if (s.z !== 1) {
      const { out } = s.light;
      Object.assign(this.light.style, { right: "auto", bottom: "auto", left: -out * s.z + "px", top: -out * s.z + "px", width: s.W / s.z + out * 2 + "px", height: s.H / s.z + out * 2 + "px", transformOrigin: "0 0", transform: `scale(${s.z})` });
    }
    if (this.o.glint) (this.glint ||= new Glint(this.top)).fit(s.W / s.z, s.H / s.z, s.R / s.z, this.o.scale, dpr());
    this.k = -1;
    this.hue = -1;
    if (this.drawn) return;
    if (this.room) {
      (_a = s.lens) == null ? void 0 : _a.frost(g.blur * s.z);
      this.bent.style.filter = filterCss({ blur: 0, saturate: this.o.saturate }, ((_b = s.lens) == null ? void 0 : _b.url) || "");
    } else setBackdrop(this.bent, filterCss(g, ((_c = s.lens) == null ? void 0 : _c.url) || ""));
  }
  draw() {
    var _a, _b, _c, _d, _e, _f, _g, _h;
    if (!this.placed) return;
    const { m, w, h, o } = this, up = Math.max(0, this.up.x), k = Math.min(1, up), g = this.gain;
    const { x: cx, y: cy, w: ww, h: hh } = m.box(w.x + g.x * 2 * up, h.x + g.y * 2 * up, o.scale);
    this.use(this.lensFor(w.to, h.to, this.radius ?? 1e3, w.x));
    const s = this.now, sx = ww / s.W, sy = hh / s.H;
    const put = (e, W, H) => {
      e.style.transform = `translate(${(cx - W / 2).toFixed(2)}px,${(cy - H / 2).toFixed(2)}px) scale(${(ww / W).toFixed(4)},${(hh / H).toFixed(4)})`;
    };
    put(this.el, s.W, s.H);
    put(this.top, s.W, s.H);
    put(this.rest, w.to, h.to);
    if (this.lying !== s.key + this.radius) {
      this.lying = s.key + this.radius;
      Object.assign(this.rest.style, { width: w.to + "px", height: h.to + "px", borderRadius: (this.radius ?? 1e3) + "px" });
    }
    const seen = k > 4e-3;
    const woke = seen && !this.seen;
    const pane = (this.mirror || this.deep) && this.pane, bed = pane == null ? void 0 : pane.bed, box = { x: cx - ww / 2, y: cy - hh / 2, w: ww, h: hh, rx: s.R * sx, ry: s.R * sy };
    if (seen !== this.seen) {
      this.seen = seen;
      this.el.style.display = seen ? "block" : "none";
      if (this.veil) Object.assign(this.veil.style, { display: seen && pane ? "block" : "none" });
      if (!seen) {
        if (pane) this.open(0, null);
        this.light.style.opacity = 0;
        (_a = this.glint) == null ? void 0 : _a.draw(0, 0);
      }
    }
    const open3 = seen || !!(this.desks && this.inked);
    if (open3 !== this.wide) {
      this.wide = open3;
      this.top.style.display = open3 ? "block" : "none";
    }
    const hue = o.rainbow * k * (1 + (o.rush - 1) * this.rush);
    if (bed) {
      const { blur, saturate, bright } = this.glass;
      this.spot = seen ? { box, shape: s, k, hue: hue * o.scale * s.z, blur, saturate, bright, there: 0 } : null;
      bed.soon();
    }
    if (open3) (_b = s.print) == null ? void 0 : _b.draw(box, this.printSize, o.smear * k);
    this.rest.style.opacity = (1 - k).toFixed(3);
    if (seen) {
      this.light.style.opacity = k.toFixed(3);
      this.el.style.setProperty("--lg-up", k.toFixed(3));
      if (pane) this.open(k, box, hue * 2);
      if (Math.abs(k - this.k) > 4e-3 || k === 1 && this.k !== 1) {
        this.k = k;
        (_c = s.lens) == null ? void 0 : _c.strength(k);
      }
      if (Math.abs(hue - this.hue) * o.scale > 0.04) {
        this.hue = hue;
        (_d = s.lens) == null ? void 0 : _d.part(hue * o.scale * s.z);
      }
      (_e = this.glint) == null ? void 0 : _e.draw((m.x.x + m.y.x) * 0.4 / this.glint.rim + up * 0.12, o.glint * k * this.gleam);
      if (this.room && !this.drawn) {
        this.room.stay(cx, cy, sx, sy, s.pad + s.W / 2, s.pad + s.H / 2);
        if (woke) (_f = this.mirror) == null ? void 0 : _f.sync();
        if (this.mirror) Object.assign(this.ghost.style, { left: cx - ww / 2 + "px", top: cy - hh / 2 + "px", width: ww + "px", height: hh + "px", borderRadius: `${s.R * sx}px/${s.R * sy}px`, opacity: 1 - k });
      }
    }
    if (open3) (_g = this.desks) == null ? void 0 : _g.forEach((d, i) => {
      const q = i ? s.print.small : 1;
      d.stay(cx, cy, sx / q, sy / q, s.W / 2 * q, s.H / 2 * q);
    });
    (_h = this.onframe) == null ? void 0 : _h.call(this, box, k, s.pad);
  }
  /** Safari and Firefox: a copy of the page under the drop, so it has something to bend. `own`: the source it was given, if any. */
  reflect(source, look3, own) {
    var _a, _b, _c;
    this.fit();
    if (this.bent) this.bent.style.display = source || !this.inks.length ? "" : "none";
    if (!this.space || (((_a = this.mirror) == null ? void 0 : _a.source) || null) === source && (!source || this.mirror.look === (look3 || ""))) return;
    (_b = this.mirror) == null ? void 0 : _b.destroy();
    this.mirror = source ? new Mirror(source, this.space, look3, () => sourceOf(this.host, own), ROOM / 2) : null;
    this.ghost.style.display = source ? "" : "none";
    this.forget();
    this.draw();
    (_c = this.mirror) == null ? void 0 : _c.sync();
  }
  drown(s) {
    var _a, _b;
    (_a = s.lens) == null ? void 0 : _a.destroy();
    (_b = s.print) == null ? void 0 : _b.destroy();
  }
  forget() {
    this.shapes.forEach((s) => this.drown(s));
    this.shapes.clear();
    this.now = null;
  }
  set(o) {
    Object.assign(this.o, o);
    this.forget();
    this.draw();
  }
  destroy() {
    var _a;
    stop(this);
    clearTimeout(this.later);
    this.forget();
    (_a = this.mirror) == null ? void 0 : _a.destroy();
    for (const e of [this.el, this.top, this.rest, ...this.inks, this.veil]) e == null ? void 0 : e.remove();
  }
};
function boxPath({ x, y, w, h, rx, ry }) {
  const n = (v) => v.toFixed(2), a = `a${n(rx)} ${n(ry)} 0 0 1 `;
  return `M${n(x + rx)} ${n(y)}h${n(w - 2 * rx)}${a}${n(rx)} ${n(ry)}v${n(h - 2 * ry)}${a}${n(-rx)} ${n(ry)}h${n(2 * rx - w)}${a}${n(-rx)} ${n(-ry)}v${n(2 * ry - h)}${a}${n(rx)} ${n(-ry)}z`;
}
function cut(el, rect, x = 0, y = 0, w = 0, h = 0) {
  el.style.clipPath = rect ? `path(evenodd,"M-99-99h${(w + 198).toFixed(0)}v${(h + 198).toFixed(0)}h${(-w - 198).toFixed(0)}z${boxPath({ ...rect, x: rect.x - x, y: rect.y - y })}")` : "";
}

// src/sound.js
var fade2 = (hz) => 1 / (0.043 * hz + 14e-4 * hz ** 1.5);
var bubble = (at, hz, jump, soon2, loud, side = 0) => ({ at, hz, jump, soon: soon2, loud, side });
var SOUNDS = {
  // one drop: it comes loose, it comes home, it lands under another tab. First it touches the water, then it pulls a bubble under
  drop: (any3) => {
    const all3 = [bubble(0, any3(3400, 4200), 0, 0.01, 0.05), bubble(0.011, any3(570, 690), any3(0.45, 0.65), 0.012, 1)];
    if (any3(0, 1) < 0.65) all3.push(bubble(any3(0.08, 0.16), any3(1500, 2300), any3(0.4, 0.8), 6e-3, any3(0.1, 0.24), any3(-0.5, 0.5)));
    return all3;
  },
  // the letters are struck and fly apart
  splash: (any3) => {
    const all3 = [bubble(0, any3(330, 380), 0.35, 0.03, 1), bubble(any3(0.04, 0.065), any3(470, 550), 0.35, 0.018, 0.6, any3(-0.3, 0)), bubble(any3(0.085, 0.12), any3(640, 740), 0.4, 0.013, 0.42, any3(0, 0.3))];
    for (let i = 0, t = 0.015; i < 9; i++) {
      t += any3(0.018, 0.055);
      all3.push(bubble(t, 950 * any3(1, 1.7) ** 2, any3(0.4, 0.9), 6e-3, any3(0.2, 0.5) * 0.9 ** i, any3(-0.8, 0.8)));
    }
    return all3;
  },
  // water on its way: one small bubble, and it takes many of them
  trickle: (any3) => [bubble(0, 820 * any3(1, 1.75) ** 2, any3(0.3, 0.8), 7e-3, any3(0.35, 1) ** 2)]
};
function pour(deck2, to, list, when, { loud = 1, pitch = 1, pan = 0 } = {}, gone = () => {
}) {
  var _a;
  for (const b of list) {
    const at = when + b.at, hz = b.hz * pitch, dies = fade2(hz), o = deck2.createOscillator(), g = deck2.createGain(), p = (_a = deck2.createStereoPanner) == null ? void 0 : _a.call(deck2), end = p ? g.connect(p) : g;
    o.frequency.setValueAtTime(hz, at);
    o.frequency.setTargetAtTime(hz * (1 + b.jump), at, b.soon);
    o.detune.setValueAtTime(0, at);
    o.detune.linearRampToValueAtTime(3e3, at + dies * 8);
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(b.loud * loud, at + 1e-3);
    g.gain.setTargetAtTime(0, at + 1e-3, dies);
    if (p) p.pan.value = Math.max(-1, Math.min(1, pan + b.side));
    o.connect(g);
    end.connect(to);
    o.onended = () => {
      end.disconnect();
      gone();
    };
    o.start(at);
    o.stop(at + dies * 8);
  }
  return list.length;
}
var echoes = /* @__PURE__ */ new Map();
function echo(rate, ear) {
  const key = rate + "/" + ear, n = Math.round(rate * 0.55);
  let x = echoes.get(key), soft2 = 0;
  if (x) return x;
  echoes.set(key, x = new Float32Array(n));
  for (let i = Math.round(rate * 4e-3); i < n; i++) {
    const t = i / n;
    soft2 += (Math.random() * 2 - 1 - soft2) * (0.05 + 0.5 * (1 - t) ** 3);
    x[i] = soft2 * Math.exp(-7 * t);
  }
  for (const [ms, much] of ear ? [[9, 0.5], [17, -0.34], [31, 0.2]] : [[6, 0.5], [21, -0.34], [27, 0.2]]) x[Math.round(ms / 1e3 * rate)] += much * 4;
  return x;
}
function tiles(deck2) {
  const rate = deck2.sampleRate, b = deck2.createBuffer(2, echo(rate, 0).length, rate);
  for (const ear of [0, 1]) b.getChannelData(ear).set(echo(rate, ear));
  return b;
}
function room(deck2, out, echo2 = 0.5) {
  const tub2 = deck2.createGain(), walls = deck2.createConvolver(), far = deck2.createGain();
  walls.buffer = tiles(deck2);
  far.gain.value = echo2;
  tub2.connect(out);
  tub2.connect(walls).connect(far).connect(out);
  return tub2;
}
var USUAL = 48e3;
var TOP = 0.75;
var LATE = 300;
var MANY = 48;
var level = 0;
var deck = null;
var master = null;
var tub = null;
var voices = 0;
var rest = 0;
var wired2 = false;
var early = [];
Object.defineProperty(config, "sound", { enumerable: true, get: () => level, set(v) {
  level = Math.max(0, Math.min(1, +v || 0));
  master == null ? void 0 : master.gain.setTargetAtTime(level * TOP, deck.currentTime, 0.03);
  if (!level || wired2 || typeof window === "undefined") return;
  wired2 = true;
  for (const n of ["pointerdown", "pointerup", "touchend", "click", "keydown"]) addEventListener(n, wake, { capture: true, passive: true });
  if (config.engine === "live") atRest(() => {
    if (level) open2(true);
  });
  else {
    let ear = 0;
    piecesAtRest(() => {
      echo(USUAL, ear);
      return ++ear < 2;
    });
  }
} });
var touched = () => {
  var _a;
  return ((_a = navigator.userActivation) == null ? void 0 : _a.hasBeenActive) ?? true;
};
function open2(ahead) {
  const Deck = window.AudioContext || window.webkitAudioContext;
  if (!deck && Deck && (ahead || touched())) {
    deck = new Deck();
    master = deck.createGain();
    master.gain.value = level * TOP;
    master.connect(deck.destination);
    tub = room(deck, master);
  }
  clearTimeout(rest);
  if (deck) rest = setTimeout(() => deck.suspend(), 2e4);
  return touched() ? deck : null;
}
function wake() {
  if (!level || !open2()) return;
  if (deck.state !== "running") deck.resume().catch(() => {
  });
  early.splice(0).forEach(sound);
}
var any = (a, b) => a + (b - a) * Math.random();
function sound({ name, after, asked: asked3, ...how2 }) {
  const go = () => {
    if (level && voices < MANY && performance.now() - asked3 < LATE) voices += pour(deck, tub, SOUNDS[name](any), deck.currentTime + after, how2, () => {
      voices--;
    });
  };
  if (deck.state === "running") go();
  else deck.resume().then(go, () => {
  });
}
function play(name, { loud = 1, pitch = 1, pan = 0, after = 0 } = {}) {
  if (!level || !SOUNDS[name] || document.hidden) return;
  const it = { name, loud, pitch, pan, after, asked: performance.now() };
  if (open2()) sound(it);
  else if (early.push(it) > 6) early.shift();
}

// src/tabs.js
var ITEMS = "[data-glass-item],[role=tab],[role=radio],a,button,label";
var MARKS = ["[aria-selected=true]", "[aria-checked=true]", "[aria-current]:not([aria-current=false])", "[aria-pressed=true]", ":has(input:checked)", "[data-state=active]", "[data-active=true]", ".active", ".is-active", ".selected", ".current"];
var matches = (el, sel) => {
  try {
    return el.matches(sel);
  } catch {
    return false;
  }
};
var mid = (i) => ({ x: i.x + i.w / 2, y: i.y + i.h / 2 });
var clamp = (v, a, b) => Math.max(a, Math.min(b, v));
var mix = (a, b, f) => a + (b - a) * f;
var Give = class {
  constructor(tabs) {
    this.tabs = tabs;
    this.up = new Spring();
  }
  to(on, hard) {
    if (calm() || this.up.to === +on) return;
    this.up.to = +on;
    if (hard) this.up.v -= 16;
    animate(this);
  }
  tick(dt) {
    const { up } = this, { el, bar } = this.tabs;
    if (up.to) up.step(dt, 45, 1);
    else up.step(dt, 14.4, 0.355);
    const done2 = up.still(2e-3);
    if (done2) up.jump(up.to);
    for (const e of [bar.tint, this.tabs.drop.edge.wash]) e.style.setProperty("--lg-held", Math.max(0, up.x).toFixed(3));
    if (config.engine === "live") {
      const k = 1 + Math.min(10 * this.tabs.drop.o.scale, el.offsetWidth * 0.026) * up.x / el.offsetWidth;
      (this.hand ||= nudge(el)).put(0, 0, k, k);
      if (done2 && !up.to) {
        this.hand.end();
        this.hand = null;
      }
    }
    return !done2;
  }
  destroy() {
    var _a;
    stop(this);
    (_a = this.hand) == null ? void 0 : _a.end();
  }
};
var Tabs = class {
  constructor(el, options = {}) {
    var _a;
    const { drop, bar, ...rest2 } = options;
    this.el = el;
    this.on = -1;
    this.items = [];
    this.own = clean(drop);
    this.restore = keepStyle(el, ["touch-action", "translate", "scale", "--lg-idle", "--lg-accent", "--lg-pill"]);
    this.bar = bar === false ? null : new Pane(el, rest2);
    if (!this.bar) el.classList.add("lg-host");
    el.classList.add("lg-tabs");
    this.give = this.bar ? new Give(this) : null;
    this.drop = new Drop(el, this.dropLook(rest2), (rect, k) => this.frame(rect, k));
    if (this.bar) this.drop.lie(this.bar);
    this.drop.rest.classList.add("lg-pill");
    (_a = this.drop.ghost) == null ? void 0 : _a.classList.add("lg-pill");
    this.drop.onrest = () => {
      var _a2;
      if (!((_a2 = this.p) == null ? void 0 : _a2.on) && !this.drop.lifted) {
        this.settle();
        if (this.pendingLook) this.look();
      }
    };
    this.wire();
    this.read();
    this.go(this.marked(), true);
  }
  /* ---- what is on the page ---- */
  read() {
    const { el } = this;
    this.items = [...el.querySelectorAll(ITEMS)].filter((i) => {
      const up = i.parentElement.closest(ITEMS);
      return !isOurs(i) && i.offsetWidth && !(up && up !== el && el.contains(up));
    }).map((i) => {
      i.dataset.lgItem = "";
      const r = rectIn(el, i);
      return { el: i, ...r, r: radiusOf(i, r.w, r.h) };
    });
    const c = this.items.map(mid), same = (k) => c.every((p) => Math.abs(p[k] - c[0][k]) < 4);
    this.axis = same("y") ? "x" : same("x") ? "y" : "";
    el.style.touchAction = this.axis === "y" ? "pan-x" : "pan-y";
    this.sorted = this.axis ? [...this.items].sort((a, b) => a[this.axis] - b[this.axis]) : this.items;
    this.colours();
    this.stale = true;
    clearTimeout(this.early);
    this.early = setTimeout(() => {
      if (!this.dead && this.stale !== "all" && this.el.dataset.lgLive !== "") this.print();
    }, 160);
    for (const t of this.items) t.roundness = this.roundness(t);
    this.drop.warm(this.items.map((t) => ({ w: t.w, h: t.h, r: t.roundness })));
  }
  /** The item's own radius, or the one that runs parallel to the bar's corner. */
  roundness(t) {
    var _a;
    const bar = ((_a = this.bar) == null ? void 0 : _a.box().r) ?? radiusOf(this.el, 1e4, 1e4);
    return Math.min(t.r || (bar ? Math.max(6, bar - Math.min(t.x, t.y)) : 1e3), t.w / 2, t.h / 2);
  }
  /** Both colours are read while nothing moves: later they may be half way through a transition. */
  colours() {
    var _a, _b;
    if (this.el.dataset.lgLive !== void 0 || !this.items.length) return;
    const on = (_a = this.items[this.on]) == null ? void 0 : _a.el, colour = (e) => e && getComputedStyle(e).color, cs = getComputedStyle(this.el);
    const idle3 = colour(((_b = this.items.find((i) => i.el !== on && !i.el.matches(":hover"))) == null ? void 0 : _b.el) || on);
    const own = cs.getPropertyValue("--glass-accent").trim(), s = this.el.style;
    s.setProperty("--lg-idle", idle3);
    s.setProperty("--lg-accent", own || colour(on) || idle3);
    this.el.toggleAttribute("data-lg-accent", !!own);
    this.night = !isDark(idle3);
    s.setProperty("--lg-pill", isDark(idle3) ? "rgba(0,0,0,.1)" : "rgba(0,0,0,.28)");
  }
  marked() {
    for (const m of MARKS) {
      const i = this.items.findIndex((t) => matches(t.el, m));
      if (i >= 0) return i;
    }
    return -1;
  }
  /** Nobody else keeps track of the selection, so it is done here. */
  mark(i) {
    const now = this.items[i].el, all3 = this.items.map((t) => t.el), was = all3.find((e) => e !== now && MARKS.some((m) => matches(e, m)));
    const sel = was && MARKS.find((m) => matches(was, m));
    if (sel == null ? void 0 : sel.startsWith(".")) {
      const c = sel.slice(1);
      all3.forEach((e) => e.classList.toggle(c, e === now));
      return;
    }
    const [, name, value] = (sel == null ? void 0 : sel.match(/^\[([\w-]+)(?:=(\w+))?/)) || [, now.getAttribute("role") === "tab" ? "aria-selected" : "aria-current", "true"];
    if (name) all3.forEach((e) => {
      if (e === now) e.setAttribute(name, value || "true");
      else if (name === "aria-current") e.removeAttribute(name);
      else e.setAttribute(name, name === "data-state" ? "inactive" : "false");
    });
  }
  /* ---- moving ---- */
  go(i, instant) {
    if (i < 0 || !this.items[i]) {
      this.drop.rest.style.display = "none";
      return;
    }
    const it = this.items[i], far = i !== this.on;
    this.drop.rest.style.display = "";
    this.on = i;
    this.items.forEach((t, n) => t.el.toggleAttribute("data-lg-on", n === i));
    const r = it.roundness;
    if (instant || calm()) {
      this.drop.aim(it, r);
      this.drop.jump();
      this.settle();
      this.heard();
      return;
    }
    this.live();
    this.drop.aim(it, r);
    if (this.thrown) {
      this.landing = 0;
      this.land();
    } else {
      if (far) this.drop.lift(true);
      this.landing = Math.max(1.5, this.drop.left * 0.13);
    }
  }
  /** The labels once more, in the selected colour. Done ahead of time: an icon in them may have to be loaded first. */
  print() {
    if (this.ink && !this.stale) return;
    const d = this.el.dataset, coming = d.lgComing;
    this.stale = false;
    delete d.lgComing;
    this.ink = inkOf(this.items);
    if (coming !== void 0) d.lgComing = coming;
    this.drop.print(this.ink, this.night);
    this.drop.printed(false);
  }
  /** From here until settle() the print is seen under the drop, and follows it. */
  live() {
    var _a, _b;
    if (this.el.dataset.lgLive === "") return;
    this.print();
    if (this.drop.space && !this.drop.deep) {
      const { saturate, bright } = this.drop.glass;
      this.drop.reflect(sourceOf(this.el, (_a = this.bar) == null ? void 0 : _a.o.source), this.bar ? `saturate(${saturate}) brightness(${bright})` : "", (_b = this.bar) == null ? void 0 : _b.o.source);
      this.drop.space.append(this.drop.ghost);
    }
    this.drop.printed(true);
    this.el.dataset.lgLive = "";
  }
  settle() {
    if (this.el.dataset.lgLive !== "") return;
    this.items.forEach((t) => {
      cut(t.el, null);
      t.was = false;
    });
    this.drop.printed(false);
    this.el.dataset.lgLive = "done";
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (this.el.dataset.lgLive !== "done") return;
      delete this.el.dataset.lgLive;
      clearTimeout(this.later);
      this.later = setTimeout(() => this.colours(), 400);
    }));
  }
  frame(rect, k) {
    var _a;
    if (this.el.dataset.lgLive !== "") return;
    // At less than 1% magnification restore the labels before the print freezes
    // and the spring's moving cutout clips their icons.
    if (k < 0.07 && !this.drop.lifted && !this.landing && !this.p?.on) return this.settle();
    for (const e of this.drop.inks) e.style.setProperty("--lg-big", (1 + (this.drop.o.zoom - 1) * k).toFixed(3));
    for (const t of this.items) {
      const hit = t.x < rect.x + rect.w && t.x + t.w > rect.x && t.y < rect.y + rect.h && t.y + t.h > rect.y;
      if (hit) cut(t.el, rect, t.x, t.y, t.w, t.h);
      else if (t.was) cut(t.el, null);
      t.was = hit;
    }
    if (this.landing && !((_a = this.p) == null ? void 0 : _a.on) && this.drop.left <= this.landing) {
      this.landing = 0;
      this.land();
    }
  }
  land() {
    this.drop.lift(false);
    this.heard();
  }
  /** It has reached another tab. If somebody has sent it there, and not the page itself, that can be heard. */
  heard() {
    if (this.sent) {
      this.sent = false;
      play("drop", { loud: 0.3 });
    }
  }
  /* ---- hands ---- */
  point(e) {
    const r = this.el.getBoundingClientRect(), k = r.width / this.el.offsetWidth || 1;
    return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k };
  }
  nearest(p) {
    let best = -1, far = Infinity;
    this.items.forEach((t, i) => {
      if (t.el.disabled || t.el.getAttribute("aria-disabled") === "true") return;
      const dx = Math.max(t.x - p.x, 0, p.x - t.x - t.w), dy = Math.max(t.y - p.y, 0, p.y - t.y - t.h), c = mid(t);
      const d = dx * dx + dy * dy + 1e-4 * ((c.x - p.x) ** 2 + (c.y - p.y) ** 2);
      if (d < far) {
        far = d;
        best = i;
      }
    });
    return best;
  }
  /** Where the drop should be for a finger at p: on the line of items, a little further at its ends. */
  follow(p) {
    const { axis, sorted: s } = this;
    if (!axis) {
      const t = this.items[this.nearest(p)];
      return { w: t.w, h: t.h, x: p.x - t.w / 2, y: p.y - t.h / 2 };
    }
    const c = (t) => mid(t)[axis], q = clamp(p[axis], c(s[0]), c(s[s.length - 1])), over = p[axis] - q;
    let n = 0;
    while (n < s.length - 2 && q > c(s[n + 1])) n++;
    const a = s[n], b = s[n + 1] || a, f = clamp((q - c(a)) / (c(b) - c(a) || 1), 0, 1);
    const w = mix(a.w, b.w, f), h = mix(a.h, b.h, f), m = { x: mix(mid(a).x, mid(b).x, f), y: mix(mid(a).y, mid(b).y, f) };
    const z = this.drop.o.scale;
    m[axis] = q + 3 * z * Math.tanh(over / (40 * z));
    return { w, h, x: m.x - w / 2, y: m.y - h / 2 };
  }
  grab() {
    var _a;
    const p = this.p;
    if (calm()) return;
    clearTimeout(this.lost);
    p.on = true;
    const c = mid(this.items[p.i]);
    p.dx = p.at.x - c.x;
    p.dy = p.at.y - c.y;
    this.live();
    (_a = this.give) == null ? void 0 : _a.to(true);
    this.drop.lift(true);
    this.landing = 0;
    this.drag(false);
  }
  drag(inHand) {
    const p = this.p;
    this.drop.aim(this.follow({ x: p.at.x - p.dx, y: p.at.y - p.dy }), void 0, inHand);
  }
  /** Let go over item i. */
  release(i, p) {
    this.thrown = p.moved;
    if (i === this.on) this.go(i);
    else {
      if (p.moved) this.items[i].el.click();
      this.lost = setTimeout(() => {
        if (!this.p && !this.landing && this.drop.lifted) this.go(this.on);
      }, 400);
    }
    this.thrown = false;
  }
  wire() {
    var _a;
    const { el } = this, on = (t, n, f, o) => {
      t.addEventListener(n, f, o);
      (this.off ||= []).push(() => t.removeEventListener(n, f, o));
    };
    on(el, "pointerdown", (e) => {
      if (e.button || this.p || !this.items.length) return;
      const at = this.point(e), i = this.nearest(at);
      if (i < 0) return;
      // LiveChanger: keep the release in WebView2 across clipped tabs and the native caption.
      if (e.isTrusted) this.items[i].el.setPointerCapture(e.pointerId);
      this.eat = 0;
      this.p = { id: e.pointerId, i, at, from: at, trail: [[performance.now(), at]] };
      this.mine = e.isTrusted;
      this.grab();
    });
    on(window, "pointermove", (e) => {
      const p = this.p;
      if (!p || e.pointerId !== p.id) return;
      if (!(e.buttons & 1)) return cancel(e);
      p.at = this.point(e);
      const now = performance.now();
      while (p.trail.length && now - p.trail[0][0] >= 80) p.trail.shift();
      p.trail.push([now, p.at]);
      if (Math.hypot(p.at.x - p.from.x, p.at.y - p.from.y) > 5) p.moved = true;
      if (p.on) this.drag(true);
    }, { passive: true });
    on(window, "pointerup", (e) => {
      var _a2;
      const p = this.p;
      if (!p || e.pointerId !== p.id) return;
      this.p = null;
      (_a2 = this.give) == null ? void 0 : _a2.to(false, p.moved);
      if (!p.on) return;
      const q = { x: p.at.x - p.dx, y: p.at.y - p.dy };
      let i = p.moved ? this.nearest(q) : p.i;
      if (p.moved && i === this.on) {
        const now = performance.now(), [t0, a] = p.trail.find(([t2]) => now - t2 < 80) || [now, p.at], t = this.items[i], k = 90 / Math.max(16, now - t0);
        i = this.nearest({ x: q.x + clamp((p.at.x - a.x) * k, -t.w * 0.7, t.w * 0.7), y: q.y + clamp((p.at.y - a.y) * k, -t.h * 0.7, t.h * 0.7) });
      }
      if (p.moved) this.eat = true;
      this.release(i, p);
    });
    const cancel = (e) => {
      var _a2;
      const p = this.p;
      if (p && (e.type === "blur" || e.pointerId === p.id)) {
        this.p = null;
        this.eat = true;
        const item = this.items[p.i].el;
        if (item.hasPointerCapture(p.id)) item.releasePointerCapture(p.id);
        (_a2 = this.give) == null ? void 0 : _a2.to(false);
        if (p.on) this.go(this.on);
      }
    };
    on(window, "pointercancel", cancel);
    on(window, "blur", cancel);
    on(el, "lostpointercapture", cancel);
    on(el, "click", (e) => {
      // A label forwards a trusted click to its radio. Only eat the physical release.
      if (!e.isTrusted || e.pointerId === -1) return;
      if (this.eat) {
        e.stopPropagation();
        e.preventDefault();
      } else this.mine = true;
      this.eat = 0;
    }, true);
    on(el, "click", (e) => {
      const i = this.items.findIndex((t) => t.el.contains(e.target));
      if (i >= 0) this.pick(i);
      else if (e.isTrusted) {
        const n = this.nearest(this.point(e));
        if (n >= 0) this.items[n].el.click();
      }
    });
    on(el, "change", () => this.sync());
    on(el, "dragstart", (e) => e.preventDefault());
    on(el, "keydown", (e) => {
      if (e.defaultPrevented || el.getAttribute("role") !== "tablist") return;
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key], n = this.items.length;
      const at = this.items.findIndex((t) => t.el === document.activeElement);
      const to = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : step && at >= 0 ? (at + step + n) % n : -1;
      if (to >= 0) {
        e.preventDefault();
        this.mine = e.isTrusted;
        this.items[to].el.focus();
        this.items[to].el.click();
      }
    });
    this.seen = new MutationObserver((list) => {
      if (list.every((m) => isOurs(m.target) || m.type === "childList" && [...m.addedNodes, ...m.removedNodes].every((n) => n.localName === "lg-layer"))) return;
      if (list.some((m) => m.type !== "attributes")) this.stale = "all";
      cancelAnimationFrame(this.soon);
      this.soon = requestAnimationFrame(() => this.sync());
    });
    this.seen.observe(el, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-selected", "aria-checked", "aria-current", "aria-pressed", "class", "data-state", "data-active"] });
    this.size = new ResizeObserver(() => {
      cancelAnimationFrame(this.soon2);
      this.soon2 = requestAnimationFrame(() => this.refresh());
    });
    this.size.observe(el);
    this.offTheme = onTheme(() => this.refresh());
    (_a = document.fonts) == null ? void 0 : _a.ready.then(() => this.refresh());
  }
  pick(i) {
    const was = this.on;
    this.sent = i !== was && !!this.mine;
    this.mine = false;
    this.go(i);
    requestAnimationFrame(() => {
      if (this.items[i] && this.marked() !== i) this.mark(i);
    });
    if (i !== was) this.el.dispatchEvent(new CustomEvent("glass:change", { bubbles: true, detail: { index: i, item: this.items[i].el } }));
  }
  /** The page changed the selection by itself. */
  sync() {
    var _a;
    if (this.stale === "all") {
      this.refresh();
    }
    const i = this.marked();
    if (i >= 0 && i !== this.on && !((_a = this.p) == null ? void 0 : _a.on)) this.go(i);
  }
  refresh() {
    var _a, _b;
    if (this.dead || ((_a = this.p) == null ? void 0 : _a.on)) return this;
    (_b = this.bar) == null ? void 0 : _b.refresh();
    this.look();
    this.read();
    if (this.on >= this.items.length || this.on < 0) this.on = this.marked();
    this.go(this.on, true);
    return this;
  }
  /** Options of the drop: from CSS, and over them the ones given in code. It is as large as its bar. */
  dropLook(bar = ((_a) => (_a = this.bar) == null ? void 0 : _a.own)()) {
    return { scale: (bar == null ? void 0 : bar.scale) ?? cssOptions(this.el).scale ?? 1, ...cssOptions(this.el, "--glass-drop-"), ...this.own };
  }
  look() {
    this.pendingLook = false;
    const o = this.dropLook(), key = JSON.stringify(o);
    if (this.key !== void 0 && this.key !== key) this.drop.set({ ...dropDefaults, ...o });
    this.key = key;
  }
  select(i) {
    if (this.items[i]) this.items[i].el.click();
    return this;
  }
  /** The bar forms out of the light, or melts away, with everything on it. */
  show(now) {
    var _a;
    (_a = this.bar) == null ? void 0 : _a.show(now);
    return this;
  }
  hide(now) {
    var _a;
    (_a = this.bar) == null ? void 0 : _a.hide(now);
    return this;
  }
  get shown() {
    var _a;
    return ((_a = this.bar) == null ? void 0 : _a.shown) ?? true;
  }
  set({ drop, bar, ...rest2 } = {}) {
    var _a;
    Object.assign(this.own, clean(drop));
    if (!this.bar && drop) {
      // Changing material must not rebuild the moving print or jump to its target.
      if (this.el.dataset.lgLive === "") this.pendingLook = true;
      else this.look();
      return this;
    }
    (_a = this.bar) == null ? void 0 : _a.set(rest2);
    return this.refresh();
  }
  destroy() {
    var _a, _b;
    this.dead = true;
    this.off.forEach((f) => f());
    this.seen.disconnect();
    this.size.disconnect();
    this.offTheme();
    clearTimeout(this.later);
    clearTimeout(this.early);
    clearTimeout(this.lost);
    this.items.forEach((t) => {
      cut(t.el, null);
      if (!t.el.getAttribute("style")) t.el.removeAttribute("style");
      delete t.el.dataset.lgItem;
      delete t.el.dataset.lgOn;
    });
    (_a = this.give) == null ? void 0 : _a.destroy();
    this.drop.destroy();
    (_b = this.bar) == null ? void 0 : _b.destroy();
    this.el.classList.remove("lg-host", "lg-tabs");
    for (const k of ["lgLive", "lgAccent"]) delete this.el.dataset[k];
    this.restore();
  }
};

// src/groove.js
var KNOB = [QUAD, `${HEAD}${LENS}uniform Glass g;
uniform vec4 view,bar,base,on; // the canvas, and how fine it is; the track: its middle and half its size; its two colours
uniform vec2 end;          // where the second colour ends, and on which side of that it is
in vec2 p;out vec4 o;
vec4 track(vec2 q){vec2 n;if(rim(q-bar.xy,bar.zw,min(bar.z,bar.w),n)<0.)return vec4(0);return (end.x-q.x)*end.y>0.?on+base*(1.-on.a):base;}
// Along the rim the track is drawn out into a thread. So every pixel looks in eight places, a little further apart than it is wide
const vec2 at[8]=vec2[8](vec2(1,-3),vec2(-1,3),vec2(5,1),vec2(-3,-5),vec2(-5,5),vec2(-7,-1),vec2(3,7),vec2(7,-7));
void main(){
  vec4 c=vec4(0);vec2 to,aside;for(int i=0;i<8;i++)if(through(g,p+at[i]/(8.*view.z),to,aside)>0.)c+=track(to);
  o=c/8.;
}`];
var MOST2 = 3;
var idle2 = [];
var able2 = typeof WebGL2RenderingContext !== "undefined";
var made = 0;
var Sheet2 = class extends Shader {
  constructor() {
    const el = make("lg-groove"), c = make("", el, "canvas");
    super(c);
    this.el = el;
    el.setAttribute("aria-hidden", "true");
    made++;
    c.addEventListener("webglcontextlost", (e) => e.preventDefault());
    c.addEventListener("webglcontextrestored", () => {
      var _a;
      this.start();
      (_a = this.user) == null ? void 0 : _a.drop.draw();
    });
    this.start();
  }
  start() {
    super.start();
    this.knob = this.program(KNOB, ["T"]);
  }
};
var fails = () => {
  able2 = false;
  return null;
};
function lend2() {
  try {
    return idle2.pop() || (made < MOST2 ? new Sheet2() : null);
  } catch {
    return fails();
  }
}
var asked2 = false;
function groovesAhead() {
  if (asked2 || !able2) return;
  asked2 = true;
  atRest(() => {
    const s = made ? null : lend2();
    let n = 0;
    if (s) {
      idle2.push(s);
      (function look3() {
        try {
          if (!s.ready && n++ < 60) requestAnimationFrame(look3);
        } catch {
          fails();
        }
      })();
    }
  });
}
var plain = (e) => getComputedStyle(e).backgroundImage === "none";
var Groove = class {
  constructor(drop, track, fill) {
    this.drop = drop;
    this.track = track;
    this.fill = fill;
  }
  /** Can it be drawn at all? A track may have more in it than colours. */
  get able() {
    return able2 && plain(this.track) && plain(this.fill);
  }
  /**
   * box: where the knob is, k: how far it is up. much: how much there is of the second colour, end: where that ends, px, and
   * on which side of it it lies. Returns whether it is drawn: as long as it is not, the track itself has to be seen.
   */
  draw(box, k, { much, end, side }) {
    if (k <= 4e-3) {
      this.rest();
      return false;
    }
    const { drop, track: t } = this, s = this.sheet ||= lend2(), { now } = drop;
    if (!s) return false;
    s.user = this;
    let ok = false;
    try {
      ok = s.ready;
    } catch {
      fails();
    }
    if (!ok) {
      if (able2) this.later ||= requestAnimationFrame(() => {
        this.later = 0;
        drop.draw();
      });
      return false;
    }
    this.lay(s);
    const over = rgba(getComputedStyle(drop.rest).backgroundColor), ink2 = (e, m) => {
      const c2 = rgba(getComputedStyle(e).backgroundColor), a = c2[3] * m;
      return [0, 1, 2].map((i) => (c2[i] * k + over[i] * (1 - k)) / 255 * a).concat(a);
    };
    const { gl, canvas: c, knob: knob2 } = s, { x: X, y: Y, dpr: dpr2 } = this.at, w = c.width / dpr2, h = c.height / dpr2, x = box.x + box.w / 2 + X, y = box.y + box.h / 2 + Y;
    gl.viewport(0, 0, c.width, c.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(knob2.p);
    s.glass(knob2, "g", { x, y, sx: box.w / now.W, sy: box.h / now.H, w: now.W, h: now.H, r: now.R, k, pull: 0, hue: 0, band: now.band, o: now.o });
    s.set(knob2, {
      view: [w, h, dpr2, 0],
      box: [x - box.w / 2 - 1, y - box.h / 2 - 1, x + box.w / 2 + 1, y + box.h / 2 + 1],
      base: ink2(t, 1),
      on: ink2(this.fill, much),
      end: [end + X, side],
      bar: [t.offsetLeft + t.offsetWidth / 2 + X, t.offsetTop + t.offsetHeight / 2 + Y, t.offsetWidth / 2, t.offsetHeight / 2]
    });
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return true;
  }
  /** The canvas covers the whole control, with room for a knob that reaches over it. */
  lay({ el, canvas: c }) {
    var _a;
    const { host, el: before, h: { to: room2 } } = this.drop, dpr2 = Math.min(3, window.devicePixelRatio || 1), r = host.getBoundingClientRect(), W = host.clientWidth, H = host.clientHeight;
    if (el.parentNode === host && ((_a = this.at) == null ? void 0 : _a.key) === [W, H, room2, dpr2].join()) return;
    const { fine: n, left, top } = grid(host), snap = (v) => Math.round((v - room2) * n) / n - (v - room2), x = snap(r.left + host.clientLeft - left), y = snap(r.top + host.clientTop - top), w = Math.ceil((W + room2 * 2) * n) / n, h = Math.ceil((H + room2 * 2) * n) / n, cw = Math.round(w * dpr2), ch = Math.round(h * dpr2);
    this.at = { key: [W, H, room2, dpr2].join(), x: room2 - x, y: room2 - y, dpr: dpr2 };
    if (c.width !== cw || c.height !== ch) {
      c.width = cw;
      c.height = ch;
    }
    Object.assign(el.style, { left: px(x - room2), top: px(y - room2), width: px(w), height: px(h) });
    if (el.parentNode !== host) before.before(el);
  }
  /** The knob is back. Another one may have the canvas. */
  rest() {
    cancelAnimationFrame(this.later);
    this.later = 0;
    const s = this.sheet;
    if (!s) return;
    this.sheet = s.user = null;
    s.el.remove();
    idle2.push(s);
  }
};

// src/controls.js
var clamp2 = (v, a, b) => Math.max(a, Math.min(b, v));
var JUMP = 12;
var knob = { profile: "soft", bezel: 6, depth: 16, gap: 13, zoom: 1, grow: 0.38, wide: 1, rainbow: 0, glint: 1, fine: 3, melt: 0.85 };
var Control = class {
  constructor(el, options, drop, cls) {
    var _a;
    addStyle();
    this.el = el;
    this.o = clean(options);
    this.input = el.querySelector("input");
    if (!this.input) throw new Error(`liquid-glass: ${cls} needs an <input> inside`);
    el.classList.add("lg-host", cls);
    this.track = make("lg-track", el);
    this.fill = make("lg-fill", this.track);
    this.track.setAttribute("aria-hidden", "true");
    this.drop = new Drop(el, { ...drop, ...cssOptions(el, "--glass-drop-"), ...clean(this.o.drop) }, (rect, k) => this.frame(rect, k));
    this.drop.rest.classList.add("lg-knob");
    (_a = this.drop.ghost) == null ? void 0 : _a.classList.add("lg-knob");
    if (this.drop.space) {
      this.groove = new Groove(this.drop, this.track, this.fill);
      this.look();
      groovesAhead();
    }
    this.off = [];
    this.listen = listener(this.off);
    this.size = new ResizeObserver(() => this.sync(true));
    this.size.observe(el);
    this.wire();
    this.sync(true);
    rehearse(this.drop);
    this.listen(document, "reset", (e) => {
      if (e.target === this.input.form) setTimeout(() => this.sync());
    });
  }
  /** 0..1, where the knob is right now. */
  show(f) {
    this.paint(this.fill, f);
    if (this.copy) this.paint(this.copy.firstChild, f);
  }
  frame(rect, k) {
    var _a, _b;
    const { x0, x1, w } = this.g, f = clamp2((this.drop.m.x.x - w / 2 - x0) / (x1 - x0 || 1), 0, 1);
    if (this.groove) {
      const up = k > 4e-3, t = this.track, { drop } = this;
      if (up && !this.up) {
        this.up = up;
        this.look();
      }
      this.up = up;
      let bent = up;
      if (drop.lent) bent = this.groove.draw(rect, k, this.inked(f));
      else if (up) {
        if (!this.copy) {
          this.copy = drop.space.appendChild(t.cloneNode(true));
          drop.space.appendChild(drop.ghost);
        }
        Object.assign(this.copy.style, { inset: "auto", clipPath: "", left: t.offsetLeft + "px", top: t.offsetTop + "px", width: t.offsetWidth + "px", height: t.offsetHeight + "px" });
      }
      cut(t, bent ? rect : null, t.offsetLeft, t.offsetTop, t.offsetWidth, t.offsetHeight);
    }
    this.show(f);
    (_a = this.onshow) == null ? void 0 : _a.call(this, f);
    if (this.landing && this.drop.left < w * 0.12) {
      this.landing = false;
      if (!this.held) this.drop.lift(false);
      (_b = this.landed) == null ? void 0 : _b.call(this);
    }
  }
  /**
   * What is there to bend? Asked at every lift, because the page may have got another picture or another theme since. On a
   * plain page, and on a panel of glass, the track is all there is to see. But a picture is bent as well, and that takes a copy of it.
   */
  look() {
    const source = sourceOf(this.el, this.o.source), p = source && paneUnder(this.el), { rainbow, blur } = this.drop.o, alone = (!source || !!p) && !rainbow && !blur && this.groove.able;
    if (!alone) this.groove.rest();
    this.drop.lend(alone);
    if (!alone) this.soak(source, p);
  }
  /** On a panel of glass the copy is tinted like the panel. */
  soak(source, p) {
    const { space } = this.drop;
    this.drop.reflect(source, p ? `saturate(${p.o.saturate})` : "", this.o.source);
    if (p && !this.wash) {
      this.wash = make("lg-wash lg-flood");
      space.insertBefore(this.wash, this.copy || null);
    }
    if (this.wash) Object.assign(this.wash.style, { display: p ? "" : "none", background: p ? getComputedStyle(p.tint).backgroundColor : "", opacity: (p == null ? void 0 : p.tint.style.opacity) || "" });
  }
  sync(now) {
    const W = this.el.clientWidth, H = this.el.clientHeight;
    if (!W) return this;
    this.g = this.measure(W, H, cssOptions(this.el).scale || 1);
    const { x0, x1, y, w, h } = this.g, x = x0 + (x1 - x0) * this.value();
    if (Math.abs(h / 24 - this.drop.o.scale) > 0.02) this.drop.set({ scale: h / 24 });
    this.drop.aim({ x, y, w, h }, h / 2, !!this.held && Math.abs(x - this.drop.goal) < JUMP);
    if (now) this.drop.jump();
    return this;
  }
  refresh() {
    return this.sync();
  }
  set({ drop, ...o } = {}) {
    Object.assign(this.o, clean(o));
    if (drop) this.drop.set(drop);
    return this.sync(true);
  }
  destroy() {
    var _a;
    this.dead = true;
    this.off.forEach((f) => f());
    this.size.disconnect();
    (_a = this.groove) == null ? void 0 : _a.rest();
    this.drop.destroy();
    this.track.remove();
    this.el.classList.remove("lg-host", "lg-switch", "lg-slider");
  }
};
var Switch = class extends Control {
  constructor(el, options = {}) {
    super(el, options, { ...knob, speed: 21 }, "lg-switch");
  }
  measure(W, H) {
    const a = H / 14, h = H - a * 2, w = Math.round(h * 1.6);
    return { x0: a, x1: W - a - w, y: a, w, h };
  }
  value() {
    const on = this.input.checked ? 1 : 0;
    return getComputedStyle(this.el).direction === "rtl" ? 1 - on : on;
  }
  paint(fill, f) {
    fill.style.opacity = getComputedStyle(this.el).direction === "rtl" ? 1 - f : f;
  }
  /** The same, for the shader: how much there is of the second colour, where that ends, and on which side of it it lies. */
  inked(f) {
    return { much: getComputedStyle(this.el).direction === "rtl" ? 1 - f : f, end: 1e5, side: 1 };
  }
  wire() {
    const { el, input } = this, at = (e) => {
      const r = el.getBoundingClientRect();
      return (e.clientX - r.left) / r.width * el.offsetWidth;
    };
    this.listen(el, "pointerdown", (e) => {
      if (e.button || input.disabled) return;
      this.mine = e.isTrusted;
      this.held = { id: e.pointerId, from: at(e), x: this.drop.goal, was: this.drop.goal };
      this.drop.lift(true);
    });
    this.listen(window, "pointermove", (e) => {
      const p = this.held;
      if (!p || p.id !== e.pointerId) return;
      const d = at(e) - p.from;
      if (Math.abs(d) > 4) p.moved = true;
      if (!p.moved) return;
      const { x0, x1, y, w, h } = this.g, q = clamp2(p.was + d, x0, x1), over = p.was + d - q;
      p.x = q;
      this.drop.aim({ x: q + over / (1 + Math.abs(over) / 6), y, w, h }, void 0, true);
    }, { passive: true });
    const let_go = (e) => {
      const p = this.held;
      if (!p || p.id !== e.pointerId) return;
      this.held = null;
      this.landing = true;
      if (p.moved) {
        this.eat = performance.now();
        const { x0, x1 } = this.g, right = p.x > (x0 + x1) / 2 ? 1 : 0;
        if (right !== this.value()) input.click();
        else this.sync();
      } else if (e.type === "pointercancel") this.sync();
      else setTimeout(() => {
        if (this.landing) this.sync();
      }, 30);
    };
    this.listen(window, "pointerup", let_go);
    this.listen(window, "pointercancel", let_go);
    this.listen(el, "click", (e) => {
      if (!e.isTrusted) return;
      if (this.eat && performance.now() - this.eat < 80) {
        e.preventDefault();
        e.stopPropagation();
      } else this.mine = true;
      this.eat = 0;
    }, true);
    this.listen(input, "change", () => {
      this.sent = !!this.mine;
      this.mine = false;
      if (!this.held) this.hop();
    });
    this.listen(input, "transitionrun", () => {
      if (!this.held) this.hop();
    });
  }
  /** If somebody has turned it, and not the page itself, that can be heard. On is a little higher than off. */
  landed() {
    if (this.sent) {
      this.sent = false;
      play("drop", { loud: 0.26, pitch: this.input.checked ? 1 : 0.84 });
    }
  }
  hop() {
    if (this.drop.goal !== this.g.x0 + (this.g.x1 - this.g.x0) * this.value()) {
      this.drop.lift(true);
      this.landing = true;
    }
    this.sync();
  }
};
var Slider = class extends Control {
  constructor(el, options = {}) {
    super(el, options, { ...knob, bezel: 8, depth: 18, gap: 14, speed: 30 }, "lg-slider");
  }
  measure(W, H, scale) {
    const h = Math.min(24 * scale, H), w = Math.round(h * 1.6);
    return { x0: 0, x1: W - w, y: (H - h) / 2, w, h };
  }
  value() {
    const i = this.input, a = +(i.min || 0), b = +(i.max || 100), f = b > a ? (i.value - a) / (b - a) : 0;
    return getComputedStyle(this.el).direction === "rtl" ? 1 - f : f;
  }
  paint(fill, f) {
    const { w, x1 } = this.g, p = (w / 2 + f * x1).toFixed(2) + "px", rtl = getComputedStyle(this.el).direction === "rtl";
    fill.style.clipPath = rtl ? `inset(0 0 0 ${p})` : `inset(0 calc(100% - ${p}) 0 0)`;
  }
  inked(f) {
    const { w, x1 } = this.g;
    return { much: 1, end: this.track.offsetLeft + w / 2 + f * x1, side: getComputedStyle(this.el).direction === "rtl" ? -1 : 1 };
  }
  wire() {
    this.listen(this.input, "pointerdown", (e) => {
      if (!e.button && !this.input.disabled) {
        this.held = { id: e.pointerId };
        this.drop.lift(true);
      }
    });
    const let_go = (e) => {
      var _a;
      if (((_a = this.held) == null ? void 0 : _a.id) === e.pointerId) {
        this.held = null;
        this.landing = true;
        this.sync();
      }
    };
    this.listen(window, "pointerup", let_go);
    this.listen(window, "pointercancel", let_go);
    this.listen(this.input, "input", () => this.sync());
    this.listen(this.input, "change", () => this.sync());
    this.seen = new MutationObserver(() => this.sync());
    this.seen.observe(this.input, { attributes: true, attributeFilter: ["min", "max", "value", "step"] });
    this.off.push(() => this.seen.disconnect(), onSet(this.input, "value", () => this.sync()));
  }
};

// src/scrubber.js
var clamp3 = (v) => Math.max(0, Math.min(1, v));
var SLOP = 3;
var GIVE = 9;
var Scrubber = class {
  constructor(el, options = {}) {
    addStyle();
    this.el = el;
    this.own = clean(options);
    const input = this.input = el.querySelector("input");
    if (!input) throw new Error("liquid-glass: lg-scrubber needs an <input> inside");
    el.classList.add("lg-host", "lg-scrubber");
    this.track = make("lg-track", el);
    this.fill = make("lg-fill", this.track);
    this.track.setAttribute("aria-hidden", "true");
    this.at = new Spring();
    this.grip = new Spring();
    this.pull = new Spring();
    this.off = [];
    this.wire(listener(this.off));
    this.size = new ResizeObserver(() => this.sync(true));
    this.size.observe(el);
    this.refresh();
  }
  get flip() {
    return getComputedStyle(this.el).direction === "rtl";
  }
  range() {
    const a = +(this.input.min || 0), b = +(this.input.max || 100);
    return [a, Math.max(b, a)];
  }
  value() {
    const [a, b] = this.range(), f = b > a ? clamp3((this.input.value - a) / (b - a)) : 0;
    return this.flip ? 1 - f : f;
  }
  wire(on) {
    const { el, input } = this, where = (e) => {
      const r = el.getBoundingClientRect();
      return (e.clientX - r.left) / (r.width || 1);
    };
    on(el, "pointerdown", (e) => {
      if (e.button || input.disabled || this.held) return;
      const touch = e.pointerType === "touch", x = where(e);
      this.held = { id: e.pointerId, x, from: clamp3(this.at.x), touch, since: e.timeStamp, was: input.value, w: el.getBoundingClientRect().width || 1 };
      el.dataset.lgHeld = el.dataset.lgHand = "";
      this.grip.to = 1;
      input.focus({ preventScroll: true });
      if (!touch) this.put(x);
      animate(this);
    });
    on(el, "mousedown", (e) => e.preventDefault());
    on(window, "pointermove", (e) => {
      const p = this.held;
      if ((p == null ? void 0 : p.id) !== e.pointerId) return;
      let d = where(e) - p.x;
      if (p.touch) {
        if (!p.moved) {
          if (Math.abs(d) * p.w < SLOP) return;
          p.moved = true;
          p.x += Math.sign(d) * (SLOP / p.w);
          d = where(e) - p.x;
        }
        this.put(p.from + d);
      } else this.put(where(e));
    }, { passive: true });
    const let_go = (e) => {
      const p = this.held;
      if ((p == null ? void 0 : p.id) !== e.pointerId) return;
      if (p.touch && !p.moved && e.type === "pointerup" && e.timeStamp - p.since < 350) this.put(p.x);
      this.held = null;
      delete el.dataset.lgHeld;
      this.grip.to = this.pull.to = 0;
      animate(this);
      if (input.value !== p.was) input.dispatchEvent(new Event("change", { bubbles: true }));
      this.sync();
    };
    on(window, "pointerup", let_go);
    on(window, "pointercancel", let_go);
    for (const n of ["keydown", "blur"]) on(input, n, () => {
      if (!this.held) delete el.dataset.lgHand;
    });
    on(input, "input", () => this.sync());
    on(input, "change", () => this.sync());
    on(document, "reset", (e) => {
      if (e.target === input.form) setTimeout(() => this.sync());
    });
    this.off.push(onSet(input, "value", () => this.sync()));
    const seen = new MutationObserver(() => this.sync());
    seen.observe(input, { attributes: true, attributeFilter: ["min", "max", "value", "step"] });
    this.off.push(() => seen.disconnect());
  }
  /** The finger is at `f` (0 left, 1 right; it may be outside). The bar follows it, the input gets the nearest step. */
  put(f) {
    var _a;
    const { input, at, pull, el } = this, [a, b] = this.range(), q = clamp3(f), was = input.value;
    at.to = q;
    if (((_a = this.held) == null ? void 0 : _a.touch) && this.held.moved) at.jump(q);
    pull.to = GIVE * Math.tanh((f - q) * el.offsetWidth / 110);
    setValue(input, a + (this.flip ? 1 - q : q) * (b - a));
    if (input.value !== was) input.dispatchEvent(new Event("input", { bubbles: true }));
    animate(this);
  }
  sync(now) {
    if (this.held || this.dead) return this;
    const f = this.value(), far = Math.abs(f - this.at.x) * this.el.offsetWidth;
    if (now || calm() || far < 2 && this.at.still(0.02)) {
      this.at.jump(f);
      this.draw();
    } else {
      this.at.to = f;
      animate(this);
    }
    return this;
  }
  tick(dt) {
    const { at, grip, pull, held } = this;
    if (calm()) {
      at.jump(at.to);
      grip.jump(grip.to);
      pull.jump(0);
    } else {
      at.step(dt, held ? 55 : 32, 1);
      grip.step(dt, held ? 34 : 28, held ? 0.72 : 0.9);
      pull.step(dt, held ? 40 : 17, held ? 1 : 0.42);
    }
    const done2 = at.still(4e-4) && grip.still(4e-3) && pull.still(0.05);
    if (done2) [at, grip, pull].forEach((s) => s.jump(s.to));
    this.draw();
    return !done2;
  }
  draw() {
    const { track, fill, at, o } = this, g = this.grip.x, p = this.pull.x, H = this.el.clientHeight, h = Math.min(H, o.bar * (1 + 0.85 * g) * (1 - Math.abs(p) * 0.011)), wide = 4 * g;
    Object.assign(track.style, { height: h.toFixed(2) + "px", top: ((H - h) / 2).toFixed(2) + "px", left: (-wide + (p < 0 ? p : p * 0.3)).toFixed(2) + "px", right: (-wide - (p > 0 ? p : p * 0.3)).toFixed(2) + "px" });
    const f = clamp3(at.x);
    fill.style.transform = `translateX(${((this.flip ? f : f - 1) * 100).toFixed(3)}%)`;
  }
  refresh() {
    this.o = { bar: 8, ...cssOptions(this.el), ...this.own };
    return this.sync(true);
  }
  set(options) {
    Object.assign(this.own, clean(options));
    return this.refresh();
  }
  destroy() {
    this.dead = true;
    stop(this);
    this.off.forEach((f) => f());
    this.size.disconnect();
    this.track.remove();
    delete this.el.dataset.lgHeld;
    delete this.el.dataset.lgHand;
    this.el.classList.remove("lg-host", "lg-scrubber");
  }
};

// src/button.js
var soft = (d, most) => most * Math.tanh(d / (most * 6));
var looks = {
  light: { shine: 0.96, side: 0.28, back: 1, glow: 0.2, shade: 0.12 },
  dark: { shine: 0.27, side: 0.4, back: 0.4, glow: 0, shade: 0.04 },
  solid: { shine: 0.5, side: 0.36, back: 0.72, glow: 0.07, shade: 0.05 }
};
var Button = class extends Pane {
  constructor(el, options = {}) {
    super(el, options);
    el.classList.add("lg-button");
    this.glow = make("lg-glow", this.pane);
    this.press = new Spring();
    this.x = new Spring();
    this.y = new Spring();
    this.down = (e) => {
      if (e.button || el.disabled || this.quiet) return;
      this.id = e.pointerId;
      this.box0 = el.getBoundingClientRect();
      this.press.to = 1;
      this.move(e);
      animate(this);
      addEventListener("pointermove", this.move, { passive: true });
      addEventListener("pointerup", this.lift);
      addEventListener("pointercancel", this.lift);
    };
    this.move = (e) => {
      if (e.pointerId !== this.id) return;
      const b = this.box0, dx = e.clientX - b.left - b.width / 2, dy = e.clientY - b.top - b.height / 2;
      this.glow.style.setProperty("--lg-x", (e.clientX - b.left) / b.width * 100 + "%");
      this.glow.style.setProperty("--lg-y", (e.clientY - b.top) / b.height * 100 + "%");
      const out = (d, half) => Math.sign(d) * Math.max(0, Math.abs(d) - half * 0.4);
      this.x.to = soft(out(dx, b.width / 2), 10);
      this.y.to = soft(out(dy, b.height / 2), 10);
      animate(this);
    };
    this.lift = (e) => {
      if (e.pointerId !== this.id) return;
      this.press.to = this.x.to = this.y.to = 0;
      this.unhook();
      animate(this);
    };
    el.addEventListener("pointerdown", this.down);
  }
  // A coloured button is a colour first and glass second: it keeps its background whole.
  thin([r, g, b, a]) {
    this.solid = a > 0.5 && Math.max(r, g, b) - Math.min(r, g, b) > 45;
    return this.solid ? `rgba(${r},${g},${b},${a})` : super.thin([r, g, b, a]);
  }
  get covers() {
    return this.solid && this.full > 0.99;
  }
  paint() {
    this.solid = false;
    super.paint();
    if (!this.tint.style.background && this.tone === "dark") this.tint.style.background = "linear-gradient(rgba(255,255,255,.14),rgba(255,255,255,.08))";
  }
  looks(tone, tint) {
    return { bezel: 12, depth: 14, gap: 6, ...looks[this.solid || tint > 0.75 && tone === "dark" ? "solid" : tone] };
  }
  unhook() {
    removeEventListener("pointermove", this.move);
    removeEventListener("pointerup", this.lift);
    removeEventListener("pointercancel", this.lift);
  }
  tick(dt) {
    const { press, x, y, el } = this, held = press.to;
    press.step(dt, held ? 26 : 17, held ? 0.7 : 0.5);
    x.step(dt, 20, held ? 0.9 : 0.5);
    y.step(dt, 20, held ? 0.9 : 0.5);
    const done2 = press.still(2e-3) && x.still() && y.still();
    if (done2) [press, x, y].forEach((s) => s.jump(s.to));
    this.glow.style.opacity = Math.max(0, Math.min(1, press.x)).toFixed(3);
    if (!calm()) {
      const w = el.offsetWidth, h = el.offsetHeight, swell = 1 + Math.min(0.2, 20 / w) * press.x;
      const sx = swell + (Math.abs(x.x) * 0.9 - Math.abs(y.x) * 0.35) / w, sy = swell + (Math.abs(y.x) * 0.9 - Math.abs(x.x) * 0.35) / h;
      this.push = done2 && !held ? null : [x.x, y.x, sx, sy];
      this.pose();
    }
    return !done2;
  }
  destroy() {
    stop(this);
    this.unhook();
    this.el.removeEventListener("pointerdown", this.down);
    this.el.classList.remove("lg-button");
    super.destroy();
  }
};

// src/clear.js
var Clear = class extends Button {
  constructor(el, options = {}) {
    super(el, options);
    el.classList.add("lg-clear");
  }
  /** Only what can be pressed behaves like a button; around other things it is just glass. */
  get quiet() {
    return !this.el.matches("button,a,label,summary,[role=button],[tabindex]");
  }
  thin([r, g, b, a]) {
    return `rgba(${r},${g},${b},${Math.min(a, 0.06)})`;
  }
  paint() {
    this.solid = false;
    Pane.prototype.paint.call(this);
  }
  // Everything follows from its size, so `scale` has nothing left to do here.
  get grows() {
    return [];
  }
  looks() {
    const s = Math.min(this.pane.offsetWidth, this.pane.offsetHeight) || 60;
    return { profile: "soft", bezel: s * 0.24, depth: s * 0.3, gap: s * 0.08, blur: Math.max(1, s * 0.015), saturate: 1.1, bright: 1.25, rainbow: 0.7, shine: 0.42, side: 0.3, back: 1, light: 325, rim: 0.9, shade: 0.1, glow: 0 };
  }
  destroy() {
    this.el.classList.remove("lg-clear");
    super.destroy();
  }
};

// src/portions.js
function run(job) {
  let r;
  do
    r = job.next();
  while (!r.done);
  return r.value;
}
var bell = null;
var waiting = [];
function soon(fn, priority) {
  if (!bell) {
    bell = new MessageChannel();
    bell.port1.onmessage = () => waiting.shift()();
  }
  if (priority) waiting.unshift(fn);
  else waiting.push(fn);
  bell.port2.postMessage(0);
}
function inPortions(job, ms = 7, priority = false) {
  let on = true;
  soon(function next() {
    if (!on) return;
    const until2 = performance.now() + ms;
    let r;
    do
      r = job.next();
    while (on && !r.done && !r.value && performance.now() < until2);
    if (on && !r.done) {
      if (r.value && !document.hidden) requestAnimationFrame(() => soon(next, priority));
      else soon(next, priority);
    }
  }, priority);
  return () => {
    on = false;
  };
}

// src/letters.js
var bead = { blur: 0.8, bezel: 0, depth: 26, gap: 8, profile: "drop", saturate: 1.3, rainbow: 1.6, light: 340, shade: 0.3, shine: 1.15, rim: 1.4 };
var JOINED = /[֐-ࣿऀ-෿฀-໿က-႟יִ-﻿]/;
function drawText(el, x, left, top, k) {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange();
  const put = (s, px2, py) => {
    x.save();
    x.translate(px2, py);
    x.transform(1, 5e-4, 0, 1, 0, 0);
    x.fillText(s, 0, 0);
    x.restore();
  };
  for (let n; n = walk.nextNode(); ) {
    const host = n.parentElement;
    if (!n.data.trim() || host.closest(".lg-pane")) continue;
    const cs = getComputedStyle(host);
    if (cs.visibility === "hidden") continue;
    x.font = `${cs.fontStyle} ${cs.fontWeight} ${parseFloat(cs.fontSize) * k}px ${cs.fontFamily}`;
    x.textBaseline = "alphabetic";
    x.textAlign = "left";
    x.direction = "ltr";
    const text = cs.textTransform === "uppercase" ? n.data.toUpperCase() : cs.textTransform === "lowercase" ? n.data.toLowerCase() : n.data;
    const m = x.measureText("Hg"), up = m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent * 1.2, down2 = m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent * 1.2;
    // Measure and paint combining marks with their base, keeping the original DOM offsets.
    const parts = JOINED.test(text) ? /\S+/g : /\S\p{M}*/gu;
    for (let p; p = parts.exec(text); ) {
      range.setStart(n, p.index);
      range.setEnd(n, p.index + p[0].length);
      const r = range.getBoundingClientRect();
      if (!r.width) continue;
      const mid2 = (r.top + r.height / 2 - top) * k;
      if (parts.source === "\\S+" && cs.direction === "rtl") {
        x.direction = "rtl";
        x.textAlign = "right";
        put(p[0], (r.right - left) * k, mid2 + (up - down2) / 2);
      } else put(p[0], (r.left - left) * k, mid2 + (up - down2) / 2);
    }
  }
}
var Letters = class extends Pane {
  constructor(el, options = {}) {
    var _a;
    super(el, options);
    const again2 = (ms) => {
      clearTimeout(this.soon);
      this.soon = setTimeout(() => !this.dead && this.refresh(true), ms);
    }, fonts = document.fonts;
    const here = new Set(fonts && [...fonts].filter((f) => f.status === "loaded"));
    this.font = (e) => {
      const own = getComputedStyle(el).fontFamily;
      if ((e.fontfaces || []).some((f) => !here.has(f) && own.includes(f.family.replace(/["']/g, "")))) again2(0);
    };
    (_a = fonts == null ? void 0 : fonts.addEventListener) == null ? void 0 : _a.call(fonts, "loadingdone", this.font);
    if (fonts && fonts.status !== "loaded") fonts.ready.then(() => again2(0));
    this.words = new MutationObserver((l) => {
      if (l.some((m) => !this.pane.contains(m.target))) again2(60);
    });
    this.words.observe(el, { subtree: true, characterData: true, childList: true });
  }
  get simple() {
    return false;
  }
  build() {
    super.build();
    this.el.classList.add("lg-letters");
    this.light.remove();
    this.light = this.pic = make("lg-pic", this.pane, "canvas");
    this.cast = make("lg-pic", null, "canvas");
    this.pane.prepend(this.cast);
  }
  paint() {
    this.look = bead;
    this.tint.style.background = this.own.tint || getComputedStyle(this.el).getPropertyValue("--glass-tint").trim() || "";
  }
  box() {
    const size = parseFloat(getComputedStyle(this.el).fontSize), out = Math.ceil(size * 0.3);
    this.pane.style.inset = -out + "px";
    return { w: this.pane.offsetWidth, h: this.pane.offsetHeight, r: 0, size };
  }
  resized() {
    clearTimeout(this.later);
    this.later = setTimeout(() => this.refresh(), 60);
  }
  /** The text as a picture, and for every pixel of it the distance to the nearest edge. In portions, see portions.js. */
  *outline(b, o, k) {
    const W = Math.round(b.w * k), H = Math.round(b.h * k);
    const c = canvas(W, H), x = c.getContext("2d", { willReadFrequently: true }), r = this.pane.getBoundingClientRect(), s = r.width / b.w || 1;
    x.fillStyle = "#000";
    if (s === 1) drawText(this.el, x, r.left, r.top, k);
    else {
      x.save();
      x.scale(1 / s, 1 / s);
      drawText(this.el, x, r.left, r.top, k);
      x.restore();
    }
    yield;
    const img = x.getImageData(0, 0, W, H), px2 = img.data, alpha = new Uint8ClampedArray(W * H);
    for (let i = 0; i < alpha.length; i++) alpha[i] = px2[i * 4 + 3];
    const wide = (o.round ?? b.size * 0.0235) * k, round2 = Math.sqrt(wide * wide + 0.25) - 0.5;
    let a = alpha;
    if (round2 >= 0.4) {
      a = yield* smooth(alpha, W, H, round2);
      const hard = Math.max(1, round2 * 0.9);
      for (let i = 0; i < a.length; i++) {
        alpha[i] = (a[i] - 127.5) * hard + 127.5;
        px2[i * 4 + 3] = alpha[i];
      }
      x.putImageData(img, 0, 0);
    }
    yield;
    const far = yield* outlineField(a, W, H), d = new Float32Array(far.length);
    let deep = 0;
    for (let i = 0; i < d.length; i++) {
      const v = far[i] /= k;
      if (v > 0) {
        d[i] = v;
        if (v > deep) deep = v;
      }
    }
    const opt = { ...o, bezel: o.bezel > 0 ? Math.min(o.bezel, deep) : Math.max(2, deep) };
    const soft2 = yield* smooth(d, W, H, Math.max(1, opt.bezel * 0.16 * k));
    return { c, far, d, soft: soft2, alpha, W, H, k, opt };
  }
  bend(b, o, dpr2) {
    const { c, d, soft: soft2, W, H, k, opt } = this.shapeOf = run(this.outline(b, o, Math.min(2, dpr2, Math.sqrt(24e5 / (b.w * b.h)))));
    this.opt = opt;
    this.throwShadow(c, b, k);
    const mask = `url(${c.toDataURL()}) 0 0/100% 100% no-repeat`;
    for (const e of [this.view, this.tint]) {
      e.style.webkitMask = mask;
      e.style.mask = mask;
    }
    if (config.engine === "none") return;
    this.lens ||= new Lens();
    this.pad = 0;
    this.lens.set(fieldBend(d, soft2, W, H, k, opt), b.w, b.h, { turn: o.rainbow ? fieldTurn(d, soft2, W, H, k, opt.bezel * 0.5) : null, blur: config.engine === "copy" ? o.blur : null });
  }
  /** A soft shadow around the letters only: under them it would dirty the glass. */
  throwShadow(letters, b, k) {
    const s = this.cast, x = s.getContext("2d"), W = s.width = letters.width, H = s.height = letters.height;
    x.shadowColor = "rgba(0,0,0,.42)";
    x.shadowBlur = b.size * 0.085 * k;
    x.shadowOffsetX = W + 99;
    x.shadowOffsetY = b.size * 0.028 * k;
    x.drawImage(letters, -W - 99, 0);
    x.shadowColor = "transparent";
    x.globalCompositeOperation = "destination-out";
    x.drawImage(letters, 0, 0);
  }
  shine() {
    const { d, soft: soft2, alpha, W, H, k } = this.shapeOf;
    this.pic.width = W;
    this.pic.height = H;
    fieldLight(this.pic.getContext("2d"), d, soft2, alpha, W, H, k, this.opt);
  }
  refresh(force) {
    const b = this.box();
    if (!force && this.b && this.b.w === b.w && this.b.h === b.h && this.b.size === b.size && !this.touched) {
      this.o = this.resolve();
      this.apply(this.o);
      return this;
    }
    this.touched = false;
    return super.refresh(true);
  }
  set(o) {
    this.touched = Object.keys(o || {}).some((k) => k !== "amount");
    return super.set(o);
  }
  frost(f) {
    return config.engine === "live" ? f : { ...f, blur: 5 };
  }
  destroy() {
    var _a, _b;
    this.words.disconnect();
    (_b = (_a = document.fonts) == null ? void 0 : _a.removeEventListener) == null ? void 0 : _b.call(_a, "loadingdone", this.font);
    clearTimeout(this.soon);
    this.el.classList.remove("lg-letters");
    super.destroy();
  }
};

// src/beads.js
var TICK = 1 / 120;
var clamp4 = (v, a, b) => Math.max(a, Math.min(b, v));
function* cutUp(depth, w, h, deep) {
  const gap = deep * 1.95, soft2 = 10 / (gap * gap), step = Math.max(1, deep / 7), edge = gap * 2, across2 = Math.ceil(w / edge) + 2, cells = /* @__PURE__ */ new Map(), seeds = [];
  const near = (x, y, fn) => {
    var _a;
    const c = Math.floor(x / edge), r = Math.floor(y / edge);
    for (let j = r - 1; j <= r + 1; j++) for (let i = c - 1; i <= c + 1; i++) (_a = cells.get(j * across2 + i)) == null ? void 0 : _a.forEach(fn);
  };
  const spots = [], noise = random(7);
  for (let y = step / 2; y < h; y += step) for (let x = step / 2; x < w; x += step) {
    const d = depth(x, y);
    if (d > deep * 0.22) spots.push([x, y, Math.round(d / deep * 5) + noise()]);
  }
  yield;
  spots.sort((a, b) => b[2] - a[2]);
  yield;
  for (const [x, y] of spots) {
    const own = gap * (0.5 + 0.95 * noise());
    let free = true;
    near(x, y, (s2) => {
      if ((s2.x - x) ** 2 + (s2.y - y) ** 2 < own * own) free = false;
    });
    if (!free) continue;
    const s = { x, y, r: 0, reach: 0, index: seeds.length }, key = Math.floor(y / edge) * across2 + Math.floor(x / edge);
    seeds.push(s);
    if (cells.has(key)) cells.get(key).push(s);
    else cells.set(key, [s]);
  }
  const every = Math.max(1, deep / 9), W = Math.max(2, Math.ceil(w / every)), H = Math.max(2, Math.ceil(h / every)), sx = w / W, sy = h / H, sum = new Float32Array(W * H), far = new Float64Array(seeds.length);
  const hoods = /* @__PURE__ */ new Map(), hood = (x, y) => {
    const key = Math.floor(y / edge) * across2 + Math.floor(x / edge);
    let l = hoods.get(key);
    if (!l) {
      l = [];
      near(x, y, (s) => l.push(s));
      hoods.set(key, l);
    }
    return l;
  };
  for (let j = 0, n = 0; j < H; j++) {
    if (!(j & 7)) yield;
    const y = (j + 0.5) * sy;
    let list = null, until2 = -1;
    for (let i = 0; i < W; i++, n++) {
      const x = (i + 0.5) * sx, d = depth(x, y);
      if (d < -deep * 2.6) continue;
      if (x >= until2) {
        list = hood(x, y);
        until2 = (Math.floor(x / edge) + 1) * edge;
      }
      const m = list.length;
      if (!m) continue;
      const c = Math.min(1, Math.max(0, d / deep)), own = soft2 * Math.max(0.3, Math.sqrt(c / (2 - c)));
      let best = Infinity, all3 = 0;
      for (let k = 0; k < m; k++) {
        const s = list[k], q = (s.x - x) * (s.x - x) + (s.y - y) * (s.y - y);
        far[k] = q;
        if (q < best) best = q;
      }
      for (let k = 0; k < m; k++) {
        const a = own * (far[k] - best);
        all3 += far[k] = a > 40 ? 0 : Math.exp(-a);
      }
      sum[n] = Math.log(all3) - own * best;
      if (d > 0) for (let k = 0; k < m; k++) {
        const share = far[k] / all3;
        if (share < 1e-6) continue;
        const s = list[k];
        s.r += share * sx * sy;
        if (share > 0.03) s.reach = Math.max(s.reach, Math.hypot(s.x - x, s.y - y));
      }
    }
  }
  for (const [n, s] of seeds.entries()) {
    if (!(n & 31)) yield;
    s.r = Math.sqrt(s.r / Math.PI);
    // The neighbour radius is smaller than one cell, even for long lyrics.
    s.next = [];
    near(s.x, s.y, (o) => {
      if (o !== s && Math.hypot(o.x - s.x, o.y - s.y) < gap * 1.7 &&
          [0.3, 0.5, 0.7].every((t) => depth(s.x + (o.x - s.x) * t, s.y + (o.y - s.y) * t) > deep * 0.3)) s.next.push(o.index);
    });
  }
  return { seeds, soft: soft2, sum, W, H };
}
function random(a) {
  return () => {
    a = a + 1831565813 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
var Beads = class {
  /** `size` is the height of the letters, every speed is measured in it. `room`: { x, y, w, h }, where they may roll. */
  constructor(seeds, size, room2, lyrics) {
    this.size = size;
    this.room = room2;
    this.returnDelay = lyrics?.lyricReturnDelay;
    this.returnSpeed = (lyrics?.lyricReturnSpeed ?? 100) / 100;
    this.dice = random(99);
    this.loose = [];
    this.home = [];
    this.list = seeds.map((s) => ({ ...s, hx: s.x, hy: s.y, vx: 0, vy: 0, m: 0, mv: 0, a: 0, av: 0, b: 0, bv: 0, out: false, still: true, age: 0, wait: 0, call: 1, turn: this.dice() * 1.4 - 0.7 }));
  }
  loosen(b, wait2) {
    if (!b.out) this.loose.push(b);
    b.out = true;
    b.still = false;
    b.age = 0;
    b.call = 0;
    b.wait = wait2 ?? this.returnDelay ?? 0.65 + 0.8 * this.dice();
  }
  /** Something sweeps from (x0, y0) to (x1, y1), at (vx, vy) px/s, and takes along what it meets. */
  sweep(x0, y0, x1, y1, vx, vy, reach) {
    const { size, dice } = this, dx = x1 - x0, dy = y1 - y0, long = dx * dx + dy * dy || 1e-6, speed = Math.hypot(vx, vy);
    if (speed < size * 0.3) return;
    for (const b of this.list) {
      const t = clamp4(((b.x - x0) * dx + (b.y - y0) * dy) / long, 0, 1), nx = b.x - x0 - dx * t, ny = b.y - y0 - dy * t, d = Math.hypot(nx, ny) || 1e-6, lim = reach + b.r * 0.6;
      if (d > lim * 2) continue;
      if (d > lim) {
        if (!b.out) {
          b.mv += 0.5 * (2 - d / lim);
          b.still = false;
        }
        continue;
      }
      const push = Math.min(size * 4.6, speed * 0.6 + size * 0.7) * (1.1 - 0.6 * d / lim) * (0.7 + 0.6 * dice()), side = dice() - 0.5;
      const ux = vx / speed * 0.9 + nx / d * 0.75 - vy / speed * side, uy = vy / speed * 0.9 + ny / d * 0.75 + vx / speed * side, u = Math.hypot(ux, uy) || 1;
      b.vx += (ux / u * push - b.vx) * 0.65;
      b.vy += (uy / u * push - b.vy) * 0.65;
      this.loosen(b);
    }
  }
  /** A tap: everything within `reach` flies apart. */
  burst(x, y, reach, speed) {
    for (const b of this.list) {
      const dx = b.x - x, dy = b.y - y, d = Math.hypot(dx, dy) || 1e-6;
      if (d > reach) continue;
      const v = speed * (1 - d / reach) ** 0.6 * (0.45 + 0.9 * this.dice()), t = Math.atan2(dy, dx) + (this.dice() - 0.5) * 0.9;
      b.vx += Math.cos(t) * v;
      b.vy += Math.sin(t) * v;
      this.loosen(b);
    }
  }
  /** Starts with everything spread out, on its way home. */
  scatter() {
    const { room: room2, size, dice } = this, w = Math.max(...this.list.map((b) => b.hx));
    for (const b of this.list) {
      const t = dice() * Math.PI * 2, far = size * (0.5 + 0.9 * dice());
      b.x = clamp4(b.hx + Math.cos(t) * far, room2.x + b.r, room2.x + room2.w - b.r);
      b.y = clamp4(b.hy + Math.sin(t) * far, room2.y + b.r, room2.y + room2.h - b.r);
      b.vx = b.vy = 0;
      b.m = 1;
      b.mv = 0;
      this.loosen(b, b.hx / w * 0.35 + 0.2 * dice());
    }
  }
  /** Moves everything on by dt seconds. Returns false once every bead is back in its place. */
  step(dt) {
    const n = Math.max(1, Math.ceil(dt / TICK - 1e-6));
    let busy = false;
    for (let i = 0; i < n; i++) busy = this.tick(dt / n);
    return busy;
  }
  tick(dt) {
    const { size, room: room2, returnSpeed: rate } = this, loose = this.list.filter((b) => b.out && b.call < 1);
    let busy = false;
    for (let i = 0; i < loose.length; i++) for (let j = i + 1; j < loose.length; j++) this.meet(loose[i], loose[j], dt);
    for (const b of this.list) {
      let gone = 0;
      if (!b.out) {
        for (const i of b.next) if (this.list[i].out) gone++;
        if (gone) b.still = false;
      }
      if (b.still) continue;
      busy = true;
      const dx = b.hx - b.x, dy = b.hy - b.y, far = Math.hypot(dx, dy);
      if (b.out) {
        b.age += dt;
        // The scatter and the wait run in real time. Only the return changes speed.
        const c = clamp4((b.age - b.wait) * rate / 0.6, 0, 1);
        b.call = c * c * (3 - 2 * c);
        const roll = Math.exp(-1.7 * (1 - b.call) * dt);
        b.vx *= roll;
        b.vy *= roll;
        const v = Math.min(size * 4.2, far * 7.5) * rate, t = b.turn * Math.min(1, far / size), x = (dx * Math.cos(t) - dy * Math.sin(t)) / (far || 1), y = (dx * Math.sin(t) + dy * Math.cos(t)) / (far || 1), k = 1 - Math.exp(-11 * b.call * rate * dt);
        b.vx += (x * v - b.vx) * k;
        b.vy += (y * v - b.vy) * k;
        if (b.call === 1 && far < b.r * 0.9) {
          b.out = false;
          this.home.push(b);
        }
        if (b.x < room2.x + b.r && b.vx < 0 || b.x > room2.x + room2.w - b.r && b.vx > 0) b.vx *= -0.5;
        if (b.y < room2.y + b.r && b.vy < 0 || b.y > room2.y + room2.h - b.r && b.vy > 0) b.vy *= -0.5;
      } else {
        b.vx += (dx * 190 * rate - b.vx * 25) * rate * dt;
        b.vy += (dy * 190 * rate - b.vy * 25) * rate * dt;
      }
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      // Dampen the final shape change so it settles into the glyph without bouncing.
      const to = b.out ? 1 : gone ? 0.72 * gone / b.next.length : 0, w = b.out ? 17 : 13 * rate;
      b.mv += ((to - b.m) * w * w - b.mv * w * (b.out ? 1 : 1.8)) * dt;
      b.m += b.mv * dt;
      const s = Math.hypot(b.vx, b.vy), e = Math.min(0.3, s / (size * 13)) * clamp4(b.m, 0, 1) / (s * s || 1);
      b.av += ((e * (b.vx * b.vx - b.vy * b.vy) - b.a) * 520 - b.av * 13) * dt;
      b.bv += ((e * 2 * b.vx * b.vy - b.b) * 520 - b.bv * 13) * dt;
      b.a = clamp4(b.a + b.av * dt, -0.45, 0.45);
      b.b = clamp4(b.b + b.bv * dt, -0.45, 0.45);
      if (!b.out && !gone && far < 0.04 && s < 1.5 && Math.abs(b.m) < 3e-3 && Math.abs(b.mv) < 0.05 && Math.abs(b.a) + Math.abs(b.b) < 3e-3) {
        b.still = true;
        b.x = b.hx;
        b.y = b.hy;
        b.vx = b.vy = b.m = b.mv = b.a = b.av = b.b = b.bv = 0;
      }
    }
    return busy;
  }
  /** Two drops side by side: they cling to each other, but there is no room for both in one place. */
  meet(p, q, dt) {
    const dx = q.x - p.x, dy = q.y - p.y, both = p.r + q.r, d = Math.hypot(dx, dy) || 1e-6, gap = d / both;
    if (gap > 1.3) return;
    const nx = dx / d, ny = dy / d, P = p.r * p.r, Q = q.r * q.r, free = (1 - p.call) * (1 - q.call), meet = (q.vx - p.vx) * nx + (q.vy - p.vy) * ny;
    const f = (this.size * (gap < 0.92 ? (0.92 - gap) * 90 : (0.92 - gap) * 15) - meet * (gap < 1.05 ? 7 : 2)) * free * dt, a = f * Q / (P + Q), b = f * P / (P + Q);
    p.vx -= nx * a;
    p.vy -= ny * a;
    q.vx += nx * b;
    q.vy += ny * b;
    if (meet < 0 && gap < 1) {
      const s = meet / this.size * 14 * free * dt * 10, c2 = nx * nx - ny * ny, s2 = 2 * nx * ny;
      for (const o of [p, q]) {
        o.av += c2 * s;
        o.bv += s2 * s;
      }
    }
  }
};

// src/voice.js
var clamp5 = (v, a, b) => Math.max(a, Math.min(b, v));
var any2 = (a, b) => a + (b - a) * Math.random();
var Voice = class {
  constructor(word) {
    this.word = word;
    this.next = 0;
  }
  /** What has been scrolled out of sight is not heard either. */
  get near() {
    if (!(config.sound > 0)) return false;
    const p = this.at = this.word.pane.getBoundingClientRect();
    return p.width > 0 && p.bottom > 0 && p.top < innerHeight;
  }
  /** From the left of the window to the right. */
  side(x) {
    const p = this.at, { b0 } = this.word;
    return 0.7 * clamp5((p.left + x * p.width / b0.w) / innerWidth * 2 - 1, -1, 1);
  }
  drop(b, loud) {
    const { list } = this.word.beads, usual = list.reduce((n, o) => n + o.r, 0) / list.length;
    play("drop", { loud: loud * any2(0.6, 1.1), pitch: clamp5(usual / b.r, 0.78, 1.5), pan: this.side(b.x) });
  }
  /** Somebody has struck the word. */
  struck() {
    const { beads } = this.word, { loose } = beads;
    beads.loose = [];
    if (!loose.length || !this.near) return;
    play("splash", { loud: 0.3 + 0.25 * Math.min(1, loose.length / 14), pitch: any2(0.92, 1.08), pan: this.side(loose.reduce((n, b) => n + b.x, 0) / loose.length) });
    this.next = performance.now() + 420;
  }
  /** After every step. Drops are heard when they leave and, more softly, when they come home; in between the water trickles, the more the faster it moves. */
  step(dt) {
    const { beads, b0 } = this.word, { loose, home, list } = beads, some = loose.length ? loose : home, now = performance.now();
    beads.loose = [];
    beads.home = [];
    const drop = some.length > 0 && now > this.next, out = drop ? [] : list.filter((b) => b.out), haste = out.reduce((n, b) => n + Math.min(1, Math.hypot(b.vx, b.vy) / b0.size), 0), trickle = Math.random() < Math.min(26, haste * 1.6) * dt;
    if (!(drop || trickle) || !this.near) return;
    if (drop) {
      this.drop(some[some.length >> 1], some === loose ? 0.3 : 0.2);
      this.next = now + (some === loose ? 80 : 125) * any2(0.7, 1.5);
    } else play("trickle", { loud: any2(0.05, 0.16), pan: this.side(out[Math.floor(Math.random() * out.length)].x) });
  }
};

// src/liquid.js
var MELT = [
  `${HEAD}layout(location=0)in vec4 a;layout(location=1)in vec4 b;layout(location=2)in float c;
uniform vec4 area;out vec2 p;flat out vec4 va,vb;
void main(){vec2 q=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;p=a.zw+q*c;va=a;vb=b;gl_Position=vec4((p-area.xy)/area.zw*2.-1.,0,1);}`,
  `${HEAD}uniform sampler2D F,S;uniform vec2 size;uniform vec3 melt;in vec2 p;flat in vec4 va,vb;out vec4 o;
void main(){
  float k=melt.x,r=vb.x,m=vb.y;vec2 q=p-va.zw,x=(va.xy+q)/size;vec3 f=texture(F,x).xyz;
  float c=clamp(f.x/melt.z,0.,1.),l=f.x-(melt.y*max(.3,sqrt(c/(2.-c)))*dot(q,q)+texture(S,x).x)/k;if(m>1.)l=max(l,-1.5*r);
  vec2 u=q-vec2(vb.z*q.x+vb.w*q.y,vb.w*q.x-vb.z*q.y);float n=length(u);
  vec2 g=-u/max(r,n);
  o=vec4(mix(f.yz,g,m),1,clamp(m,0.,1.))*exp(k*clamp(mix(l,r-n,m),-70.,50.));
}`
];
var GLASS2 = [
  `${HEAD}void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}`,
  `${HEAD}${LENS}uniform Glass lid;uniform vec4 wear;   // glass that lies over the letters, if there is any, its colour, its brightness, its frost
uniform sampler2D M,L,A,B;   // all beads together, the profile of the edge, the picture now and the one before
uniform vec4 view,area,pa,pb,lens,look,lamp,tint,torch;uniform vec3 rest,melt;uniform vec2 has;uniform float fade;
out vec4 o;
vec4 at(vec2 p){return texture(M,(p-area.xy)/area.zw);}
float deep(vec4 m){return log(max(m.z,1e-7))/melt.x;}
vec4 pic(vec2 p){
  vec4 a=texture(A,(p-pa.xy)/pa.zw,look.x)*has.x;
  return fade<1.?mix(texture(B,(p-pb.xy)/pb.zw,look.x)*has.y,a,fade):a;
}
float sq(float x){return x*x;}
void main(){
  float px=view.z,bezel=lens.x;vec2 p=view.xy+vec2(gl_FragCoord.x,view.w-gl_FragCoord.y)*px,to,aside;
  bool under=wear.x>0.&&through(lid,p,to,aside)>0.;if(under){p=to;px=max(px,wear.w);}
  // sky: where the light comes from. Near the hand it turns towards the hand, so every gleam slides along as the hand moves
  vec2 hand=torch.xy-p;float wide=rest.z*38.,near=torch.z*exp(-dot(hand,hand)/(wide*wide));
  vec2 sky=normalize(mix(vec2(lamp.y,-lamp.x),hand/(length(hand)+wide*.12),near)+1e-5);
  vec4 f=at(p);float d=deep(f),dark=rest.y/(1.+exp(-1.75*deep(at(p-vec2(0,rest.z*.66)))/rest.z));
  // behind a drop lies the light that it has gathered
  vec4 th=at(p+sky*bezel*.95);float own=clamp(th.w/max(th.z,1e-7),0.,1.),spot=smoothstep(.1,.95,deep(th)/bezel)*own*.6;
  vec3 gold=spot>.003?(pic(p).rgb*1.15+.22)*spot:vec3(0);
  if(d<-px){o=vec4(gold,dark*(1.-spot))*look.w;return;}
  float cover=clamp(d/px+.5,0.,1.),m=clamp(f.w/f.z,0.,1.);vec2 g=f.xy/f.z;float len=min(1.,length(g));vec2 n=len>1e-4?normalize(g):vec2(0);
  // how steep it is here, k: a letter has the profile of the edge, a drop is a dome
  vec2 h=texture(L,vec2(clamp(d/bezel,0.,1.)*(255./256.)+.5/256.,.5)).xy;
  float top_=sqrt(1.-len*len*.97),k=mix((d<bezel?h.y*lens.y/bezel:0.)*len,len/top_,m),v=sqrt(k*k+1.);
  // Snell's law, as in optics.js. Through a drop the page is seen small and upside down
  float a=atan(k),b=asin(sin(a)/lens.w),bend=mix(h.x*lens.y+lens.z,bezel*(.8*top_+3.2),m)*tan(a-b);
  float t=clamp((d/(bezel*.5)-.68)/.32,0.,1.);vec2 q=p+n*bend,r=vec2(n.y,-n.x)*look.z*(1.-t*t*(3.-2.*t));
  vec4 c=pic(q);if(look.z>.05)c.rb=vec2(pic(q-r).r,pic(q+r).b);
  c.rgb=mix(vec3(dot(c.rgb,vec3(.213,.715,.072))),c.rgb,look.y);
  c=mix(c,vec4(tint.rgb,1),tint.a);
  // what the surface mirrors: e to the lamp, s across
  float lit=-dot(n,sky),tip=2.*k/(v*v),e=tip*lit,s=tip*dot(n,vec2(sky.y,-sky.x)),side=lit*mix(tip,len,m);
  // a drop is dark towards the lamp and glows on the other side, where the light leaves it
  c.rgb*=1.-.5*m*smoothstep(0.,1.,side);
  c.rgb+=c.rgb*(1.6-c.rgb)*.9*mix(.22,1.,m)*smoothstep(.05,.95,-side);
  // thin as a soap bubble: the colours follow the slope. They travel with a drop, and on a letter they come and go with the hand
  vec3 film=cos(6.2832*(vec3(0,.33,.67)+.9*len+.2*lit+dot(p,vec2(.8,.5))*.035/rest.z));
  c.rgb+=film*(.1*m+.18*near*torch.w*(1.-m))*len*len;
  // the lamp: a line on the edge and a gleam on the slope
  float far=max(0.,-lit),top=max(0.,lit),mm=1.7741,z=1.5736/mm;
  float line=exp(-sq((d/lamp.w-.6)/.62))*(.1+.9*pow(top,2.4)+.66*pow(far,2.6));
  float soft=.4*max(0.,pow(max(0.,(k*lit*.8192+1.5736)/(v*mm)),26.)-pow(z,26.))+.22*max(0.,pow(max(0.,(-k*lit*.8192+1.5736)/(v*mm)),34.)-pow(z,34.));
  // the lamp itself, mirrored small and sharp
  float pane=smoothstep(0.,.06,.15-abs(e-.66))*smoothstep(0.,.1,.24-abs(s))*step(k,1.);
  float white=min(1.,(line+(d<bezel?soft:0.))*lamp.z*(1.+.8*near)+pane*mix(.25,.95,m)*min(1.,lamp.z)),black=.5*rest.x*exp(-sq(max(d,0.)/.8))+.32*rest.x*exp(-max(d,0.)/(bezel*.3));
  float w=white+black*(1.-white);
  c=vec4(c.rgb*(1.-w)+white,c.a*(1.-w)+w)*cover;
  o=vec4(c.rgb+gold*(1.-cover),c.a+dark*(1.-cover))*look.w;
  if(under)o.rgb=min(max(mix(vec3(dot(o.rgb,vec3(.213,.715,.072))),o.rgb,wear.y),0.)*wear.z,o.a);
}`
];
var Wet = class extends Shader {
  constructor(canvas2) {
    super(canvas2);
    this.start();
  }
  start() {
    super.start();
    const { gl } = this;
    if (!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"))) throw new Error("liquid-glass: no float targets");
    this.melt = this.program(MELT, ["F", "S"]);
    this.word = this.program(GLASS2, ["M", "L", "A", "B", "T"]);
    this.blank(this.tex.C = { unit: this.units++ });
    this.target = gl.createFramebuffer();
    this.line = null;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    [[4, 0], [4, 16], [1, 32]].forEach(([n, at], i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n, gl.FLOAT, false, 36, at);
      gl.vertexAttribDivisor(i, 1);
    });
  }
  // Lyric lines share the programs, vertex buffer and context. Only the textures vary.
  select(line) {
    if (!line.own.surface || this.line === line) return;
    this.line = line;
    const { gl } = this;
    if (!line.textures) {
      line.textures = {};
      for (const [name, t] of Object.entries(this.tex)) {
        if (name !== "T") this.blank(line.textures[name] = { unit: t.unit });
      }
    } else {
      for (const t of Object.values(line.textures)) {
        gl.activeTexture(gl.TEXTURE0 + t.unit);
        gl.bindTexture(gl.TEXTURE_2D, t.id);
      }
    }
    Object.assign(this.tex, line.textures);
  }
  release(line) {
    if (this.line === line) this.line = null;
    if (line.textures) for (const t of Object.values(line.textures)) this.gl.deleteTexture(t.id);
    line.textures = null;
  }
  /** The same for a large photo that is unpacked already. It goes over in strips: all at once would hold up two or three pictures of an animation. */
  *strips(map, name, rows = 128) {
    const { gl } = this, { width: w, height: h } = map, on = () => gl.activeTexture(gl.TEXTURE0 + this.tex[name].unit);
    on();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (let y = 0; y < h; y += rows) {
      yield;
      on();
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, w, Math.min(rows, h - y), gl.RGBA, gl.UNSIGNED_BYTE, map);
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    }
    yield;
    on();
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
  }
  /** The picture in use becomes the previous one, the one that was taken in beside them is used, and the oldest is thrown away. */
  turn() {
    const { gl, tex: { A, B, C } } = this;
    [A.id, B.id, C.id] = [C.id, A.id, B.id];
    for (const t of [A, B]) {
      gl.activeTexture(gl.TEXTURE0 + t.unit);
      gl.bindTexture(gl.TEXTURE_2D, t.id);
    }
    this.blank(C);
  }
  /** rows: 9 numbers for every bead. W, H: how finely the beads are added up. lid: the glass that lies over them. */
  draw(rows, values, W, H, lid, output) {
    const { gl, canvas: c, melt, word, tex: { M } } = this;
    if (c.width < output.width) c.width = output.width;
    if (c.height < output.height) c.height = output.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    if (M.sized !== W + "x" + H) {
      M.sized = W + "x" + H;
      this.floats("M", W, H, null);
    }
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, M.id, 0);
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(melt.p);
    this.set(melt, values);
    gl.bufferData(gl.ARRAY_BUFFER, rows, gl.DYNAMIC_DRAW);
    gl.activeTexture(gl.TEXTURE0 + M.unit);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, rows.length / 9);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, M.id);
    gl.viewport(0, 0, output.width, output.height);
    gl.useProgram(word.p);
    this.set(word, values);
    if (lid) this.glass(word, "lid", lid);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (output !== c) {
      const pen = output.getContext("2d");
      pen.globalCompositeOperation = "copy";
      pen.drawImage(c, 0, output.height - c.height);
    }
  }
};
var Liquid = class extends Letters {
  resetTorch() {
    this.torch = { x: 0, y: 0, near: 0, fast: 0, at: null, here: 0, run: -1, due: false };
  }
  resized() {
    if (!this.own.lyrics) return super.resized();
    const box = this.box(), old = this.b0, active = this.el.parentElement.hasAttribute("aria-current");
    const fits = b => b && b.w === box.w && b.h === box.h && b.size === box.size;
    if (fits(this.b)) return;
    // Cancel unfinished outlines before they can replace the new layout.
    this.halt?.();
    this.halt = null;
    clearTimeout(this.later);
    this.last = this.pass = null;
    if (old && this.beads) {
      if (fits(old)) {
        this.b = old;
        this.finishReflow();
        return;
      }
      // Reflow intact text immediately. Keep scattered droplets centred until recut.
      const drops = this.split && !active;
      this.el.toggleAttribute("data-reflow", !drops);
      if (drops) {
        // The pane includes empty margins. Fit the letters, keeping the new font scale.
        const inkWidth = this.ink.x1 - this.ink.x0 + old.size * .3;
        const k = Math.min(box.size / old.size, box.w / Math.max(1, inkWidth), box.h / old.h);
        this.canvas.style.transformOrigin = `${old.w / 2 - this.area.x}px ${old.h / 2 - this.area.y}px`;
        this.canvas.style.transform = `translate(${(box.w - old.w) / 2}px,${(box.h - old.h) / 2}px) scale(${k})`;
      }
    }
    this.b = null;
    this.later = setTimeout(() => this.refresh(true), active ? 24 : 90);
  }
  finishReflow() {
    this.canvas.style.transform = this.canvas.style.transformOrigin = "";
    this.el.removeAttribute("data-reflow");
  }
  build() {
    super.build();
    const c = this.canvas = make("lg-wet", null, "canvas");
    this.off = [];
    this.voice = new Voice(this);
    this.resetTorch();
    this.fade = 1;
    this.sharp = 1;
    this.late = 0;
    const surface = this.own.surface;
    try {
      if (surface && !surface.wet) {
        const shared = document.createElement("canvas");
        surface.wet = new Wet(shared);
        shared.addEventListener("webglcontextrestored", () => surface.wet?.start());
      }
      this.wet = surface?.wet || new Wet(c);
    } catch {
      this.wet = null;
      return;
    }
    this.pane.appendChild(c);
    this.lost = this.wet.gl.isContextLost();
    this.on(this.wet.canvas, "webglcontextlost", (e) => {
      e.preventDefault();
      this.lost = true;
      this.busy = false;
      this.halt?.();
      this.beads = null;
      float.delete(this);
      if (this.own.lyrics) this.el.classList.remove("lg-letters");
    });
    this.on(this.wet.canvas, "webglcontextrestored", () => {
      var _a;
      (_a = this.coming) == null ? void 0 : _a.off();
      if (!surface) this.wet.start();
      this.textures = null;
      this.lost = false;
      this.taken = this.asked = this.coming = this.beads = null;
      float.delete(this);
      this.refresh(true);
    });
    this.wire();
  }
  depart(target) {
    if ((this.departure?.target ?? this.split ?? 0) === target && !(this.departure && reduceMotion.matches)) return;
    const from = this.split ?? 0;
    if (!this.beads || reduceMotion.matches || target === from) {
      this.departure = null;
      this.split = target;
      this.mist = target === 1 ? 1 : 0;
      this.draw();
      return;
    }
    for (const b of this.beads.list) b.startFlow = b.flow ?? 0;
    this.departure = { from, target, mist: this.mist ?? 0, start: performance.now(), duration: target === 1 ? 3600 : target > from ? 3200 : 280 };
  }
  on(t, n, f, o) {
    t.addEventListener(n, f, o);
    this.off.push(() => t.removeEventListener(n, f, o));
  }
  /** The picture behind the letters, if there is one a shader can read. */
  get picture() {
    const s = this.wet && !this.blind && sourceOf(this.el, this.own.source);
    return s && PICTURES[s.tagName] ? s : null;
  }
  bend(b, o, dpr2) {
    var _a;
    const source = this.picture, wet = this.wet && !!source;
    (_a = this.halt) == null ? void 0 : _a.call(this);
    this.halt = null;
    if (this.own.lyrics && (!wet || this.lost)) {
      this.flows = true;
      this.beads = null;
      float.delete(this);
      this.el.classList.remove("lg-letters");
      return;
    }
    this.flows = wet;
    for (const e of [this.view, this.tint, this.pic, this.cast]) e.style.display = wet ? "none" : "";
    this.canvas.style.display = wet ? "" : "none";
    this.el.classList.toggle("lg-liquid", wet);
    if (!this.own.lyrics) this.el.classList.toggle("lg-letters", !wet || !!this.beads || !!this.due);
    else if (!this.beads) this.el.classList.remove("lg-letters");
    if (wet) {
      // Supersample the thin strokes in the compact player.
      if (this.own.lyrics && b.size < 26) dpr2 = Math.max(dpr2, 1.5);
      const active = this.own.lyrics && this.el.parentElement.hasAttribute("aria-current");
      this.halt = inPortions(this.cutting(b, o, dpr2), 7, active);
      return;
    }
    this.beads = this.due = null;
    float.delete(this);
    super.bend(b, o, dpr2);
  }
  /** Cuts the word into beads. What is on the screen stays as it is until the new ones are ready: first the plain text, later the old word. */
  *cutting(b, o, dpr2) {
    var _a, _b;
    if (config.engine === "copy") (_b = (_a = this.picture) == null ? void 0 : _a.decode) == null ? void 0 : _b.call(_a).catch(() => {
    });
    // A round instrumental marker would otherwise yield just one bead per dot.
    if (this.own.lyrics && this.el.textContent === "•••") o = { ...o, bezel: Math.max(1, b.size * .05) };
    const k = Math.min(2, dpr2, 140 / b.size, Math.sqrt(9e5 / (b.w * b.h))), { W, H, far, soft: soft2, opt: { bezel } } = yield* this.outline(b, o, k), data = new Float32Array(W * H * 4);
    for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) {
      if (!x && !(y & 31)) yield;
      data[i * 4] = far[i];
      data[i * 4 + 1] = (soft2[x < W - 1 ? i + 1 : i] - soft2[x ? i - 1 : i]) * k / 2;
      data[i * 4 + 2] = (soft2[y < H - 1 ? i + W : i] - soft2[y ? i - W : i]) * k / 2;
    }
    const cut2 = yield* cutUp((x, y) => far[Math.min(H - 1, Math.floor(y * k)) * W + Math.min(W - 1, Math.floor(x * k))], b.w, b.h, bezel);
    const h = profiles[o.profile] || profiles.drop, table = new Float32Array(1024), e = 1e-3;
    for (let i = 0; i < 256; i++) {
      const t = Math.min(1 - e, Math.max(e, i / 255));
      table[i * 4] = h(i / 255);
      table[i * 4 + 1] = (h(t + e) - h(t - e)) / (2 * e);
    }
    yield;
    const { wet } = this, give = () => {
      wet.select(this);
      wet.floats("F", W, H, data);
      wet.floats("S", cut2.W, cut2.H, cut2.sum, true);
      wet.floats("L", 256, 1, table);
    };
    const beads = new Beads(cut2.seeds, b.size, { x: 0, y: 0, w: b.w, h: b.h }, this.own.lyrics), fresh = !this.beads;
    if (fresh && !this.own.lyrics) {
      give();
      yield true;
      if (config.engine === "copy") {
        this.stagePicture(this.picture);
        yield true;
      }
      this.b0 = b;
      this.place(true, beads);
      yield true;
    }
    const source = this.picture;
    if (!source) {
      this.refresh(true);
      return;
    }
    this.halt = null;
    this.opt = { ...this.o, bezel };
    this.b0 = b;
    this.softness = cut2.soft;
    this.beads = beads;
    if (this.own.lyrics) this.finishReflow();
    const xs = this.beads.list.map((o2) => o2.hx), ys = this.beads.list.map((o2) => o2.hy);
    this.ink = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    if (!fresh || this.own.lyrics) give();
    this.place(true);
    if (!this.own.lyrics || !this.taken) this.take(source);
    if (this.blind) return;
    float.add(this);
    const then = this.due;
    this.due = null;
    if (then) then();
    else this.draw();
    if (this.own.lyrics && (this.departure || this.split === .31)) wakeFrame();
  }
  shine(...a) {
    if (!this.flows) super.shine(...a);
  }
  paint() {
    super.paint();
    this.dye = null;
  }
  apply(o) {
    if (!this.flows) return super.apply(o);
    if (this.beads) {
      this.opt = { ...o, bezel: this.opt.bezel };
      this.swap();
      this.draw();
    }
  }
  /** Has another picture taken the place of the one behind the letters? */
  swap() {
    const s = this.picture;
    if (s && s !== this.source) {
      this.take(s);
      this.place(true);
    }
  }
  /** The canvas is larger than the text, so there is room to roll about, but no larger than the picture. */
  place(force, beads = this.beads) {
    if (!force && this.own.lyrics && this.b !== this.b0) return;
    const s = this.picture;
    if (!s || !beads) return;
    const b = this.b0, p = this.pane.getBoundingClientRect(), r = s.getBoundingClientRect(), k = p.width / b.w || 1, room2 = b.size * 2.4;
    const box = { x: (r.left - p.left) / k, y: (r.top - p.top) / k, w: r.width / k, h: r.height / k }, was = this.over;
    if (!force && was && ["x", "y", "w", "h"].every((n) => Math.abs(was[n] - box[n]) < 0.3)) return;
    this.over = box;
    const x = Math.floor(Math.max(-room2, Math.min(0, box.x))), y = Math.floor(Math.max(-room2, Math.min(0, box.y)));
    const w = Math.ceil(Math.min(b.w + room2, Math.max(b.w, box.x + box.w)) - x), h = Math.ceil(Math.min(b.h + room2, Math.max(b.h, box.y + box.h)) - y), was2 = this.area;
    if (force || !was2 || was2.x !== x || was2.y !== y || was2.w !== w || was2.h !== h) {
      const ratio = Math.max(window.devicePixelRatio || 1, this.own.lyrics && b.size < 26 ? 1.5 : 1);
      const q = Math.min(2, ratio, Math.sqrt(5e6 / (w * h))) * this.sharp, c = this.canvas, W = Math.round(w * q), H = Math.round(h * q);
      if (c.width !== W) c.width = W;
      if (c.height !== H) c.height = H;
      this.area = { x, y, w, h, q: c.width / w, m: Math.min(q, Math.sqrt(14e5 / (w * h))) };
      Object.assign(c.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
      Object.assign(beads.room, { x: Math.max(x, box.x), y: Math.max(y, box.y), w: Math.min(w, box.w), h: Math.min(h, box.h) });
    }
    if (!force) this.draw();
  }
  /** Takes the picture in; if another one was there, the new one fades in over it. */
  take(source) {
    var _a, _b, _c, _d, _e, _f, _g;
    this.wet.select(this);
    if (this.source !== source) {
      (_a = this.source) == null ? void 0 : _a.removeEventListener("load", this.fresh);
      (_b = this.source) == null ? void 0 : _b.removeEventListener("loadeddata", this.fresh);
      (_c = this.reel) == null ? void 0 : _c.call(this);
      this.reel = this.lent = null;
      this.source = source;
      this.taken = null;
      this.fresh = () => {
        if (!this.dead) {
          this.take(this.source);
          this.draw();
        }
      };
      source.addEventListener("load", this.fresh);
      source.addEventListener("loadeddata", this.fresh);
      (_d = this.box2) == null ? void 0 : _d.disconnect();
      this.box2 = new ResizeObserver(() => this.place());
      this.box2.observe(source);
      (_e = this.nest) == null ? void 0 : _e.disconnect();
      this.nest = new MutationObserver(() => {
        if (!this.dead && this.beads) {
          this.swap();
          this.draw();
        }
      });
      if (source.parentNode) this.nest.observe(source.parentNode, { childList: true });
    }
    if (source.tagName === "VIDEO") {
      this.reel ||= follow(source, () => {
        if (this.dead || !this.beads) return;
        if (this.lent || !this.taken || source.readyState < 2) this.take(source);
        else this.wet.picture(source, true);
        if (!this.busy) this.draw();
      });
      const still = shownOf(source);
      if (!still || still !== source && this.lent === still) return;
      this.lent = still === source ? null : still;
    }
    const pic = this.lent || source, key = pic.currentSrc || pic.src || "canvas", [w, h] = PICTURES[pic.tagName](pic), film = pic.tagName === "VIDEO";
    let ok;
    if (!w || key === this.taken && pic.tagName === "IMG") return;
    if (pic.complete === false) return;
    const large = Math.max(w, h) > this.wet.most, it = ((_f = this.coming) == null ? void 0 : _f.key) === key ? this.coming : this.beside(pic) || this.taken && config.engine === "copy" && pic.decode ? this.bring(key, pic) : null;
    if (it && it.ok === void 0) {
      it.wanted = true;
      return;
    }
    try {
      ok = !!(it == null ? void 0 : it.ok) || !large && this.wet.picture(pic, film, this.wet.tex.C);
      if (!ok && !large && pic.decode) {
        this.tries = this.asked === key ? this.tries + 1 : 1;
        this.asked = key;
        if (this.tries < 7) {
          pic.decode().catch(() => {
          }).then(() => setTimeout(this.fresh, 40 * this.tries));
          return;
        }
      }
      ok ||= this.wet.picture(smaller(pic, w, h), film, this.wet.tex.C);
    } catch {
    }
    if (!ok) {
      this.blind = true;
      this.refresh(true);
      return;
    }
    (_g = this.coming) == null ? void 0 : _g.off();
    this.coming = null;
    this.wet.turn();
    if (this.taken || this.bare) {
      this.before = this.now;
      this.fade = 0;
      animate(this);
    }
    this.taken = key;
    this.asked = null;
    this.now = {};
    this.bare = false;
  }
  /**
   * Unpacking a large photo takes fifty milliseconds, and the page stands still meanwhile. Chromium does it beside the
   * page if it gets the file itself, which is in its cache by now. Safari and Firefox do it when they are asked to, and
   * hand the picture over quickly after that.
   */
  beside(pic) {
    return config.engine === "live" && !!window.createImageBitmap && pic.tagName === "IMG" && Math.max(...PICTURES.IMG(pic)) <= this.wet.most;
  }
  /** { ok }: undefined until it is there, false where that is not possible. */
  bring(key, pic) {
    var _a, _b;
    if (((_a = this.coming) == null ? void 0 : _a.key) === key) return this.coming;
    (_b = this.coming) == null ? void 0 : _b.off();
    const it = this.coming = { key };
    it.done = new Promise((end) => {
      it.off = () => {
        var _a2;
        (_a2 = it.halt) == null ? void 0 : _a2.call(it);
        end(false);
      };
      if (!this.beside(pic)) {
        pic.decode().catch(() => {
        }).then(() => end(false));
        return;
      }
      fetch(key, { mode: "same-origin", cache: "only-if-cached" }).then((r) => r.ok ? r.blob() : null).then((b) => b && createImageBitmap(b, { premultiplyAlpha: "none" })).catch(() => null).then((map) => {
        if (!map || this.coming !== it || this.dead) {
          map == null ? void 0 : map.close();
          end(false);
          return;
        }
        const { wet } = this;
        it.halt = inPortions((function* () {
          yield* wet.strips(map, "C");
          map.close();
          end(true);
        })(), 3);
      });
    }).then((ok) => {
      it.ok = ok;
      if (it.wanted && this.coming === it && !this.dead) this.fresh();
    });
    return it;
  }
  /** Gets the picture ready that will be behind the letters next, so that nothing has to wait once it is there. */
  async ahead(pic) {
    var _a;
    await ((_a = pic.decode) == null ? void 0 : _a.call(pic).catch(() => {
    }));
    if (!this.wet || this.dead || !pic.naturalWidth) return;
    const key = pic.currentSrc || pic.src;
    if (this.beside(pic)) {
      await this.bring(key, pic).done;
      return;
    }
    if (config.engine !== "copy") return;
    await bedAhead(pic);
    await new Promise((f) => requestAnimationFrame(f));
    this.stagePicture(pic);
  }
  /** Hands it over now, for take() to find. */
  stagePicture(pic) {
    var _a;
    if ((pic == null ? void 0 : pic.tagName) !== "IMG" || !pic.complete || !pic.naturalWidth || this.dead || this.blind) return;
    const key = pic.currentSrc || pic.src;
    if (((_a = this.coming) == null ? void 0 : _a.key) === key || this.taken === key || Math.max(...PICTURES.IMG(pic)) > this.wet.most) return;
    try {
      if (this.wet.picture(pic, false, this.wet.tex.C)) this.coming = { key, ok: true, off() {
      } };
    } catch {
    }
  }
  /** Is there anything to draw with yet? If not, it is asked again in the next frame. */
  get compiled() {
    let ok;
    try {
      ok = this.wet.ready;
    } catch {
      this.blind = true;
      this.refresh(true);
      return false;
    }
    if (!ok) this.wait ||= requestAnimationFrame(() => {
      this.wait = 0;
      this.draw();
    });
    return ok;
  }
  draw() {
    var _a, _b, _c, _d, _e;
    const { beads, wet, area: a, opt: o, over, source: s } = this;
    if (!beads || this.dead || this.lost || !this.compiled) return;
    if (config.engine === "copy") this.where = this.pane.getBoundingClientRect();
    this.bare ||= !this.now;
    const at = s && fitted(s, over.w, over.h, this.lent || s);
    if (this.now && at) this.now.box = [over.x + at.x, over.y + at.y, at.w, at.h];
    const { size } = this.b0, { list } = beads, { torch } = this, blur = size * 0.045, rows = ((_a = this.rows) == null ? void 0 : _a.length) === list.length * 9 ? this.rows : this.rows = new Float32Array(list.length * 9);
    // Hold each stage between lines without running the pointer simulation.
    let progress = 1;
    if (this.departure) {
      const { from, target, mist, start, duration } = this.departure;
      const t = Math.min(1, (performance.now() - start) / duration);
      // Keep the breakup at 1.8 s while the detached droplets fade over 3.6 s.
      const u = target === 1 ? Math.min(1, t * 2) : t;
      progress = u * u * (3 - 2 * u);
      this.split = from + (target - from) * progress;
      this.mist = mist + ((target === 1 ? 1 : 0) - mist) * t * t * (3 - 2 * t);
      if (t === 1) {
        this.split = target;
        this.departure = null;
      }
    }
    const mist = this.mist ?? 0;
    const time = this.split && !reduceMotion.matches ? performance.now() / 1000 : 0;
    list.forEach((b, i) => {
      let x = b.x, y = b.y, m = b.m;
      if (this.split || this.departure) {
        // Ease the whole journey of each drop, even when the next line arrives mid-flight.
        const delay = .64 * (i * .618034 % 1) + .13 * b.hx / this.b0.w;
        const u = Math.max(0, Math.min(1, ((this.departure?.target ?? this.split) - delay) / .23));
        const goal = u * u * (3 - 2 * u);
        b.flow = (b.startFlow ?? 0) * (1 - progress) + goal * progress;
      } else b.flow = 0;
      if (b.flow && !b.out) {
        const flow = b.flow;
        const phase = i * 19.3 + time * .4 * (1.8 + b.turn);
        x += size * flow * (b.turn * .46 + .12 * Math.cos(phase));
        y -= size * flow * (.28 + .2 * Math.sin(phase * 1.27) + .18 * mist);
        m += (1 - m) * flow;
      }
      const j = i * 9;
      rows[j] = b.hx;
      rows[j + 1] = b.hy;
      rows[j + 2] = x;
      rows[j + 3] = y;
      rows[j + 4] = b.r * (1 - .32 * mist);
      rows[j + 5] = m;
      rows[j + 6] = b.a;
      rows[j + 7] = b.b;
      rows[j + 8] = Math.max(b.reach, b.r * 1.6) + blur * 3.4;
    });
    const r = o.light * Math.PI / 180, t = this.dye ||= rgba(getComputedStyle(this.tint).backgroundColor);
    wet.select(this);
    wet.draw(rows, {
      area: [a.x, a.y, a.w, a.h],
      view: [a.x, a.y, 1 / a.q, this.canvas.height],
      size: [this.b0.w, this.b0.h],
      melt: [30 / size, this.softness, o.bezel],
      pa: ((_b = this.now) == null ? void 0 : _b.box) || [0, 0, 1, 1],
      pb: ((_c = this.before) == null ? void 0 : _c.box) || [0, 0, 1, 1],
      has: [((_d = this.now) == null ? void 0 : _d.box) ? 1 : 0, ((_e = this.before) == null ? void 0 : _e.box) ? 1 : 0],
      fade: this.fade,
      lens: [o.bezel, o.depth, o.gap, o.ior],
      look: [Math.log2(1 + o.blur), o.saturate, o.rainbow, Math.max(0, Math.min(1, o.amount * (this.seen ?? 1))) * (1 - mist)],
      lamp: [Math.cos(r), Math.sin(r), o.shine, o.rim],
      tint: [t[0] / 255, t[1] / 255, t[2] / 255, t[3]],
      rest: [o.shade, 0.42, blur],
      torch: [torch.x, torch.y, torch.near, torch.fast],
      wear: this.lid ? [1, this.lid.saturate, this.lid.bright, this.lid.blur] : [0, 1, 1, 0]
    }, Math.round(a.w * a.m), Math.round(a.h * a.m), this.lid, this.canvas);
    if (list.length) {
      this.el.classList.add("lg-letters");
      this.own.surface?.ready?.();
    }
    if (this.own.lyrics) this.el.toggleAttribute("data-evaporated", mist === 1);
    spill(this);
  }
  /**
   * Safari and Firefox: other glass may pass over the letters, and what it shows of them they have to draw themselves.
   * list: all the glass on the same picture, see places() in bed.js, whose corner is at (left, top) in the window.
   * One piece has to do: the one that covers most of the word.
   */
  under(list, left, top) {
    if (!this.beads || !this.area) return;
    const p = this.pane.getBoundingClientRect(), k = p.width / this.b0.w || 1, { ink: i, area: a } = this;
    let lid = null, most = 0;
    for (const g of list) {
      if (!g.el) continue;
      const x = (g.x + left - p.left) / k, y = (g.y + top - p.top) / k, w = g.w * g.sx / k / 2, h = g.h * g.sy / k / 2;
      const on = (x0, y0, x1, y1) => Math.max(0, Math.min(x + w, x1) - Math.max(x - w, x0)) * Math.max(0, Math.min(y + h, y1) - Math.max(y - h, y0)), much = on(i.x0, i.y0, i.x1, i.y1) * 1e3 + on(a.x, a.y, a.x + a.w, a.y + a.h);
      if (much > most && above(g.el, this.el)) {
        most = much;
        lid = { ...g, x, y, sx: g.sx / k, sy: g.sy / k, blur: g.blur / k };
      }
    }
    const key = lid && [lid.x, lid.y, lid.sx * lid.w, lid.sy * lid.h, lid.k * 50, lid.saturate * 50, lid.bright * 50, lid.blur * 5].map((v) => Math.round(v * 20)).join();
    if (key === this.lying) return;
    this.lying = key;
    this.lid = lid;
    if (!this.busy) this.draw();
  }
  /** Is there any of this glass in that part of the window? */
  covers(f) {
    const { where: p, b0: { w, size } } = this, k = p.width / w || 1;
    return this.beads.list.some((b) => {
      const r = (Math.max(b.reach, b.r * 1.6) + size * 0.12) * k, x = p.left + b.x * k, y = p.top + b.y * k;
      return x + r > f.left && x - r < f.right && y + r > f.top && y - r < f.bottom;
    });
  }
  /** Where drawing takes too long it gets coarser, and where that does not help the letters lie still. */
  keepUp() {
    const now = performance.now(), gap = now - this.then;
    this.then = now;
    this.late = Math.max(0, this.late + (gap > 150 ? 2 : gap > Math.max(45, motionPeriod + 18) ? 1 : -1));
    if (this.late < 16) return true;
    this.late = 0;
    if (gap < 150 && this.sharp > 0.55) {
      this.sharp *= 0.72;
      this.place(true);
      return true;
    }
    this.blind = true;
    this.refresh(true);
    return false;
  }
  /* ---- hands ---- */
  /** From the window to px of the text box. */
  point(e) {
    var _a;
    const p = this.pane.getBoundingClientRect(), k = p.width / (((_a = this.b0) == null ? void 0 : _a.w) || p.width) || 1;
    return { x: (e.clientX - p.left) / k, y: (e.clientY - p.top) / k };
  }
  wire() {
    const { el } = this, mine = ({ target: t }) => t instanceof Node && (t === this.source || el.contains(t) || t.contains(el));
    this.on(el, "pointerdown", (e) => {
      if (this.own.lyrics?.lyricDrops === false || e.button || this.grip || !this.beads || calm()) return;
      this.grip = { id: e.pointerId, at: this.point(e), from: this.point(e), slow: e.pointerType === "touch" };
      if (this.grip.slow) this.grip.timer = setTimeout(() => {
        if (this.grip) {
          this.grip.slow = false;
          this.tap(this.grip.at);
        }
      }, 160);
      else {
        e.preventDefault();
        this.tap(this.grip.at);
      }
      el.dataset.lgHeld = "";
    });
    this.on(window, "pointermove", (e) => {
      var _a;
      const g = this.grip;
      if (!this.beads || calm() || (g ? e.pointerId !== g.id : e.pointerType === "touch")) return;
      if (!g && !mine(e)) {
        this.last = null;
        this.beckon(null);
        return;
      }
      const p = this.point(e);
      if (g) {
        g.at = p;
        if (Math.abs(p.x - g.from.x) > 6 && Math.abs(p.x - g.from.x) > Math.abs(p.y - g.from.y)) g.slow = false;
        if (g.slow) return;
      }
      this.beckon(p);
      if (this.own.lyrics?.lyricDrops === false) return;
      if (this.last) {
        this.pass = { x: p.x, y: p.y, from: ((_a = this.pass) == null ? void 0 : _a.from) || this.last };
        animate(this);
      }
      this.last = p;
    }, { passive: true });
    const up = (e) => {
      const g = this.grip;
      if (!g || e.pointerId !== g.id) return;
      clearTimeout(g.timer);
      this.grip = null;
      delete el.dataset.lgHeld;
      if (e.pointerType === "touch") {
        this.last = null;
        this.beckon(null);
      }
      if (g.slow && e.type === "pointerup") this.tap(g.at);
    };
    this.on(window, "pointerup", up);
    this.on(window, "pointercancel", up);
    this.on(el, "pointerleave", () => {
      if (!this.grip) {
        this.last = null;
        this.beckon(null);
      }
    });
    this.on(window, "blur", () => {
      clearTimeout(this.grip?.timer);
      this.grip = this.last = this.pass = null;
      delete el.dataset.lgHeld;
      this.beckon(null);
    });
    this.on(el, "touchmove", (e) => {
      if (this.grip && !this.grip.slow && e.cancelable) e.preventDefault();
    }, { passive: false });
    this.on(window, "scroll", () => this.place(), { passive: true, capture: true });
  }
  tap({ x, y }) {
    this.splash(x, y);
  }
  /** The light turns towards the hand, and back to where it was once the hand has gone. */
  beckon(at) {
    if (!this.ink || this.own.lyrics?.lyricShine === false) return;
    const h = this.torch, { x0, x1, y0, y1 } = this.ink, far = this.b0.size * 2.2;
    if (at && (at.x < x0 - far || at.y < y0 - far || at.x > x1 + far || at.y > y1 + far)) at = null;
    if (!at && (!h.here || h.run >= 0)) return;
    if (at && h.near < 0.02) {
      h.x = at.x;
      h.y = at.y;
    }
    h.run = -1;
    h.here = at ? 1 : 0;
    h.at = at || { x: h.x, y: h.y };
    animate(this);
  }
  /** Is it still on its way? */
  turning(dt) {
    const h = this.torch, { size } = this.b0, { x0, x1, y0, y1 } = this.ink, from = x0 - size * 0.6, way = x1 - x0 + size * 1.2;
    if (h.due && !this.beads.list.some((b) => b.out)) {
      h.due = false;
      if (!h.here) {
        h.run = 0;
        h.here = 1;
        h.near = 0;
        h.x = from;
        h.y = y0;
      }
    }
    if (h.run >= 0) {
      const t = h.run = Math.min(1, h.run + dt / 1.5);
      h.at = { x: from + way * t * t * (3 - 2 * t), y: y0 + (y1 - y0) * t };
      if (t === 1) {
        h.run = -1;
        h.here = 0;
      }
    }
    if (!h.at) return h.due;
    const dx = h.at.x - h.x, dy = h.at.y - h.y, k = 1 - Math.exp(-dt / 0.08);
    h.x += dx * k;
    h.y += dy * k;
    h.near += (h.here - h.near) * (1 - Math.exp(-dt / (h.here ? 0.12 : 0.22)));
    h.fast += (Math.min(1, Math.hypot(dx, dy) / size * 2.5) - h.fast) * (1 - Math.exp(-dt / 0.14));
    if (h.run >= 0 || Math.abs(h.here - h.near) > 0.01 || h.fast > 0.01 || Math.hypot(dx, dy) > 0.3) return true;
    h.near = h.here;
    h.fast = 0;
    h.at = null;
    return h.due;
  }
  /** Now, or as soon as the letters are ready for it. Where nothing can flow, or nobody wants it to, nothing happens. */
  when(fn) {
    if (this.flows && !calm()) {
      if (this.beads) fn();
      else this.due = fn;
    }
    return this;
  }
  /** The letters around (x, y), in px from the top left corner of the text, fly apart into drops. */
  splash(x, y, reach = 1.1, power = 5.2) {
    return this.when(() => {
      const s = this.b0.size;
      this.beads.burst(x, y, s * reach, s * power);
      this.torch.due = this.own.lyrics?.lyricShine !== false;
      if (!this.own.lyrics) this.voice.struck();
      animate(this);
    });
  }
  /** The word starts as scattered drops and comes together. */
  gather() {
    this.el.classList.add("lg-letters");
    return this.when(() => {
      this.beads.scatter();
      this.torch.due = true;
      this.beads.loose = [];
      this.draw();
      animate(this);
    });
  }
  tick(dt) {
    const { beads, pass } = this;
    if (!beads || this.dead || this.lost) return false;
    if (!this.compiled) return !!this.beads;
    if (!this.keepUp()) return false;
    if (pass) beads.sweep(pass.from.x, pass.from.y, pass.x, pass.y, (pass.x - pass.from.x) / dt, (pass.y - pass.from.y) / dt, this.b0.size * (this.grip ? 0.2 : 0.1));
    this.pass = null;
    if (this.fade < 1 && (this.fade = Math.min(1, this.fade + dt / 0.5)) === 1) {
      this.wet.select(this);
      this.wet.blank(this.wet.tex.B);
    }
    if (beads.loose.length && this.own.lyrics?.lyricShine !== false) this.torch.due = true;
    const more = [beads.step(dt), this.turning(dt)].includes(true);
    if (!this.own.lyrics) this.voice.step(dt);
    else beads.loose.length = beads.home.length = 0;
    this.draw();
    this.busy = more || this.fade < 1;
    if (!this.busy) this.then = void 0;
    return this.busy;
  }
  destroy() {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j;
    stop(this);
    (_a = this.halt) == null ? void 0 : _a.call(this);
    float.delete(this);
    this.off.forEach((f) => f());
    (_b = this.box2) == null ? void 0 : _b.disconnect();
    (_c = this.nest) == null ? void 0 : _c.disconnect();
    (_d = this.coming) == null ? void 0 : _d.off();
    clearTimeout((_e = this.grip) == null ? void 0 : _e.timer);
    cancelAnimationFrame(this.wait);
    (_f = this.reel) == null ? void 0 : _f.call(this);
    (_g = this.source) == null ? void 0 : _g.removeEventListener("load", this.fresh);
    (_h = this.source) == null ? void 0 : _h.removeEventListener("loadeddata", this.fresh);
    if (this.own.surface) this.wet?.release(this);
    else (_j = (_i = this.wet) == null ? void 0 : _i.gl.getExtension("WEBGL_lose_context")) == null ? void 0 : _j.loseContext();
    this.el.classList.remove("lg-liquid");
    delete this.el.dataset.lgHeld;
    super.destroy();
  }
};

// src/index.js
var kinds = { panel: Pane, tabs: Tabs, switch: Switch, slider: Slider, scrubber: Scrubber, button: Button, clear: Clear, text: Liquid };
var made2 = /* @__PURE__ */ new WeakMap();
var waiting2 = /* @__PURE__ */ new Set();
function glass2(target, options = {}) {
  if (typeof document === "undefined") return null;
  const list = typeof target === "string" ? [...document.querySelectorAll(target)] : target instanceof Element ? [target] : [...target || []];
  const out = list.map((el) => {
    const { type = el.dataset.glass || "panel", ...o } = options, late = waiting2.delete(el), old = !late && glass2.get(el);
    if (old) return old.set(o);
    const Kind = kinds[type];
    if (!Kind) throw new Error(`liquid-glass: unknown type "${type}"`);
    const it = new Kind(el, o);
    made2.set(el, it);
    return it;
  });
  return list.length === 1 ? out[0] : out;
}
glass2.get = (el) => {
  if (waiting2.has(el)) return glass2(el);
  const it = made2.get(el);
  return it && !it.dead ? it : null;
};
glass2.remove = (el) => {
  var _a;
  if (!waiting2.delete(el)) (_a = glass2.get(el)) == null ? void 0 : _a.destroy();
  made2.delete(el);
};
var all2 = (n) => n.nodeType === 1 ? [n, ...n.querySelectorAll("[data-glass]")].filter((e) => !e.closest(".lg-space,.lg-bent")) : [];
function later(list) {
  const make2 = (el) => {
    if (!waiting2.has(el) || !el.isConnected) return waiting2.delete(el);
    if (el.dataset.glass === "text" && document.fonts && document.fonts.status !== "loaded") return document.fonts.ready.then(() => {
      if (waiting2.has(el)) glass2(el);
    });
    glass2(el);
  };
  const idle3 = window.requestIdleCallback || ((f) => setTimeout(f, 30)), far = [], first = [];
  const near = new IntersectionObserver((seen) => seen.forEach((e) => {
    if (e.isIntersecting) {
      near.unobserve(e.target);
      make2(e.target);
    }
  }), { rootMargin: "50% 0px" });
  list.forEach((el) => {
    const r = el.getBoundingClientRect();
    waiting2.add(el);
    (r.top > innerHeight || r.bottom < 0 ? far : first).push(el);
  });
  first.sort((a, b) => (a.dataset.glass === "text") - (b.dataset.glass === "text"));
  const rest2 = () => {
    const el = far.shift();
    if (!el) return near.disconnect();
    idle3(() => {
      try {
        make2(el);
      } finally {
        rest2();
      }
    }, { timeout: 400 });
  };
  (function next() {
    const until2 = performance.now() + 14;
    try {
      while (first.length && performance.now() < until2) make2(first.shift());
    } finally {
      if (first.length) setTimeout(next);
      else {
        far.forEach((el) => near.observe(el));
        rest2();
      }
    }
  })();
}
function auto(root = document) {
  const add = (e) => {
    if (e.hasAttribute("data-glass") && !glass2.get(e)) glass2(e);
  };
  const drop = (e) => {
    if ((made2.has(e) || waiting2.has(e)) && !e.isConnected) glass2.remove(e);
  };
  const top = root === document ? document.documentElement : root;
  later(all2(top).filter((e) => e.hasAttribute("data-glass") && !glass2.get(e)));
  const seen = new MutationObserver((list) => list.forEach((m) => {
    if (m.type === "attributes") {
      const e = m.target;
      if (m.oldValue === e.getAttribute("data-glass")) return;
      if (made2.has(e) || waiting2.has(e)) glass2.remove(e);
      if (!e.closest(".lg-space,.lg-bent")) add(e);
      return;
    }
    m.removedNodes.forEach((n) => all2(n).forEach(drop));
    m.addedNodes.forEach((n) => all2(n).forEach(add));
  }));
  seen.observe(top, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-glass"], attributeOldValue: true });
  return () => seen.disconnect();
}
export {
  auto,
  config,
  defaults,
  glass2 as glass,
  play
};
