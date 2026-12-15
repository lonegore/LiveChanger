function connectWave(send, choose) {
  const signal = $('.wave-signal'), lines = [...signal.children];
  const bands = [0, 0, 0];
  let levels, received = 0, nextSample = 0, phase = 0, last = 0;
  let x = 150, y = 0, targetX = x, targetY = y, aimX = x, aimY = y;
  let strength = 0, hover = false, ripple = 0, motion, activeUntil = 0;
  const tails = [];

  function draw(time) {
    const dt = Math.min(60, Math.max(0, time - last)) / 1000;
    last = time;
    // Smooth both the target and the bend, so a reversal doesn't flip
    // velocity in a single frame, even when pointer events arrive in bursts.
    const follow = 1 - Math.exp(-dt * 14);
    aimX += (targetX - aimX) * follow;
    aimY += (targetY - aimY) * follow;
    x += (aimX - x) * follow;
    y += (aimY - y) * follow;
    const fade = Math.exp(-dt * 8), decay = Math.exp(-dt * 2.5);
    strength = hover ? 1 - (1 - strength) * fade : 0;
    ripple *= decay;
    for (let i = tails.length - 1; i >= 0; i--) {
      const tail = tails[i];
      tail.strength *= fade;
      tail.ripple *= decay;
      if (tail.strength + tail.ripple < .002) tails.splice(i, 1);
    }
    for (let i = 0; i < bands.length; i++) {
      const target = time - received < 220 ? (levels?.[i] || 0) / 255 : 0;
      bands[i] += (target - bands[i]) * (1 - Math.exp(-dt * (target > bands[i] ? 22 : 6)));
    }
    const [bass, mid, treble] = bands;
    phase += dt * (.7 + bass * 1.65 + strength * .48);
    lines.forEach((line, index) => {
      const offset = (index - 2) * .63;
      let path = 'M0 0';
      for (let u = 4; u <= 300; u += 4) {
        const angle = u * .039 + offset - phase;
        let bend = hover ? pull(u, angle, x, y, strength, ripple) : 0;
        for (const tail of tails) bend += pull(u, angle, tail.x, tail.y, tail.strength, tail.ripple);
        const amplitude = (6 + bass * 11) * Math.sin(angle)
          + (2 + 6 * mid) * Math.sin(u * .067 + phase * .8 - offset)
          + 4 * treble * Math.sin(3 * angle + phase) + bend;
        path += `L${u} ${(30 * Math.tanh(amplitude / 30) * Math.sin(Math.PI * u / 300)).toFixed(2)}`;
      }
      line.setAttribute('d', path);
    });
  }
  function pull(u, angle, center, height, amount, pulse) {
    const d = (u - center) / 64;
    return Math.exp(-d * d) * (amount * (height + 6 * Math.sin(angle * 2)) +
      pulse * 22 * Math.cos(d * 5 - pulse * 8));
  }
  // Follow the pointer at the display refresh rate, independently of idle marble.
  function interact(time) {
    motion = null;
    if (reduceMotion.matches || minimized || document.hidden || !signal.closest('.view.active') ||
        signal.closest('[inert], [hidden], [data-detail]')) return;
    draw(time);
    if (time < activeUntil || ripple > .002 || tails.length) motion = requestAnimationFrame(interact);
  }
  function wakeSignal() {
    activeUntil = performance.now() + 850;
    motion ??= requestAnimationFrame(interact);
  }
  signal.onpointerenter = signal.onpointermove = event => {
    const rect = signal.getBoundingClientRect();
    targetX = 300 * (event.clientX - rect.left) / rect.width;
    targetY = 40 * ((event.clientY - rect.top) / rect.height - .5);
    if (!hover) {
      x = aimX = targetX;
      y = aimY = targetY;
    }
    hover = true;
    wakeSignal();
  };
  // Fade the last bend in place. A new entry starts its own motion, even
  // when the pointer comes back before the old bend has disappeared.
  signal.onpointercancel = signal.onpointerleave = () => {
    if (strength + ripple > .002 && !reduceMotion.matches) tails.push({ x, y, strength, ripple });
    strength = ripple = 0;
    hover = false;
    wakeSignal();
  };
  signal.onpointerdown = event => {
    if (event.button !== 0) return;
    signal.onpointermove(event);
    ripple = 1;
  };
  draw(0);

  const gear = $('#wave-gear'), wheel = $('#wave-wheel'), arc = $('.wheel-arc');
  const stone = $('.wheel-stone'), options = $('.wheel-options'), status = $('.wheel-status');
  let entries = [], serial = 0, position = 0, goal = 0, frame, previous, drag;
  let loading = false, reuseUntil = 0;
  const wrap = i => (i % entries.length + entries.length) % entries.length;
  function paint() {
    if (wheel.hidden || !entries.length) return;
    const width = arc.clientWidth, height = arc.clientHeight;
    const visible = height < 295 ? 3 : 5;
    const step = Math.min(86, height / (visible + .18));
    const h = Math.round(step * .85), w = Math.round(width * .76);
    const center = Math.round(position);
    let mask = '';
    // Each recommendation owns one decoded image across the entire rotation.
    // Only move the wrapping card when it is beyond the faded edge.
    for (const [index, item] of entries.entries()) {
      const button = item.button;
      const n = index + Math.round((position - index) / entries.length) * entries.length;
      const distance = n - position;
      button.toggleAttribute('data-center', n === center);
      button.toggleAttribute('hidden', Math.abs(distance) > visible / 2 + .55);
      if (button.hidden) continue;
      const left = width * (.185 - .145 * Math.min(1.25, (distance / (visible * .41)) ** 2));
      const top = (height - h) / 2 + distance * step;
      button.style.cssText = `width:${w}px;height:${h}px;transform:translate(${left}px,${top}px)`;
      button.tabIndex = n === center ? 0 : -1;
      const r = Math.min(14, h * .28);
      mask += `M${left+r},${top}h${w-2*r}q${r},0 ${r},${r}v${h-2*r}q0,${r} -${r},${r}h${2*r-w}q-${r},0 -${r},-${r}v${2*r-h}q0,-${r} ${r},-${r}Z`;
    }
    // Clip one synchronized stone sheet into cards, not seven WebGL contexts.
    stone.style.clipPath = `path('${mask}')`;
  }
  function animate(time) {
    frame = null;
    const dt = Math.min(50, time - previous || 16);
    previous = time;
    position += (goal - position) * (reduceMotion.matches ? 1 : 1 - Math.exp(-dt / 90));
    if (Math.abs(goal - position) < .001) position = goal;
    paint();
    if (goal !== position) frame = requestAnimationFrame(animate);
  }
  function move(value) {
    goal = value;
    if (!frame) {
      previous = performance.now();
      frame = requestAnimationFrame(animate);
    }
  }
  function close() {
    if (!loading && wheel.hidden) return;
    cancelAnimationFrame(frame);
    frame = drag = null;
    // Cancel a pending lookup, but let cached cards finish loading their artwork.
    if (loading || performance.now() >= reuseUntil) send('musicWheel', null);
    loading = false;
    gear.removeAttribute('aria-busy');
    wheel.hidden = true;
    gear.setAttribute('aria-expanded', false);
    hideHint();
  }
  function reveal() {
    loading = false;
    gear.removeAttribute('aria-busy');
    gear.setAttribute('aria-expanded', true);
    wheel.hidden = false;
    paint();
  }
  function open() {
    hideHint();
    // Keep the same host serial and decoded covers on a quick reopen.
    if (entries.length && performance.now() < reuseUntil) {
      reveal();
      return;
    }
    loading = true;
    gear.setAttribute('aria-busy', true);
    gear.setAttribute('aria-expanded', false);
    wheel.hidden = true;
    entries = [];
    position = goal = 0;
    options.replaceChildren();
    send('musicWheel', ++serial);
  }
  gear.onclick = () => loading || !wheel.hidden ? close() : open();
  status.onclick = open;
  document.addEventListener('pointerdown', event => {
    if ((loading || !wheel.hidden) && !event.target.closest('.wheel-arc, #wave-gear')) close();
  });
  wheel.onclick = event => { if (event.target === wheel) close(); };
  function pick(n) {
    const index = wrap(n);
    reuseUntil = 0;
    close();
    choose(entries[index], serial, index);
  }
  document.addEventListener('keydown', event => {
    if (!loading && wheel.hidden) return;
    if (event.key === 'Escape' || event.key === 'Tab') {
      close();
      gear.focus();
    } else if (entries.length && ['ArrowDown','ArrowUp','Enter'].includes(event.key)) {
      event.preventDefault();
      if (event.key === 'Enter') pick(Math.round(goal));
      else move(goal + (event.key === 'ArrowDown' ? 1 : -1));
    }
  });
  let scroll = 0, lastWheel = 0;
  wheel.addEventListener('wheel', event => {
    event.preventDefault();
    if (!entries.length || drag) return;
    const now = performance.now();
    if (now - lastWheel > 180 || scroll * event.deltaY < 0) scroll = 0;
    lastWheel = now;
    scroll += event.deltaY * (event.deltaMode ? 30 : 1);
    if (Math.abs(scroll) >= 36) {
      move(goal + Math.sign(scroll));
      scroll = 0;
    }
  }, {passive:false});
  options.onpointerdown = event => {
    if (event.button || !entries.length) return;
    const button = event.target.closest('button');
    if (!button) return;
    drag = {y:event.clientY, start:position, n:Number(button.dataset.slot), step:button.offsetHeight / .87};
    options.setPointerCapture(event.pointerId);
  };
  options.onpointermove = event => {
    if (!drag) return;
    const delta = drag.y - event.clientY;
    if (Math.abs(delta) > 5) drag.moved = true;
    if (drag.moved) move(drag.start + delta / drag.step);
  };
  options.onpointerup = () => {
    if (!drag) return;
    if (drag.moved) move(Math.round(goal));
    else pick(drag.n);
    drag = null;
  };
  options.onlostpointercapture = () => { if (drag) move(Math.round(goal)); drag = null; };
  new ResizeObserver(paint).observe(arc);
  return {
    close,
    invalidate() { reuseUntil = 0; },
    frame(time, playing) {
      if (reduceMotion.matches) return;
      if (playing && time >= nextSample) {
        send('musicBands');
        nextSample = time + 55;
      }
      if (!motion) draw(time);
    },
    receive(data) {
      if (data.type === 'musicBands') {
        levels = data.bands;
        received = performance.now();
      } else if (data.serial === serial) {
        if (data.type === 'musicWheel' && loading) {
          entries = data.items;
          reuseUntil = performance.now() + 45000;
          status.hidden = !!entries.length;
          status.disabled = false;
          status.textContent = bilingual('Нет рекомендаций · Повторить', 'No recommendations · Retry');
          stone.hidden = !entries.length;
          for (const [index, item] of entries.entries()) {
            const button = document.createElement('button');
            item.button = button;
            button.dataset.slot = index;
            const image = new Image();
            image.alt = '';
            image.draggable = false;
            image.src = 'cover-empty.svg';
            const label = document.createElement('span');
            label.textContent = item.title;
            button.append(image, label);
            button.onclick = event => { if (!event.detail) pick(index); };
            options.append(button);
          }
          reveal();
        } else if (data.type === 'musicWheelCover' && entries[data.index]) {
          entries[data.index].button.firstChild.src = data.image;
        }
      }
    },
  };
}
