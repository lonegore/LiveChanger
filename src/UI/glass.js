function connectGlass(app) {
  const style = $('#interface-style'), settings = $('#glass-settings');
  const switches = $$('#glass-settings [role=switch]');
  const lyricSettings = $('#lyric-glass-settings');
  const returnDelay = $('[name=lyricReturnDelay]');
  const returnSpeed = $('[name=lyricReturnSpeed]');
  const material = $('#glass-material');
  const scope = $('#glass-scope');
  const nav = $('nav.tab-strip'), reset = $('#glass-reset');
  const config = $('#config'), effects = $('#effects');
  const choices = $$('#glass-material input');
  const saved = appearance.glass;
  const options = { enabled: !!saved?.enabled };
  const panes = [], lenses = [];
  let library, loading, frame, preview, adjusting, sampleFrame, nextPreview = 0, stopLyrics;

  function tuneVisible() {
    if (effects.classList.contains('active')) {
      for (const lens of lenses) {
        if (!lens.pending || !lens.viewPanel.classList.contains('active')) continue;
        lens.set({ drop: lens.pending });
        lens.pending = null;
      }
    }
    for (const pane of panes) {
      if (!pane.pending || !pane.viewPanel.classList.contains('active')) continue;
      pane.tune(pane.pending);
      pane.pending = null;
    }
  }
  nav.addEventListener('click', tuneVisible);
  $('#effects .effect-island').addEventListener('click', tuneVisible);

  function read(input) {
    const value = input.valueAsNumber;
    options[input.name] = value;
    const label = input === returnDelay ? bilingual(`${value.toFixed(1).replace('.', ',')} с`, `${value.toFixed(1)} s`)
      : input.name === 'blur' ? `${value} px` : `${value}%`;
    input.parentElement.nextElementSibling.textContent = label;
    input.setAttribute('aria-valuetext', label);
  }

  function setSwitch(button, enabled) {
    options[button.name] = enabled;
    button.setAttribute('aria-checked', enabled);
  }

  function updateLyrics() {
    lyricSettings.hidden = !options.liquidLyrics;
    returnDelay.disabled = returnSpeed.disabled = !options.lyricDrops;
    if (library && options.enabled && options.liquidLyrics) {
      stopLyrics ??= liquidLyrics(app, library, options);
    } else {
      stopLyrics?.();
      stopLyrics = null;
    }
  }

  function setScope(lensesOnly) {
    options.lensesOnly = lensesOnly;
    scope.value = lensesOnly ? 'lenses' : 'all';
  }

  function setMaterial(ior) {
    const choice = choices.find(input => Number(input.value) === ior) ?? choices.find(input => input.defaultChecked);
    choice.checked = true;
    options.ior = Number(choice.value);
    material.style.setProperty('--selected', choices.indexOf(choice));
  }

  function optics(drop) {
    const { refraction, shine, aberration, blur } = options;
    return {
      refract: drop || !options.lensesOnly,
      profile: drop ? 'drop' : 'soft', bezel: drop ? 9 : 13,
      ior: options.ior, depth: refraction * .27, gap: refraction * .11,
      shine: shine / 100, glow: shine / 300, light: -32, side: .12,
      rainbow: aberration * .045, blur: drop ? blur * .35 : blur,
      saturate: 1.25, tint: 'transparent', canvas: false,
    };
  }

  function render() {
    frame = 0;
    if (!options.enabled || !library) return;
    // Keep the lens on the scrolling track. The frame and scroll arrows stay outside it.
    const drop = {
      ior: options.ior, depth: options.refraction * .225, gap: options.refraction * .55,
      shine: options.shine / 100, rainbow: options.aberration * .055, blur: options.blur,
    };
    if (!panes.length) {
      for (const host of $$('nav .nav-track, #glass-material, #effects .nav-track, .effect-mode, #scene-tabs')) {
        const lens = library.glass(host, { type: 'tabs', bar: false, drop });
        if (host === material) preview = lens;
        lens.viewPanel = host.closest('.effect-panel, #effects');
        lenses.push(lens);
      }
      for (const host of $$('nav.tab-strip, #glass-material, .effect-island, .music-tools .tab-strip, .audio, .nav-track:not(.lg-tabs)')) {
        const drop = host.matches('.nav-track:not(.lg-tabs)');
        const layer = document.createElement('span');
        layer.className = drop ? 'liquid-drop' : 'liquid-pane';
        layer.setAttribute('aria-hidden', 'true');
        host.append(layer);
        const pane = library.glass(layer, optics(drop));
        pane.viewPanel = host === material ? null : host.closest('.view, .speed-panel');
        panes.push(pane);
      }
    } else {
      for (const lens of lenses) {
        if (lens.viewPanel) lens.pending = drop;
        else lens.set({ drop });
      }
      for (const pane of panes) {
        const next = optics(pane.el.classList.contains('liquid-drop'));
        if (pane.viewPanel) pane.pending = next;
        else pane.tune(next);
      }
      tuneVisible();
    }
  }

  // Only the two sample strips need live optics. The thumb has its own display-rate clock.
  function sample(time) {
    sampleFrame = 0;
    if (!adjusting || !options.enabled) return;
    if (time < nextPreview - 1) {
      sampleFrame = requestMotion(sample);
      return;
    }
    if (time - nextPreview >= interactivePeriod) nextPreview = time;
    nextPreview += interactivePeriod;
    if (adjusting === 'transparency' || adjusting === 'shine') {
      for (const host of [nav, material]) {
        if (adjusting === 'transparency') host.style.setProperty('--clarity', options.transparency / 100);
        else host.style.setProperty('--gleam', options.shine / 100);
      }
      if (adjusting === 'transparency') {
        config.style.backgroundColor = `color-mix(in srgb, var(--surface) ${100 - options.transparency * .55}%, transparent)`;
      }
    }
    if (adjusting === 'transparency') return;
    const next = optics(false);
    for (const pane of panes) if (!pane.viewPanel) pane.preview(adjusting, next);
  }

  function finish() {
    if (!adjusting) return;
    if (adjusting === 'lyrics') {
      adjusting = null;
      saveAppearance();
      return;
    }
    const opticsChanged = adjusting !== 'transparency';
    adjusting = null;
    cancelMotion(sampleFrame);
    sampleFrame = 0;
    for (const host of [nav, material]) {
      host.style.removeProperty('--clarity');
      host.style.removeProperty('--gleam');
    }
    config.style.backgroundColor = '';
    apply(opticsChanged);
    saveAppearance();
  }

  function apply(updateOptics = true) {
    const { enabled, transparency, blur, shine } = options;
    updateLyrics();
    marbleVisible = !enabled || options.marble;
    if (!marbleVisible) trimHiddenMarble();
    $('#marble-pattern').disabled = !marbleVisible;
    $('#bismuth-settings').hidden = !marbleVisible || !bismuth.active;
    app.toggleAttribute('data-liquid', enabled);
    app.toggleAttribute('data-clear', !marbleVisible);
    wakeFrame();
    if (!enabled) {
      for (const lens of lenses.splice(0)) lens.destroy();
      preview = null;
      for (const pane of panes.splice(0)) {
        pane.destroy();
        pane.el.remove();
      }
      return;
    }
    app.style.setProperty('--clarity', transparency / 100);
    app.style.setProperty('--frost', `${blur}px`);
    app.style.setProperty('--gleam', shine / 100);
    if (!updateOptics) return;
    if (library) {
      if (!frame) frame = requestAnimationFrame(render);
    } else if (!loading) {
      // Local ESM build: no document-wide auto-binding or audio.
      loading = import('./liquid-glass.js').then(module => {
        library = module;
        updateLyrics();
        render();
      }).catch(error => console.warn('LiveChanger glass:', error));
    }
  }

  settings.hidden = !options.enabled;
  style.value = options.enabled ? 'liquid' : 'marble';
  const entry = $('.config-nav [aria-controls="glass-settings"]');
  let reveal;
  function slideSettings() {
    cancelMotion(reveal);
    // Both columns use the same clock. A slow first paint must not skip half the slide.
    const slides = [settings, entry].flatMap(element => element.getAnimations())
      .filter(a => /^(height|margin-|padding-|opacity|display)/.test(a.transitionProperty));
    if (!slides.length) return apply();
    for (const a of slides) a.pause();
    let last = performance.now(), elapsed = 0;
    function advance(time) {
      elapsed += Math.max(0, Math.min(time - last, Math.max(34, motionPeriod + 4)));
      last = time;
      const finish = reduceMotion.matches || !config.classList.contains('active');
      let moving = false;
      for (const a of slides) {
        if (a.playState !== 'paused') continue;
        if (finish || elapsed >= a.effect.getComputedTiming().endTime) a.finish();
        else {
          a.currentTime = elapsed;
          moving = true;
        }
      }
      if (moving) reveal = requestMotion(advance);
      else apply();
    }
    reveal = requestMotion(advance);
  }
  style.onchange = () => {
    options.enabled = style.value === 'liquid';
    settings.hidden = !options.enabled;
    updateLyrics();
    saveAppearance();
    // Let both columns settle before building or removing the refraction maps.
    queueMicrotask(slideSettings);
  };
  setScope(saved?.lensesOnly === true);
  scope.onchange = () => {
    setScope(scope.value === 'lenses');
    apply();
    saveAppearance();
  };
  setMaterial(saved?.ior);
  material.onchange = event => {
    setMaterial(Number(event.target.value));
    apply();
    saveAppearance();
  };
  const controls = $$('#glass-settings input[type=range]').map(input => {
    const lyricsOnly = lyricSettings.contains(input);
    input.value = saved?.[input.name] ?? input.defaultValue;
    read(input);
    const slider = makeSlider(input, () => {
      if (options[input.name] === input.valueAsNumber) return;
      read(input);
      adjusting = lyricsOnly ? 'lyrics' : input.name;
      if (!lyricsOnly && !sampleFrame) sampleFrame = requestMotion(sample);
    }, finish);
    input.addEventListener('lostpointercapture', finish);
    fastSliders.push(slider);
    return { input, slider };
  });
  language.addEventListener('change', () => read(returnDelay));
  const defaults = switches.map(button => button.getAttribute('aria-checked') === 'true');
  switches.forEach((button, i) => {
    setSwitch(button, saved?.[button.name] ?? defaults[i]);
    button.onclick = () => {
      setSwitch(button, !options[button.name]);
      if (lyricSettings.contains(button)) {
        stopLyrics?.();
        stopLyrics = null;
      }
      apply(false);
      saveAppearance();
    };
  });
  reset.onclick = () => {
    for (const { input, slider } of controls) {
      slider.follow(Number(input.defaultValue));
      read(input);
    }
    switches.forEach((button, i) => setSwitch(button, defaults[i]));
    setScope(false);
    setMaterial();
    preview?.sync();
    apply();
    saveAppearance();
  };
  apply();
  return options;
}

function liquidLyrics(app, library, options) {
  const stack = $('.lyric-lines'), glow = $('.app-glow'), pane = $('#lyrics');
  const lines = new Map(), surface = {};
  const source = document.createElement('canvas');
  source.width = 168;
  source.height = 84;
  source.setAttribute('aria-hidden', 'true');
  stack.setAttribute('data-liquid', '');
  let artwork, current, timer, revealTimer;

  // Sample the same pre-blurred cover as the player without reading back the window.
  function background() {
    const cover = app.dataset.theme === 'cover' && app.hasAttribute('data-art') && glow.lastElementChild;
    if (artwork === cover) return;
    artwork = cover;
    const pen = source.getContext('2d');
    const light = pen.createLinearGradient(0, 0, 40, 84);
    light.addColorStop(0, '#181822');
    light.addColorStop(.52, app.style.getPropertyValue('--tone') || '#929298');
    light.addColorStop(1, '#262632');
    pen.fillStyle = light;
    pen.fillRect(0, 0, 168, 84);
    if (cover) {
      pen.globalAlpha = .68;
      pen.drawImage(cover, 28, 28, 112, 112, 0, 0, 168, 84);
      pen.globalAlpha = 1;
    }
    for (const word of lines.values()) {
      word.own.source.getContext('2d').drawImage(source, 0, 0);
      if (!word.lost) word.fresh?.();
    }
  }

  function mount(row) {
    if (lines.has(row) || !row.textContent.trim()) return;
    const host = document.createElement('span'), back = source.cloneNode();
    host.className = 'liquid-lyric';
    back.getContext('2d').drawImage(source, 0, 0);
    host.append(row.firstChild, back);
    row.append(host);
    lines.set(row, library.glass(host, {
      // Leave headroom for the glass highlights even against a white cover.
      type: 'text', source: back, surface, lyrics: options, tint: 'rgba(227,227,232,.74)', round: 1,
      ior: options.ior, rainbow: options.aberration * .05, shine: options.lyricHighlights / 50,
    }));
  }

  function prune(keep) {
    for (const [row, word] of lines) {
      if (keep?.has(row)) continue;
      word.destroy();
      word.el.replaceWith(word.el.firstChild);
      lines.delete(row);
    }
    if (!keep) {
      clearTimeout(revealTimer);
      surface.ready = null;
      stack.style.opacity = '';
    }
    if (!keep && surface.wet) {
      surface.wet.gl.getExtension('WEBGL_lose_context')?.loseContext();
      surface.wet = null;
    }
  }

  function reveal() {
    clearTimeout(revealTimer);
    surface.ready = null;
    stack.style.opacity = '';
    if (!reduceMotion.matches) uiAnimate(stack, [{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
  }

  function splitLines(browsing) {
    if (!options.lyricDrops) return;
    const reading = browsing || seekSlider.dragging;
    stack.toggleAttribute('data-drops', !reading);
    for (const [row, word] of lines) {
      const behind = current.dataset.row - row.dataset.row;
      word.depart(reading || behind <= 0 ? 0 : behind === 1 ? .31 : 1);
    }
    wakeFrame();
  }

  // Use the player's clock for slow drift and fades. Pointer physics has its own fast clock.
  if (options.lyricDrops) paintLyricDrops = () => {
    let drifting = false;
    for (const word of lines.values()) {
      if (!word.beads || word.lost || (!word.departure && word.split !== .31)) continue;
      if (!word.busy) word.draw();
      drifting = true;
    }
    return drifting;
  };

  function visible(settled = false) {
    const browsing = pane.hasAttribute('data-browsing');
    const middle = browsing ? -new DOMMatrixReadOnly(stack.style.transform).m42
      : current.offsetTop + current.offsetHeight / 2;
    const half = pane.clientHeight / 2, rows = stack.children;
    let center = Number(current.dataset.row);
    if (browsing) {
      let end = rows.length;
      center = 0;
      while (center < end) {
        const mid = (center + end) >> 1;
        if (rows[mid].offsetTop + rows[mid].offsetHeight < middle) center = mid + 1;
        else end = mid;
      }
    }
    // Prepare the next viewport before it scrolls in, so plain text never swaps to glass mid-slide.
    const next = !browsing && rows[center + 1];
    const bottom = half + (next ? next.offsetTop + next.offsetHeight / 2 : middle);
    const keep = new Set();
    for (let i = center - 1; i >= 0 && rows[i].offsetTop + rows[i].offsetHeight > middle - half; i--) keep.add(rows[i]);
    for (let i = center; i < rows.length && rows[i].offsetTop < bottom; i++) keep.add(rows[i]);
    // Keep outgoing droplets until the stack finishes sliding past the top mask.
    if (!settled && !browsing && options.lyricDrops) {
      const top = pane.getBoundingClientRect().top;
      for (const [row, word] of lines) {
        if (word.split && !keep.has(row) && row.parentNode === stack && row.dataset.row < center &&
            row.getBoundingClientRect().bottom > top) {
          keep.add(row);
          clearTimeout(timer);
          timer = setTimeout(visible, 500, true);
        }
      }
    }
    prune(keep);
    for (const row of keep) mount(row);
    splitLines(browsing);
  }

  function sync() {
    // The first row is already centred during the intro, before it has a timestamp.
    const next = !document.documentElement.hasAttribute('data-sleeping') &&
      !pane.hasAttribute('data-plain') && player.matches('.active[data-lyrics]') &&
      (stack.querySelector('p[aria-current]') || stack.firstElementChild);
    clearTimeout(timer);
    if (!next) {
      current = null;
      prune();
      return;
    }
    background();
    const browsing = pane.hasAttribute('data-browsing');
    if (!current?.isConnected && !browsing) {
      const replacing = !!current;
      current = next;
      mount(next);
      visible(true);
      if (replacing) return;
      // Reveal the first group together. Keep readable text if WebGL is slow or unavailable.
      clearTimeout(revealTimer);
      stack.style.opacity = '0';
      surface.ready = () => {
        for (const word of lines.values()) if (word.wet && !word.el.classList.contains('lg-letters')) return;
        reveal();
      };
      revealTimer = setTimeout(reveal, 320);
      surface.ready();
      return;
    }
    if (next !== current) {
      current = next;
      if (!browsing && !seekSlider.dragging) {
        if (lines.size >= 7 && !lines.has(next)) prune(new Set([...lines.keys()].filter(row =>
          row.isConnected && Math.abs(row.dataset.row - next.dataset.row) <= 3)));
        mount(next);
      }
    }
    splitLines(browsing);
    // Let the active line start first and skip intermediate rows during a fast seek.
    timer = setTimeout(visible, 85);
  }

  const observer = new MutationObserver(records => {
    if (records.some(r => r.target === stack || r.target === glow || r.type === 'attributes')) sync();
  });
  observer.observe(stack, { subtree: true, attributeFilter: ['aria-current'], childList: true });
  observer.observe(pane, { attributeFilter: ['data-browsing', 'data-plain'] });
  observer.observe(seek.parentElement, { attributeFilter: ['data-dragging'] });
  const scroll = new MutationObserver(() => {
    if (pane.hasAttribute('data-browsing')) sync();
  });
  scroll.observe(stack, { attributeFilter: ['style'] });
  const resize = new ResizeObserver(sync);
  resize.observe(pane);
  reduceMotion.addEventListener('change', sync);
  observer.observe(player, { attributeFilter: ['class', 'data-lyrics'] });
  observer.observe(document.documentElement, { attributeFilter: ['data-sleeping'] });
  observer.observe(app, { attributeFilter: ['data-art', 'data-theme'] });
  observer.observe(glow, { childList: true });
  sync();
  return () => {
    observer.disconnect();
    scroll.disconnect();
    resize.disconnect();
    reduceMotion.removeEventListener('change', sync);
    clearTimeout(timer);
    paintLyricDrops = null;
    prune();
    stack.removeAttribute('data-drops');
    stack.removeAttribute('data-liquid');
  };
}
