const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const player = $('#player'),
  config = $('#config'),
  cover = $('.cover'),
  artwork = $('.art');
const volumeHover = $('.volume-hover'),
  volumeControl = $('#volume-control');
const volume = $('#volume'),
  volumePopup = $('#volume-popup'),
  volumeToggle = $('.volume-toggle');
const speed = $('#speed'),
  seek = $('#seek'),
  play = $('.play');
const elapsed = $('#elapsed');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const language = $('#language');
let playing = false,
  current = 0,
  lastFrame = 0;
const transitionItems = ['.art', '.track', '.transport', '.progress'].map($);
let coverAnimations = [];
let desktopLabels, desktopFrame, desktopCommand;
const marbles = [];

function makeSlider(input, onValue, onCommit) {
  const rail = $('#slider-art').content.firstElementChild.cloneNode(true);
  const [track, fill, thumb] = rail.children;
  input.before(rail);
  const min = Number(input.min),
    range = Number(input.max) - min;
  const fraction = () => (Number(input.value) - min) / range;
  let target = fraction(),
    painted = target,
    pointer = null,
    vertical = false;

  function draw() {
    const position = `${(vertical ? 1 - painted : painted) * 100}%`;
    const x = vertical ? '50%' : position,
      y = vertical ? position : '50%';
    fill.setAttribute('x2', x);
    fill.setAttribute('y2', y);
    fill.dataset.empty = painted === 0;
    thumb.setAttribute('cx', x);
    thumb.setAttribute('cy', y);
  }

  function orient(turnVertical) {
    vertical = turnVertical;
    for (const line of [track, fill]) {
      line.setAttribute('x1', vertical ? '50%' : '0%');
      line.setAttribute('y1', vertical ? '100%' : '50%');
    }
    track.setAttribute('x2', vertical ? '50%' : '100%');
    track.setAttribute('y2', vertical ? '0%' : '50%');
    draw();
  }

  function move(event) {
    const rect = rail.getBoundingClientRect();
    const position = vertical
      ? (rect.bottom - event.clientY) / rect.height
      : (event.clientX - rect.left) / rect.width;
    target = Math.max(0, Math.min(1, position));
    input.value = min + range * target;
    interactiveFrames(180);
    onValue(min + range * target);
  }

  input.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || pointer !== null || input.disabled) return;
    event.preventDefault();
    input.focus({ preventScroll: true });
    input.setPointerCapture(event.pointerId);
    pointer = event.pointerId;
    move(event);
  });
  input.addEventListener('pointermove', (event) => {
    if (event.pointerId === pointer) move(event);
  });
  input.addEventListener('pointerup', (event) => {
    if (event.pointerId === pointer && !input.disabled) {
      move(event);
      onCommit?.(Number(input.value));
    }
  });
  input.addEventListener('lostpointercapture', (event) => {
    if (event.pointerId !== pointer) return;
    pointer = null;
    if (input !== seek) target = fraction();
    interactiveFrames(180);
  });
  function updateValue() {
    target = fraction();
    interactiveFrames(180);
    onValue(Number(input.value));
    onCommit?.(Number(input.value));
  }
  input.addEventListener('input', updateValue);
  orient(false);

  return {
    orient,
    enableWheel(...areas) {
      let remainder = 0,
        lastWheel = 0;
      const step = Number(input.step) || 1;
      for (const area of areas)
        area.addEventListener(
          'wheel',
          (event) => {
            const mode = event.deltaMode;
            const delta = event.deltaY;
            if (event.ctrlKey || !delta || input.disabled) return;
            event.preventDefault();
            if (event.timeStamp - lastWheel > 180) remainder = 0;
            lastWheel = event.timeStamp;
            if (Math.sign(delta) !== Math.sign(remainder)) remainder = 0;
            remainder += delta;
            if (mode === WheelEvent.DOM_DELTA_PIXEL && Math.abs(remainder) < 40) return;
            input.value = Number(input.value) - Math.sign(remainder) * step;
            remainder = 0;
            updateValue();
          },
          { passive: false },
        );
    },
    get dragging() {
      return pointer !== null;
    },
    get moving() {
      return painted !== target;
    },
    follow(value) {
      target = Math.max(0, Math.min(1, (value - min) / range));
      const wholeValue = Math.floor(value);
      if (Number(input.value) !== wholeValue) input.value = wholeValue;
    },
    animate(delta) {
      if (painted === target) return;
      const gap = target - painted;
      painted =
        reduceMotion.matches || Math.abs(gap) < 0.00015
          ? target
          : painted + gap * (1 - Math.exp(-delta / 26));
      draw();
    },
  };
}

const volumeSlider = makeSlider(
  volume,
  () => {
    $('#volume-value').textContent = `${volume.value}%`;
  },
  (value) => desktopCommand?.('volume', value),
);
function showRate() {
  const rate = `x${(speed.value / 100).toFixed(2)}`;
  $('#rate').textContent = rate;
  speed.setAttribute('aria-valuetext', rate);
}
const speedSlider = makeSlider(speed, () => {
  showRate();
  desktopCommand?.('speed', Number(speed.value));
});
$('#normal-speed').onclick = () => {
  speed.value = 100;
  speed.dispatchEvent(new Event('input'));
};
for (const panel of $$('nav, .audio')) {
  panel.addEventListener('pointermove', (event) => {
    if (reduceMotion.matches || event.pointerType === 'touch') return;
    const rect = panel.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
    panel.style.setProperty('--glint-x', `${x}px`);
    panel.style.setProperty('--glint-y', `${y}px`);
    panel.style.setProperty('--vein-x', `${(x / rect.width - 0.5) * 16}px`);
    panel.style.setProperty('--vein-y', `${(y / rect.height - 0.5) * 8}px`);
    panel.toggleAttribute('data-glint', true);
  });
  panel.addEventListener('pointerleave', () => panel.removeAttribute('data-glint'));
}
const seekSlider = makeSlider(
  seek,
  (value) => {
    current = value;
  },
  (value) => desktopCommand?.('seek', value),
);
volumeSlider.orient(true);
volumeSlider.enableWheel(volumeControl);
speedSlider.enableWheel(speed.parentElement, $('.speed-long'), $('.speed-short'), $('#rate'));

// Measure untransformed text, including language and font changes. The value
// and the buttons retain their positions throughout the caption transition.
const caption = $('.speed-meter label'),
  fullCaption = $('.speed-long');
const captionFit = new ResizeObserver(() => {
  const width = caption.clientWidth,
    full = fullCaption.offsetWidth;
  const short = width - full < (caption.hasAttribute('data-short') ? 4 : 1);
  // Keep the outgoing text clear of Reset even when dragged several sizes in one frame.
  if (short && full) caption.style.setProperty('--fit', Math.min(1, width / full));
  caption.toggleAttribute('data-short', short);
});
captionFit.observe(caption);
captionFit.observe(fullCaption);

function setVolumePopup(open) {
  volumeToggle.setAttribute('aria-expanded', open);
  volumePopup.inert = !open;
}
volumeToggle.onclick = () => setVolumePopup(volumePopup.inert);
document.addEventListener('pointerdown', (event) => {
  if (!event.target.closest('.volume-dock')) setVolumePopup(false);
});
document.addEventListener('focusin', (event) => {
  if (!event.target.closest('.volume-dock') && event.target.matches(':focus-visible')) setVolumePopup(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || volumePopup.inert) return;
  volumeToggle.focus();
  setVolumePopup(false);
});

const translatedText = $$('[data-en]').map((node) => [node, node.textContent]);
const translatedLabels = $$('[data-en-label]').map((node) => [node, node.getAttribute('aria-label')]);
const bilingual = (ru, en) => (language.value === 'en' ? en : ru);
function updateLabels() {
  cover.setAttribute(
    'aria-label',
    player.classList.contains('compact')
      ? bilingual('Развернуть обложку', 'Expand cover')
      : bilingual('Свернуть обложку', 'Collapse cover'),
  );
  play.setAttribute('aria-label', playing ? bilingual('Пауза', 'Pause') : bilingual('Воспроизвести', 'Play'));
  desktopLabels?.();
}
function setLanguage() {
  document.documentElement.lang = language.value;
  for (const [node, ru] of translatedText) node.textContent = bilingual(ru, node.dataset.en);
  for (const [node, ru] of translatedLabels)
    node.setAttribute('aria-label', bilingual(ru, node.dataset.enLabel));
  updateLabels();
}
const appearance = window.savedAppearance ?? {};
if (appearance.language === 'en') language.value = 'en';
language.onchange = setLanguage;
setLanguage();

$$('[role=tab]').forEach(
  (tab) =>
    (tab.onclick = () => {
      interactiveFrames(580);
      $$('[role=tab]').forEach((item) => item.setAttribute('aria-selected', item === tab));
      const isConfig = tab.dataset.view === 'config';
      setVolumePopup(false);
      config.classList.toggle('active', isConfig);
      config.setAttribute('aria-hidden', !isConfig);
      player.classList.toggle('active', !isConfig);
      player.setAttribute('aria-hidden', isConfig);
    }),
);
function setCompact(compact) {
  player.classList.toggle('compact', compact);
  setVolumePopup(false);
  if (compact) volumePopup.append(volumeControl);
  else volumeHover.append(volumeControl);
  volumeSlider.orient(!compact);
  cover.setAttribute('aria-expanded', !compact);
  updateLabels();
}
volume.addEventListener('gotpointercapture', () => (artwork.dataset.volumeDrag = ''));
volume.addEventListener('lostpointercapture', () => delete artwork.dataset.volumeDrag);
cover.onclick = () => {
  if (artwork.hasAttribute('data-choose')) return;
  const firstBounds = transitionItems.map((item) => item.getBoundingClientRect());
  const firstRadius =
    (parseFloat(getComputedStyle(artwork).borderTopLeftRadius) * firstBounds[0].width) / artwork.offsetWidth;
  coverAnimations.forEach((animation) => animation.cancel());
  setCompact(!player.classList.contains('compact'));
  if (reduceMotion.matches) {
    artwork.removeAttribute('data-moving');
    return;
  }
  artwork.setAttribute('data-moving', '');
  interactiveFrames(450);
  coverAnimations = transitionItems.map((item, index) => {
    const first = firstBounds[index],
      last = item.getBoundingClientRect();
    const translation = `translate(${first.left - last.left}px, ${first.top - last.top}px)`;
    const from = { transform: translation, transformOrigin: 'top left' };
    const to = { transform: 'none', transformOrigin: 'top left' };
    if (item === artwork) {
      const scaleX = first.width / last.width;
      from.transform += ` scale(${scaleX}, ${first.height / last.height})`;
      from.borderRadius = `${firstRadius / scaleX}px`;
      to.borderRadius = getComputedStyle(artwork).borderTopLeftRadius;
    }
    return item.animate([from, to], { duration: 440, easing: 'cubic-bezier(.22,.74,.24,1)' });
  });
  coverAnimations[0].onfinish = () => artwork.removeAttribute('data-moving');
};
const sliders = [speedSlider, volumeSlider, seekSlider];
// One display clock for progress, sliders and marble. Sleep between deadlines
// instead of dispatching two callbacks per monitor refresh on high-Hz screens.
const framePeriod = 1000 / 30;
let frameId = 0,
  wakeTimer = 0,
  due = 0,
  interactiveUntil = 0,
  minimized = false;
function wakeFrame() {
  if (!frameId && !wakeTimer && !minimized && !document.hidden) frameId = requestAnimationFrame(frame);
}
function interactiveFrames(ms) {
  interactiveUntil = performance.now() + ms;
  clearTimeout(wakeTimer);
  wakeTimer = 0;
  due = 0;
  wakeFrame();
}
function visibilityChanged() {
  cancelAnimationFrame(frameId);
  clearTimeout(wakeTimer);
  frameId = wakeTimer = due = lastFrame = 0;
  document.documentElement.toggleAttribute('data-sleeping', minimized || document.hidden);
  wakeFrame();
}
document.addEventListener('visibilitychange', visibilityChanged);
reduceMotion.addEventListener('change', visibilityChanged);
function frame(time) {
  frameId = 0;
  if (minimized || document.hidden) return;
  if (time < due - 1) {
    wakeFrame();
    return;
  }
  const delta = lastFrame ? time - lastFrame : framePeriod;
  marbles.forEach((surface) => surface.paint(time));
  const advancing = player.classList.contains('active') && desktopFrame?.(time);
  sliders.forEach((slider) => slider.animate(delta));
  lastFrame = time;
  if (time < interactiveUntil || sliders.some((s) => s.dragging)) {
    due = 0;
    wakeFrame();
  } else if (advancing || (!reduceMotion.matches && marbles.some((s) => s.ready)) || sliders.some((s) => s.moving)) {
    due = (due && time - due < framePeriod ? due : time) + framePeriod;
    wakeTimer = setTimeout(
      () => {
        wakeTimer = 0;
        wakeFrame();
      },
      Math.max(0, due - performance.now() - 9),
    );
  } else due = 0;
}
wakeFrame();
