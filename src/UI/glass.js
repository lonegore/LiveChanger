function connectGlass(app) {
  const style = $('#interface-style'), settings = $('#glass-settings');
  const marble = $('#glass-settings [name=marble]');
  const material = $('#glass-material');
  const scope = $('#glass-scope');
  const nav = $('nav.tab-strip'), reset = $('#glass-reset');
  const config = $('#config'), effects = $('#effects');
  const choices = $$('#glass-material input');
  const saved = appearance.glass;
  const options = { enabled: !!saved?.enabled };
  const panes = [], lenses = [];
  let library, loading, frame, preview, adjusting, sampleFrame, nextPreview = 0;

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
    const label = input.name === 'blur' ? `${value} px` : `${value}%`;
    input.parentElement.nextElementSibling.textContent = label;
    input.setAttribute('aria-valuetext', label);
  }

  function setMarble(enabled) {
    options.marble = enabled;
    marble.setAttribute('aria-checked', enabled);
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
    settings.hidden = !enabled;
    marbleVisible = !enabled || options.marble;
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
        render();
      }).catch(error => console.warn('LiveChanger glass:', error));
    }
  }

  style.value = options.enabled ? 'liquid' : 'marble';
  style.onchange = () => {
    options.enabled = style.value === 'liquid';
    apply();
    saveAppearance();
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
    input.value = saved?.[input.name] ?? input.defaultValue;
    read(input);
    const slider = makeSlider(input, () => {
      if (options[input.name] === input.valueAsNumber) return;
      read(input);
      adjusting = input.name;
      if (!sampleFrame) sampleFrame = requestMotion(sample);
    }, finish);
    input.addEventListener('lostpointercapture', finish);
    fastSliders.push(slider);
    return { input, slider };
  });
  setMarble(saved?.marble !== false);
  marble.onclick = () => {
    setMarble(!options.marble);
    apply(false);
    saveAppearance();
  };
  reset.onclick = () => {
    for (const { input, slider } of controls) {
      slider.follow(Number(input.defaultValue));
      read(input);
    }
    setMarble(true);
    setScope(false);
    setMaterial();
    preview?.sync();
    apply();
    saveAppearance();
  };
  apply();
  return options;
}
