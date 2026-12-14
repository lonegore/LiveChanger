{
  const island = $('.effect-island');
  const choices = $$('.effect-island button');
  choices.forEach((button, index) => {
    button.onclick = () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      interactiveFrames(580);
      island.style.setProperty('--selected', index);
      for (const choice of choices) {
        const selected = choice === button;
        const panel = document.getElementById(choice.getAttribute('aria-controls'));
        choice.setAttribute('aria-pressed', selected);
        panel.classList.toggle('active', selected);
        panel.inert = !selected;
      }
    };
  });

  const toggle = $('#reverb-toggle');
  const modes = $$('.reverb-mode button');
  const details = $('.reverb-details');
  const controls = {
    amount: $('#reverb-amount'),
    decayTenths: $('#reverb-decay'),
    brightness: $('#reverb-brightness'),
  };
  const saved = window.savedReverb;
  const knobs = [];
  let enabled = saved?.enabled ?? false;
  let anchor;

  reflections = createReflections($('#reflections'), controls);

  function paint() {
    toggle.setAttribute('aria-checked', enabled);
    for (const { key, input, output } of knobs) {
      const seconds = (input.value / 10).toFixed(1);
      output.value = key === 'decayTenths'
        ? bilingual(`${seconds.replace('.', ',')} с`, `${seconds} s`)
        : `${input.value}%`;
      input.setAttribute('aria-valuetext', output.value);
    }
    wakeFrame();
  }

  function apply() {
    paint();
    desktopCommand?.('reverb', {
      enabled,
      amount: Number(controls.amount.value),
      decayTenths: Number(controls.decayTenths.value),
      brightness: Number(controls.brightness.value),
    });
  }

  function rememberSound() {
    anchor = Object.fromEntries(knobs.map(({ key, input }) => [key, Number(input.value)]));
  }

  function adjust(key) {
    if (details.inert && key === 'amount') {
      // Move from the last detailed mix, rather than snapping it to a preset.
      // From defaults: 0% = 0.4 s / 70%, 30% = 2.2 s / 55%, 100% = 6 s / 20%.
      const amount = Number(controls.amount.value);
      const decay = (v) => Math.round(v <= 30 ? 4 + v * 0.6 : 22 + (v - 30) * 38 / 70);
      const brightness = (v) => Math.round(70 - v * 0.5);
      for (const knob of knobs) {
        if (knob.key === 'amount') continue;
        const curve = knob.key === 'decayTenths' ? decay : brightness;
        knob.slider.follow(anchor[knob.key] + curve(amount) - curve(anchor.amount));
      }
    }
    apply();
  }

  function setMode(detailed) {
    modes[0].setAttribute('aria-pressed', !detailed);
    modes[1].setAttribute('aria-pressed', detailed);
    details.inert = !detailed;
    controls.amount.setAttribute('aria-describedby', detailed ? 'amount-help' : 'strength-help');
    if (!detailed) rememberSound();
  }

  modes.forEach((button, i) => {
    button.onclick = () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      interactiveFrames(580);
      setMode(i === 1);
      saveAppearance?.();
    };
  });
  for (const [key, input] of Object.entries(controls)) {
    if (saved) input.value = saved[key];
    const slider = makeSlider(input, () => adjust(key));
    slider.enableWheel(input);
    sliders.push(slider);
    knobs.push({ key, input, slider, output: $(`output[for="${input.id}"]`) });
  }
  toggle.onclick = () => {
    pulse(toggle);
    enabled = !enabled;
    apply();
  };
  $('#reverb-default').onclick = (event) => {
    pulse(event.currentTarget);
    for (const { input, slider } of knobs) slider.follow(Number(input.defaultValue));
    rememberSound();
    interactiveFrames(250);
    apply();
  };
  language.addEventListener('change', paint);
  setMode(appearance.detailedReverb ?? false);
  paint();
}
