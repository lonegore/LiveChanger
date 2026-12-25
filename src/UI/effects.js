{
  const island = $('#effects .effect-island');
  const surface = $('.effect-surface');
  const edge = $('.effect-window');
  const content = $('.effect-content');
  const timing = { duration: 440, easing: 'cubic-bezier(.36, .06, .24, 1)', fill: 'both' };
  let motion = [];
  function endResize() {
    for (const animation of motion) animation.cancel();
    motion = [];
    surface.style.height = '';
  }
  // Slide the rounded lower edge and counter-slide its contents. This keeps
  // controls at native scale and avoids reflow on every display refresh.
  function resizePanel(change) {
    const from = edge.getBoundingClientRect().bottom - surface.getBoundingClientRect().top;
    endResize();
    change();
    const to = surface.getBoundingClientRect().height;
    if (Math.abs(from - to) < 0.1 || reduceMotion.matches || !to) return;
    const height = Math.max(from, to);
    surface.style.height = `${height}px`;
    const slide = (element, direction = 1) => uiAnimate(element,
      [from, to].map(h => ({ transform: `translateY(${direction * (h - height)}px)` })), timing);
    const move = slide(edge);
    motion = [
      move, slide(content, -1), slide($('#effect-status')), slide($('#resume-effects')),
      uiAnimate(surface, [from, to].map(h => ({ transform: `scaleY(${h / height})` })),
        { ...timing, pseudoElement: '::before' }),
    ];
    move.onfinish = () => { if (motion[0] === move) endResize(); };
  }
  window.addEventListener('resize', endResize);
  reduceMotion.addEventListener('change', endResize);
  connectIsland(island, resizePanel);

  const master = $('#effects-master');
  const resume = $('#resume-effects');
  const saved = window.savedEffects;
  let bypassed = saved?.bypassed ?? false;
  const reverb = setup('reverb', appearance.detailedReverb, {
    amount: $('#reverb-amount'), decayTenths: $('#reverb-decay'), brightness: $('#reverb-brightness'),
  });
  const bass = setup('bass', appearance.detailedBass, {
    gainTenths: $('#bass-gain'), frequency: $('#bass-frequency'), widthTenths: $('#bass-width'),
    saturation: $('#bass-saturation'),
  });
  const equalizer = createEqualizer(saved?.equalizer, apply);
  paintEqualizer = equalizer.drawCurve;
  const atmosphere = createAtmospheres(saved?.atmosphere, apply, snapshot, loadPreset);
  const vst = createVst(saved?.vst, apply);
  const effects = [reverb, bass, equalizer, atmosphere, vst];
  for (const { toggle, sound } of effects) {
    toggle.onclick = () => {
      pulse(toggle);
      // The master remembers the old set for one-click resume. A manual
      // selection while bypassed starts a new set with only that effect.
      if (bypassed) beginSelection();
      sound.enabled = !sound.enabled;
      apply(false, sound === bass.sound);
    };
  }
  reflections = createReflections($('#reflections'), reverb.controls);
  bassWave = createBassWave($('#bass-wave'), bass.controls);

  function beginSelection() {
    for (const effect of effects) effect.sound.enabled = false;
    bypassed = false;
  }

  function format(key, value) {
    const decimal = (value / 10).toFixed(1);
    const local = bilingual(decimal.replace('.', ','), decimal);
    switch (key) {
      case 'decayTenths': return `${local} ${bilingual('с', 's')}`;
      case 'gainTenths': return `${value > 0 ? '+' : ''}${local} ${bilingual('дБ', 'dB')}`;
      case 'frequency': return `${value} ${bilingual('Гц', 'Hz')}`;
      case 'widthTenths': {
        const ratio = 2 ** (value / 20);
        const center = bass.sound.frequency;
        return `${Math.round(center / ratio)}–${Math.round(center * ratio)} ${bilingual('Гц', 'Hz')}`;
      }
      default: return `${value}%`;
    }
  }

  function setup(name, detailed, controls) {
    const toggle = $(`#${name}-toggle`);
    const modes = $$(`#${name}-panel .effect-mode button`);
    const details = $(`#${name}-panel .effect-details`);
    const sound = { enabled: saved?.[name]?.enabled ?? false };
    const knobs = [];
    let anchor;

    function readValues() {
      for (const { key, input } of knobs) sound[key] = Number(input.value);
    }

    function adjust(key) {
      if (details.inert && key === 'amount') {
        // Move from the last detailed reverb mix, not from a fixed preset.
        const amount = Number(controls.amount.value);
        const decay = (v) => Math.round(v <= 30 ? 4 + v * 0.6 : 22 + (v - 30) * 38 / 70);
        const brightness = (v) => Math.round(70 - v * 0.5);
        for (const knob of knobs) {
          if (knob.key === 'amount') continue;
          const curve = knob.key === 'decayTenths' ? decay : brightness;
          knob.slider.follow(anchor[knob.key] + curve(amount) - curve(anchor.amount));
        }
      }
      if (details.inert && key === 'gainTenths') {
        // Focus stronger boosts lower down to avoid spilling into the low mids.
        // Offset the last manual mix so returning to its gain restores it exactly.
        const gain = Number(controls.gainTenths.value);
        const center = v => Math.round(v < 60 ? 72 - v / 5 : 60 - (v - 60) / 10);
        const width = v => Math.round(28 - v / 15);
        const saturation = v => Math.round(Math.max(0, v - 60) / 4);
        const curves = { frequency: center, widthTenths: width, saturation };
        for (const knob of knobs) {
          const curve = curves[knob.key];
          if (curve) knob.slider.follow(anchor[knob.key] + curve(gain) - curve(anchor.gainTenths));
        }
      }
      readValues();
      if (name === 'bass' && key === 'gainTenths' && !bypassed && sound.gainTenths > 0) sound.enabled = true;
      apply(false, name === 'bass');
    }

    function setMode(advanced) {
      modes[0].setAttribute('aria-pressed', !advanced);
      modes[1].setAttribute('aria-pressed', advanced);
      details.inert = !advanced;
      controls.amount?.setAttribute('aria-describedby', advanced ? 'amount-help' : 'strength-help');
      controls.gainTenths?.setAttribute('aria-describedby', advanced ? 'gain-help' : 'bass-strength-help');
      if (!advanced) anchor = { ...sound };
    }

    modes.forEach((button, i) => {
      button.onclick = () => {
        if (button.getAttribute('aria-pressed') === 'true') return;
        interactiveFrames(580);
        resizePanel(() => setMode(i === 1));
        saveAppearance?.();
      };
    });
    for (const [key, input] of Object.entries(controls)) {
      if (saved?.[name]?.[key] != null) input.value = saved[name][key];
      const slider = makeSlider(input, () => adjust(key));
      slider.enableWheel(input, key === 'gainTenths');
      sliders.push(slider);
      knobs.push({ key, input, slider, output: $(`output[for="${input.id}"]`) });
    }
    $(`#${name}-default`).onclick = (event) => {
      pulse(event.currentTarget);
      for (const { input, slider } of knobs) slider.follow(Number(input.defaultValue));
      readValues();
      anchor = { ...sound };
      interactiveFrames(250);
      apply();
    };
    readValues();
    setMode(detailed ?? false);
    function load(values) {
      sound.enabled = values.enabled;
      for (const { key, input, slider } of knobs) slider.follow(values[key] ?? Number(input.defaultValue), 280);
      readValues();
      anchor = { ...sound };
    }
    return { controls, sound, toggle, knobs, load };
  }

  function selected() {
    return effects.some(effect => effect.sound.enabled);
  }

  function paint() {
    for (const { sound, toggle } of effects) toggle.setAttribute('aria-checked', sound.enabled && !bypassed);
    equalizer.paint();
    atmosphere.paint();
    for (const { sound, knobs } of [reverb, bass]) {
      for (const { key, input, output } of knobs) {
        output.value = format(key, sound[key]);
        input.setAttribute('aria-valuetext', output.value);
      }
    }
    if (!selected()) bypassed = false;
    master.setAttribute('aria-pressed', selected() && !bypassed);
    $('#effects-help').textContent = !selected()
      ? bilingual('Выбрать эффекты для воспроизведения.', 'Choose effects for playback.')
      : bypassed ? bilingual('Включить выбранные эффекты.', 'Enable the selected effects.')
        : bilingual('Отключить все эффекты.\nНастройки сохранятся.', 'Turn off all effects.\nYour settings will be kept.');
    $('#effect-status').hidden = bypassed;
    resume.hidden = !bypassed;
    wakeFrame();
  }

  function snapshot() {
    return { reverb: reverb.sound, bass: bass.sound, equalizer: equalizer.sound, atmosphere: atmosphere.sound, vst: vst.sound, bypassed };
  }

  function loadPreset({ effects: values }) {
    reverb.load(values.reverb);
    bass.load(values.bass);
    equalizer.load(values.equalizer);
    atmosphere.load(values.atmosphere);
    vst.load(values.vst);
    bypassed = false;
    apply();
  }

  function apply(activateScene = false, previewBass = false) {
    if (activateScene) {
      if (bypassed) beginSelection();
      atmosphere.sound.enabled = true;
    }
    paint();
    desktopCommand?.(previewBass ? 'adjustBass' : 'effects', snapshot());
  }

  master.onclick = resume.onclick = () => {
    hideHint();
    if (!selected()) {
      $('[data-view=effects]').click();
      return;
    }
    bypassed = !bypassed;
    apply();
  };
  language.addEventListener('change', paint);
  paint();
}
