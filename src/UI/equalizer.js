function createEqualizer(saved, apply) {
  const frequencies = [32, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const sound = { enabled: saved?.enabled ?? false, halfDb: saved?.halfDb ?? frequencies.map(() => 0),
    levelHalfDb: saved?.levelHalfDb ?? 0 };
  const curve = $('#eq-curve');
  const line = curve.querySelector('path');
  function makeFader(frequency, index) {
    const level = index === undefined;
    const read = () => level ? sound.levelHalfDb : sound.halfDb[index];
    function write(value) {
      if (level) sound.levelHalfDb = value;
      else sound.halfDb[index] = value;
    }
    const column = document.createElement('div');
    column.className = 'eq-band';
    const id = `eq-${frequency ?? 'level'}`;
    column.innerHTML = `
      <output for="${id}"></output>
      <div class="painted-slider">
        <input id="${id}" type="range" min="-24" max="24" value="0" aria-orientation="vertical" aria-describedby="eq-help" />
      </div>
      <label for="${id}">${level ? '' : frequency >= 1000 ? `${frequency / 1000}k` : frequency}</label>`;
    if (level) column.classList.add('eq-level');
    $('#eq-bands').append(column);
    const input = column.querySelector('input');
    input.value = read();
    const slider = makeSlider(input, () => {
      const value = Number(input.value);
      if (value === read()) return;
      write(value);
      apply();
    });
    slider.orient(true);
    slider.enableWheel(column);
    sliders.push(slider);
    function reset() {
      if (!read()) return;
      write(0);
      slider.follow(0, 280);
    }
    column.oncontextmenu = event => {
      event.preventDefault();
      reset();
      apply();
    };
    return { input, output: column.querySelector('output'), slider, column, reset };
  }
  const level = makeFader();
  let pointer = null;
  const bands = frequencies.map((frequency, index) => {
    const band = makeFader(frequency, index);
    const dot = document.createElementNS(curve.namespaceURI, 'circle');
    dot.setAttribute('r', 2.6);
    dot.setAttribute('cx', 15 + index * 30);
    // Capture a whole frequency lane so a sideways drift never moves a neighbour.
    const lane = document.createElementNS(curve.namespaceURI, 'rect');
    lane.setAttribute('x', index * 30);
    lane.setAttribute('width', 30);
    lane.setAttribute('height', 100);
    lane.setAttribute('fill', 'transparent');
    curve.append(dot, lane);
    function highlight(active) {
      dot.classList.toggle('highlight', active);
      band.column.classList.toggle('highlight', active);
    }
    function drag(event) {
      if (event.pointerId !== pointer) return;
      const bounds = curve.getBoundingClientRect();
      const value = Math.round((50 - (event.clientY - bounds.top) * 100 / bounds.height) / 1.5);
      band.input.value = value;
      if (Number(band.input.value) !== sound.halfDb[index]) band.input.dispatchEvent(new Event('input'));
    }
    lane.onpointerenter = () => highlight(true);
    lane.onpointerleave = () => { if (pointer === null) highlight(false); };
    lane.onpointerdown = event => {
      if (event.button !== 0 || pointer !== null) return;
      event.preventDefault();
      pointer = event.pointerId;
      lane.setPointerCapture(pointer);
      drag(event);
    };
    lane.onpointermove = lane.onpointerup = drag;
    lane.onlostpointercapture = () => {
      pointer = null;
      highlight(lane.matches(':hover'));
    };
    lane.oncontextmenu = band.column.oncontextmenu;
    band.slider.enableWheel(lane);
    return { ...band, dot };
  });
  const defaults = $('#equalizer-default');
  defaults.onclick = () => {
    pulse(defaults);
    level.reset();
    for (const band of bands) band.reset();
    apply();
  };

  function paint() {
    level.column.querySelector('label').textContent = bilingual('Уровень', 'Level');
    [...bands, level].forEach(({ input, output }, index) => {
      const value = Number(input.value) / 2;
      const decimal = String(Math.abs(value));
      output.value = (value > 0 ? '+' : value < 0 ? '−' : '') + bilingual(decimal.replace('.', ','), decimal);
      input.setAttribute('aria-valuetext', `${output.value} ${bilingual('дБ', 'dB')}`);
      input.setAttribute('aria-label', index === bands.length ? bilingual('Общий уровень', 'Overall level')
        : `${frequencies[index]} ${bilingual('Гц', 'Hz')}`);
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
    sound.levelHalfDb = values.levelHalfDb ?? 0;
    level.slider.follow(sound.levelHalfDb, 280);
    bands.forEach(({ slider }, index) => slider.follow(sound.halfDb[index], 280));
  }
  return { sound, toggle: $('#equalizer-toggle'), paint, drawCurve, load };
}
