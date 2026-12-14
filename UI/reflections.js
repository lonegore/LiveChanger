// A shallow pool seen at an angle. Each crest fades before it reaches the
// edges; changing the decay alters how many crests remain visible.
function createReflections(canvas, controls) {
  const ctx = canvas.getContext('2d');
  const view = canvas.closest('.view');
  const panel = canvas.closest('.effect-panel');
  const tau = 2 * Math.PI;
  const drops = [];
  let phase = 0.4, clock = 0, peak = 0, level = 0;
  let amount, decay, light;

  function point(event) {
    const box = canvas.getBoundingClientRect();
    return {
      x: Math.max(0.13, Math.min(0.9, (event.clientX - box.left) / box.width)),
      y: Math.max(0.18, Math.min(0.82, (event.clientY - box.top) / box.height)),
    };
  }
  canvas.onpointerdown = (event) => {
    if (event.button !== 0 || reduceMotion.matches) return;
    if (drops.length === 5) drops.shift();
    drops.push({ ...point(event), age: 0 });
    interactiveFrames(450);
  };

  function glow(cx, cy, width, height, color, alpha) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(width, height);
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, color);
    gradient.addColorStop(1, 'transparent');
    ctx.fillStyle = gradient;
    ctx.globalAlpha = alpha;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }

  function paint(delta) {
    if (panel.inert || !view.classList.contains('active')) return false;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return false;
    const width = Math.round(w * devicePixelRatio), height = Math.round(h * devicePixelRatio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.setTransform(width / w, 0, 0, height / h, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const still = reduceMotion.matches;
    const dt = still ? 0 : Math.min(delta, 80) / 1000;
    const follow = (a, b) => still || a == null ? b : b + (a - b) * Math.exp(-dt * 10);
    amount = follow(amount, controls.amount.value / 100);
    decay = follow(decay, (controls.decayTenths.value - 4) / 56);
    light = follow(light, controls.brightness.value / 100);
    level = follow(level, still ? 0 : peak);
    clock += dt;
    phase = (phase + dt * (0.66 + 0.24 * amount + level * 1.4)) % 1;
    const cx = 0.52 * w, cy = 0.51 * h;
    const color = getComputedStyle(canvas).color;
    const energy = 0.24 + 0.55 * Math.sqrt(amount) + 0.21 * level;
    const shine = 0.28 + 0.72 * light;
    const span = 0.24 + 0.76 * Math.sqrt(amount);
    const rx = w * 0.54 * span, ry = h * 0.49 * span;
    const unit = Math.max(0.85, h / 118);
    glow(cx, cy, rx, ry, color, 0.32 * energy * shine);

    function crest(px, py, radius, alpha, angle) {
      const a = rx * radius, b = ry * radius;
      ctx.beginPath();
      ctx.ellipse(px, py, a, b, 0, 0, tau);
      ctx.strokeStyle = color;
      ctx.lineWidth = 4 * unit;
      ctx.globalAlpha = alpha * 0.11;
      ctx.stroke();
      ctx.lineWidth = 1.15 * unit;
      ctx.globalAlpha = alpha * 0.74;
      ctx.stroke();
      // Narrow moving catches of light along opposite rims.
      ctx.strokeStyle = '#fff';
      ctx.globalAlpha = alpha * shine;
      ctx.lineWidth = 1.4 * unit;
      for (let i = 0; i < 2; i++) {
        ctx.beginPath();
        ctx.ellipse(px, py, a, b, 0, angle, angle + 0.72);
        ctx.stroke();
        angle += Math.PI;
      }
    }
    ctx.lineCap = 'round';
    // Let the pool contract to a single pulse instead of packing the full
    // decay pattern into a few pixels when the mix approaches zero.
    const spread = Math.min(1, Math.sqrt(amount / 0.35));
    const count = 1.35 + (1.85 + 5.5 * decay) * spread;
    for (let i = 0; i + phase < count; i++) {
      const t = (i + phase) / count;
      const fade = Math.min(1, t * 10) * (1 - t) ** 1.3;
      crest(cx, cy, t, fade * energy * (0.52 + shine * 0.48), clock * 0.48 - t * 6);
    }
    if (still) drops.length = 0;
    for (const drop of drops) {
      drop.age = Math.min(1, drop.age + dt / (0.82 + 1.28 * decay));
      crest(drop.x * w, drop.y * h, Math.sqrt(drop.age), (1 - drop.age) ** 2, 0.8 - drop.age * 4);
    }
    while (drops[0]?.age === 1) drops.shift();

    // Glints travel with the ripples instead of flickering at random.
    ctx.fillStyle = color;
    for (let i = 0; i < 54; i++) {
      const t = (i * 0.618 + clock * (0.085 + 0.012 * (i % 5))) % 1;
      const angle = i * 2.4 + clock * 0.12;
      ctx.globalAlpha = energy * shine * spread * Math.sin(Math.PI * t);
      ctx.beginPath();
      ctx.arc(cx + rx * t * Math.cos(angle), cy + ry * t * Math.sin(angle), (0.55 + (i % 4) * 0.23) * unit, 0, tau);
      ctx.fill();
    }
    const pulse = unit * (1 + level * 0.6 + 0.09 * Math.cos(phase * tau));
    glow(cx, cy, 60 * pulse, 7 * pulse, color, energy * shine);
    glow(cx, cy, 17 * pulse, 17 * pulse, color, energy);
    ctx.globalAlpha = 0.65 + 0.35 * shine;
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(cx, cy, 3.2 * pulse, 0, tau);
    ctx.fill();
    return !still;
  }

  return {
    paint,
    meter(value) { peak = Math.min(1, Math.sqrt((value ?? 0) * 3)); },
  };
}
