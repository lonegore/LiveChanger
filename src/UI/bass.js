// A ribbon of standing waves. Its envelope follows the measured bass band,
// while the tuning and bandwidth controls set the spacing and spread.
function createBassWave(canvas, controls) {
  const ctx = canvas.getContext('2d');
  const panel = canvas.closest('.effect-panel');
  const view = panel.closest('.view');
  let peak = 0, level = 0, phase = 0;
  let strength, cycles, spread;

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
    const follow = (a, b) => still || a == null ? b : b + (a - b) * Math.exp(-dt * 12);
    strength = follow(strength, controls.gainTenths.value / controls.gainTenths.max);
    cycles = follow(cycles, 0.65 + controls.frequency.value / 90);
    spread = follow(spread, controls.widthTenths.value / controls.widthTenths.max);
    level = follow(level, still ? 0 : peak);
    phase = (phase + dt * (1.3 + level * 3)) % (Math.PI * 2);
    const amplitude = h * (0.09 + 0.17 * strength + 0.2 * level);
    const unit = Math.max(0.9, h / 120);
    ctx.strokeStyle = getComputedStyle(canvas).color;
    // Draw the two halves of the ribbon around one bright center strand.
    for (let i = -8; i <= 8; i++) {
      const t = i / 8;
      ctx.beginPath();
      for (let x = 0; x <= w + 3; x += 3) {
        const u = 2 * x / w - 1;
        const envelope = Math.exp(-u * u * (4.8 - 3.3 * spread));
        const angle = u * Math.PI * cycles + phase;
        const wave = Math.sin(angle + t * (1.2 + spread)) * (1 - 0.35 * t * t);
        ctx.lineTo(x, h / 2 + amplitude * envelope * wave);
      }
      ctx.lineWidth = unit * (i === 0 ? 1.65 : 0.95);
      ctx.globalAlpha = i === 0 ? 0.95 : 0.13 + 0.33 * (1 - Math.abs(t));
      ctx.stroke();
    }
    return !still;
  }

  return {
    paint,
    meter(value) { peak = Math.min(1, Math.sqrt((value ?? 0) * 2)); },
  };
}
