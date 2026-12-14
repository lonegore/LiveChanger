function createEqualizer(saved, apply) {
  const frequencies = [32, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const sound = { enabled: saved?.enabled ?? false, halfDb: saved?.halfDb ?? frequencies.map(() => 0) };
  const curve = $('#eq-curve');
  const line = curve.querySelector('path');
  const bands = frequencies.map((frequency, index) => {
    const column = document.createElement('div');
    column.className = 'eq-band';
    const id = `eq-${frequency}`;
    column.innerHTML = `
      <output for="${id}"></output>
      <div class="painted-slider">
        <input id="${id}" type="range" min="-24" max="24" value="0" aria-orientation="vertical" aria-describedby="eq-help" />
      </div>
      <label for="${id}">${frequency >= 1000 ? `${frequency / 1000}k` : frequency}</label>`;
    $('#eq-bands').append(column);
    const input = column.querySelector('input');
    input.value = sound.halfDb[index];
    const slider = makeSlider(input, () => {
      const value = Number(input.value);
      if (value === sound.halfDb[index]) return;
      sound.halfDb[index] = value;
      apply();
    });
    slider.orient(true);
    slider.enableWheel(column);
    sliders.push(slider);
    function reset() {
      if (!sound.halfDb[index]) return;
      sound.halfDb[index] = 0;
      slider.follow(0, 280);
    }
    column.oncontextmenu = event => {
      event.preventDefault();
      reset();
      apply();
    };
    const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    dot.setAttribute('r', 2.6);
    dot.setAttribute('cx', 15 + index * 30);
    curve.append(dot);
    return { input, output: column.querySelector('output'), slider, dot, reset };
  });
  const defaults = $('#equalizer-default');
  defaults.onclick = () => {
    pulse(defaults);
    for (const band of bands) band.reset();
    apply();
  };

  function paint() {
    bands.forEach(({ input, output }, index) => {
      const value = sound.halfDb[index] / 2;
      const decimal = String(Math.abs(value));
      output.value = (value > 0 ? '+' : value < 0 ? '−' : '') + bilingual(decimal.replace('.', ','), decimal);
      input.setAttribute('aria-valuetext', `${output.value} ${bilingual('дБ', 'dB')}`);
      input.setAttribute('aria-label', `${frequencies[index]} ${bilingual('Гц', 'Hz')}`);
    });
  }

  // Follow the visible thumbs, including while a reset is in progress.
  const y = [];
  function drawCurve() {
    let changed = false;
    for (let i = 0; i < bands.length; i++) {
      const height = 50 - (bands[i].slider.position - 0.5) * 72;
      if (y[i] === height) continue;
      y[i] = height;
      bands[i].dot.setAttribute('cy', height);
      changed = true;
    }
    if (!changed) return;

    // Monotone cubic interpolation: share a tangent across each point and
    // flatten only at real extrema so the line cannot overshoot the gains.
    let path = `M0,${y[0]} H15`;
    let slope = 0;
    for (let i = 1; i < y.length; i++) {
      const x = 15 + i * 30;
      const left = y[i] - y[i - 1], right = (y[i + 1] ?? y[i]) - y[i];
      const next = left * right > 0 ? 2 * left * right / (left + right) : 0;
      path += ` C${x - 20},${y[i - 1] + slope / 3} ${x - 10},${y[i] - next / 3} ${x},${y[i]}`;
      slope = next;
    }
    line.setAttribute('d', `${path} H300`);
  }
  function load(values) {
    sound.enabled = values.enabled;
    sound.halfDb = [...values.halfDb];
    bands.forEach(({ slider }, index) => slider.follow(sound.halfDb[index], 280));
  }
  return { sound, toggle: $('#equalizer-toggle'), paint, drawCurve, load };
}
