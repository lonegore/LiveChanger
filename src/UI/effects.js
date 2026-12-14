{
  const island = $('.effect-island');
  const surface = $('.effect-surface');
  let resize;
  // Measure the visible edge, including an interrupted transition. Once the
  // animation finishes, the active panel controls layout at every window size.
  function resizePanel(change) {
    const from = surface.getBoundingClientRect().height;
    resize?.cancel();
    resize = null;
    change();
    const to = surface.getBoundingClientRect().height;
    if (from !== to && !reduceMotion.matches) {
      resize = surface.animate([{ height: `${from}px` }, { height: `${to}px` }], {
        duration: 440, easing: 'cubic-bezier(.36, .06, .24, 1)',
      });
      syncTransition(resize);
    }
  }
  const choices = $$('.effect-island .nav-track button');
  choices.forEach((button, index) => {
    button.onclick = () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      interactiveFrames(580);
      island.style.setProperty('--selected', index);
      resizePanel(() => {
        for (const choice of choices) {
          const selected = choice === button;
          const panel = document.getElementById(choice.getAttribute('aria-controls'));
          choice.setAttribute('aria-pressed', selected);
          panel.classList.toggle('active', selected);
          panel.inert = !selected;
        }
      });
      for (const animation of $('#effects').getAnimations({ subtree: true })) {
        if (['color', 'transform', 'opacity', 'visibility'].includes(animation.transitionProperty))
          syncTransition(animation);
      }
    };
  });

  const master = $('#effects-master');
  const resume = $('#resume-effects');
  const saved = window.savedEffects;
  let bypassed = saved?.bypassed ?? false;
  const reverb = setup('reverb', appearance.detailedReverb, {
    amount: $('#reverb-amount'), decayTenths: $('#reverb-decay'), brightness: $('#reverb-brightness'),
  });
  const bass = setup('bass', appearance.detailedBass, {
    gainTenths: $('#bass-gain'), frequency: $('#bass-frequency'), widthTenths: $('#bass-width'),
  });
  const equalizer = createEqualizer(saved?.equalizer, apply);
  paintEqualizer = equalizer.drawCurve;
  const atmosphere = createAtmospheres(saved?.atmosphere, apply, snapshot, loadPreset);
  const effects = [reverb, bass, equalizer, atmosphere];
  for (const { toggle, sound } of effects) {
    toggle.onclick = () => {
      pulse(toggle);
      // The master remembers the old set for one-click resume. A manual
      // selection while bypassed starts a new set with only that effect.
      if (bypassed) beginSelection();
      sound.enabled = !sound.enabled;
      apply();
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
      readValues();
      apply();
    }

    function setMode(advanced) {
      modes[0].setAttribute('aria-pressed', !advanced);
      modes[1].setAttribute('aria-pressed', advanced);
      details.inert = !advanced;
      controls.amount?.setAttribute('aria-describedby', advanced ? 'amount-help' : 'strength-help');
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
      if (saved?.[name]) input.value = saved[name][key];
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
      for (const { key, slider } of knobs) slider.follow(values[key], 280);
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
    return { reverb: reverb.sound, bass: bass.sound, equalizer: equalizer.sound, atmosphere: atmosphere.sound, bypassed };
  }

  function loadPreset({ effects: values }) {
    reverb.load(values.reverb);
    bass.load(values.bass);
    equalizer.load(values.equalizer);
    atmosphere.load(values.atmosphere);
    bypassed = false;
    apply();
  }

  function apply(activateScene = false) {
    if (activateScene) {
      if (bypassed) beginSelection();
      atmosphere.sound.enabled = true;
    }
    paint();
    desktopCommand?.('effects', snapshot());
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
