const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const player = $('#player'),
  cover = $('.cover'),
  artwork = $('.art');
const volumeDock = $('.volume-dock'),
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
const transitionItems = [artwork, $('.track h1'), $('.track p'), ...$$('#player .transport > *'),
  elapsed, $('.progress .painted-slider'), $('#duration')];
let coverAnimations = [];
let desktopLabels, desktopFrame, desktopCommand, saveAppearance, backgroundFrame, musicFrame;
let reflections, bassWave, paintEqualizer, paintAtmospheres, paintLyricDrops;
const appearance = window.savedAppearance ?? {};
const marbles = [];
let marbleVisible = true;

function makeSlider(input, onValue, onCommit) {
  const rail = $('#slider-art').content.firstElementChild.cloneNode(true);
  const [track, fill, glow, thumb] = rail.children;
  input.before(rail);
  const min = Number(input.min);
  let range = Number(input.max) - min;
  const origin = min < 0 ? -min / range : 0;
  const fraction = () => (Number(input.value) - min) / range;
  const effectControl = !!input.closest('.effects');
  const glassControl = !!input.closest('#glass-settings, #bismuth-settings');
  const fullRate = input === speed || glassControl;
  let target = fraction(),
    painted = target,
    velocity = 0,
    tween = null,
    pointer = null,
    vertical = false;

  function draw() {
    const position = `${(vertical ? 1 - painted : painted) * 100}%`;
    fill.setAttribute(vertical ? 'y2' : 'x2', position);
    fill.toggleAttribute('data-empty', painted === origin);
    thumb.setAttribute(vertical ? 'cy' : 'cx', position);
    glow.setAttribute(vertical ? 'cy' : 'cx', position);
    if (input === speed) speedTip.style.setProperty('--position', position);
  }

  function orient(turnVertical) {
    vertical = turnVertical;
    for (const line of [track, fill]) {
      line.setAttribute('x1', vertical ? '50%' : '0%');
      line.setAttribute('y1', vertical ? '100%' : '50%');
    }
    if (origin) fill.setAttribute(vertical ? 'y1' : 'x1', `${(vertical ? 1 - origin : origin) * 100}%`);
    track.setAttribute('x2', vertical ? '50%' : '100%');
    track.setAttribute('y2', vertical ? '0%' : '50%');
    fill.setAttribute(vertical ? 'x2' : 'y2', '50%');
    thumb.setAttribute(vertical ? 'cx' : 'cy', '50%');
    glow.setAttribute(vertical ? 'cx' : 'cy', '50%');
    draw();
  }

  function move(event) {
    tween = null;
    velocity = 0;
    const rect = rail.getBoundingClientRect();
    const position = vertical
      ? (rect.bottom - event.clientY) / rect.height
      : (event.clientX - rect.left) / rect.width;
    target = Math.max(0, Math.min(1, position));
    input.value = min + range * target;
    if (fullRate) wakeRails();
    if (!glassControl) interactiveFrames(180);
    onValue(min + range * target);
  }

  input.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || pointer !== null || input.disabled) return;
    event.preventDefault();
    input.focus({ preventScroll: true });
    input.setPointerCapture(event.pointerId);
    pointer = event.pointerId;
    input.parentElement.setAttribute('data-dragging', '');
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
    input.parentElement.removeAttribute('data-dragging');
    if (input !== seek) target = fraction();
    if (fullRate) wakeRails();
    if (!glassControl) interactiveFrames(180);
  });
  function updateValue() {
    tween = null;
    target = fraction();
    if (fullRate) wakeRails();
    if (!glassControl) interactiveFrames(effectControl || fullRate ? 320 : 180);
    onValue(Number(input.value));
    onCommit?.(Number(input.value));
  }
  input.addEventListener('input', updateValue);
  if (fullRate) {
    const hover = over => {
      if (input === speed) hoverSpeedThumb(over);
      else input.parentElement.toggleAttribute('data-over-thumb', over);
    };
    input.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch' || pointer !== null) return;
      const rect = thumb.getBoundingClientRect();
      hover(Math.abs(event.clientX - (rect.left + rect.width / 2)) <= 12);
    });
    input.addEventListener('pointerleave', () => hover(false));
    input.addEventListener('lostpointercapture', () => hover(false));
  }
  orient(false);

  return {
    orient,
    setMaximum(max) {
      if (range === max - min) return;
      input.max = max;
      range = max - min;
      target = fraction();
    },
    enableWheel(area, accelerate = false) {
      let remainder = 0, lastWheel = 0, lastStep = 0, direction = 0, streak = 0;
      const step = Number(input.step) || 1;
      area.addEventListener('wheel', (event) => {
        const mode = event.deltaMode;
        const delta = event.deltaY;
        if (event.ctrlKey || !delta || input.disabled || pointer !== null) return;
        event.preventDefault();
        const now = event.timeStamp;
        if (now - lastWheel > 180 || Math.sign(delta) !== Math.sign(remainder)) remainder = 0;
        lastWheel = now;
        remainder += delta;
        if (mode === WheelEvent.DOM_DELTA_PIXEL && Math.abs(remainder) < 40) return;
        // Count complete steps, not individual high-resolution touchpad events.
        // Start gently and immediately return to fine control on reversal.
        let stride = 1;
        if (accelerate) {
          const interval = now - lastStep;
          streak = direction === Math.sign(delta) && interval < 125 ? streak + 1 : 1;
          const pace = Math.min(1, Math.max(0, (125 - interval) / 65));
          const ramp = Math.min(1, Math.max(0, (streak - 4) / 5));
          // Match the travel of the speed slider across ranges of different
          // lengths, with extra reach for sustained fast spins.
          stride += Math.round((range / step / 10 - 1) * pace * ramp);
          if (mode === WheelEvent.DOM_DELTA_PIXEL) stride *= Math.max(1, Math.round(Math.abs(remainder) / 120));
          direction = Math.sign(delta);
          lastStep = now;
        }
        input.value = Number(input.value) - Math.sign(remainder) * step * stride;
        remainder = 0;
        updateValue();
        if (input === speed) flashSpeedTip();
      }, { passive: false });
    },
    get dragging() {
      return pointer !== null;
    },
    get moving() {
      return painted !== target;
    },
    get position() {
      return painted;
    },
    follow(value, duration = 0) {
      velocity = 0;
      target = Math.max(0, Math.min(1, (value - min) / range));
      if (fullRate && painted !== target) wakeRails();
      const wholeValue = Math.floor(value);
      if (Number(input.value) !== wholeValue) input.value = wholeValue;
      tween = null;
      if (duration && painted !== target && !reduceMotion.matches) {
        tween = { from: painted, start: performance.now(), duration };
        interactiveFrames(duration);
      }
    },
    animate(delta, time) {
      if (painted === target) {
        velocity = 0;
        return;
      }
      const gap = target - painted;
      if (reduceMotion.matches || (fullRate && pointer !== null)) {
        painted = target;
        tween = null;
      } else if (tween) {
        const t = Math.max(0, (time - tween.start) / tween.duration);
        painted = t >= 1 ? target : tween.from + (target - tween.from) * t * t * (3 - 2 * t);
        if (t >= 1) tween = null;
      } else if ((effectControl || fullRate) && pointer === null) {
        // Critically damped motion keeps velocity between wheel events.
        // Stop at the target, including when reversing or hitting an end.
        const dt = Math.min(delta, Math.max(32, motionPeriod + 4));
        const rate = 1 / (fullRate ? 39 : 28);
        const decay = Math.exp(-dt * rate);
        const slope = velocity - gap * rate;
        const remaining = (gap - slope * dt) * decay;
        velocity = (velocity - slope * rate * dt) * decay;
        painted = Math.abs(remaining) < 0.00025 || remaining * gap <= 0
          ? target : Math.max(0, Math.min(1, target - remaining));
      } else {
        painted = Math.abs(gap) < 0.00015 ? target : painted + gap * (1 - Math.exp(-delta / 26));
      }
      draw();
    },
  };
}

// Music adds nine positions below 1%. Keep a full wheel step for each
// tenth, then use the same whole percentages as the site's own slider.
const musicVolumeMax = 109;
const musicVolumeTick = percent => percent < 1 ? Math.round(percent * 10) : percent + 9;
function volumePercent(input) {
  const tick = input.valueAsNumber;
  return Number(input.max) === musicVolumeMax ? (tick < 10 ? tick / 10 : tick - 9) : tick;
}
function volumeLabel(input) {
  const value = `${volumePercent(input)}%`;
  const label = bilingual(value.replace('.', ','), value);
  if (input.getAttribute('aria-valuetext') !== label) input.setAttribute('aria-valuetext', label);
  return label;
}
const volumeSlider = makeSlider(
  volume,
  () => {
    $('#volume-value').textContent = volumeLabel(volume);
    if (volumeSlider.dragging) desktopCommand?.('dragVolume', volumePercent(volume));
  },
  () => desktopCommand?.('volume', volumePercent(volume)),
);
const presets = $$('.presets button');
const slower = $('#slower'), faster = $('#faster');
const speedTrack = speed.parentElement,
  speedTip = $('#speed-tip'),
  speedTipText = speedTip.querySelector('b');
const editor = $('#preset-editor'),
  presetValue = $('#preset-value');
let editing;
// Keep short taps and wheel crossings visible without delaying the actual speed.
const pulseTimers = new WeakMap();
function pulse(element, duration = 150) {
  clearTimeout(pulseTimers.get(element));
  element.setAttribute('data-pulse', '');
  pulseTimers.set(element, setTimeout(() => element.removeAttribute('data-pulse'), duration));
}
function showRate() {
  const rate = `×${(speed.value / 100).toFixed(2)}`;
  slower.disabled = speed.value === speed.min;
  faster.disabled = speed.value === speed.max;
  $('#rate').textContent = rate;
  speedTipText.textContent = rate;
  speedTrack.toggleAttribute('data-unity', speed.value === '100');
  speed.setAttribute('aria-valuetext', rate);
  const atPreset = presets.some((button) => button.value === speed.value);
  for (const button of presets) {
    const selected = button.value === speed.value;
    if (selected && button.getAttribute('aria-pressed') === 'false') pulse(button);
    if (!selected && atPreset) button.removeAttribute('data-pulse');
    button.setAttribute('aria-pressed', selected);
  }
}
if (window.savedSpeed != null) speed.value = window.savedSpeed;
const speedSlider = makeSlider(speed, () => {
  showRate();
  desktopCommand?.('speed', Number(speed.value));
});
for (const button of [slower, faster]) {
  button.onclick = () => {
    pulse(button);
    speed.stepUp(button === faster ? 1 : -1);
    speed.dispatchEvent(new Event('input'));
  };
}
let tipTimer;
function showSpeedTip() {
  clearTimeout(tipTimer);
  hideHint();
  speedTrack.toggleAttribute('data-show-tip', true);
}
function flashSpeedTip() {
  speedTrack.removeAttribute('data-over-thumb');
  showSpeedTip();
  tipTimer = setTimeout(() => speedTrack.removeAttribute('data-show-tip'), 180);
}
function hoverSpeedThumb(over) {
  if (speedTrack.hasAttribute('data-over-thumb') === over) return;
  if (!over) return flashSpeedTip();
  speedTrack.toggleAttribute('data-over-thumb', true);
  showSpeedTip();
}
speed.addEventListener('pointerdown', () => {
  if (!speedSlider.dragging) return;
  speedTrack.removeAttribute('data-over-thumb');
  showSpeedTip();
});
speed.addEventListener('lostpointercapture', flashSpeedTip);
speed.addEventListener('input', (event) => {
  if (event.isTrusted) flashSpeedTip();
});
function setPreset(button, value) {
  button.removeAttribute('data-pulse');
  button.value = value;
  button.textContent = `×${value / 100}`;
}
function closeEditor(restoreFocus = false) {
  editor.hidden = true;
  if (restoreFocus) editing.focus({ preventScroll: true });
}
function validatePreset() {
  const input = presetValue.value.trim().replace(',', '.');
  const value = Math.round(Number(input) * 100);
  const valid = /^(?:1|[01]?\.\d{1,2})$/.test(input) && value >= 75 && value <= 125;
  presetValue.setAttribute('aria-invalid', !valid);
  editor.querySelector('.primary').disabled = !valid;
  return valid ? value : null;
}
presets.forEach((button, index) => {
  const saved = appearance.speedPresets?.[index];
  setPreset(button, Number.isInteger(saved) && saved >= 75 && saved <= 125 ? saved : button.dataset.default);
  button.onclick = () => {
    speed.value = button.value;
    speed.dispatchEvent(new Event('input'));
  };
  button.oncontextmenu = (event) => {
    event.preventDefault();
    editing = button;
    $('#preset-name').textContent = button.textContent;
    presetValue.value = button.value / 100;
    validatePreset();
    editor.hidden = false;
    presetValue.select();
  };
});
presetValue.oninput = validatePreset;
$('#preset-close').onclick = () => closeEditor(true);
$('#preset-default').onclick = () => {
  presetValue.value = editing.dataset.default / 100;
  validatePreset();
  presetValue.select();
};
editor.onsubmit = (event) => {
  event.preventDefault();
  const value = validatePreset();
  if (value === null) return;
  setPreset(editing, value);
  showRate();
  saveAppearance?.();
  closeEditor(true);
};
for (const type of ['pointerdown', 'focusin'])
  document.addEventListener(type, (event) => {
    if (!editor.hidden && !editor.contains(event.target)) closeEditor();
  });
editor.onkeydown = (event) => {
  if (event.key === 'Escape') closeEditor(true);
};
// Keep pointer-driven styles on the glass. Inheriting them from .app forced
// the whole track list to recalculate styles on every mouse move.
const sharedGlass = $$(':is(.tab-strip, .audio, .effect-banner, #glass-material) > .glass-layer');
for (const panel of $$('.tab-strip, .audio, .effect-banner, #glass-material')) {
  // Nested marble buttons share the banner's pointer coordinates and parallax.
  if (panel.parentElement.closest('.effect-banner')) continue;
  const glass = panel.querySelector('.glass-layer');
  function moveGlint(event) {
    if (!marbleVisible || reduceMotion.matches || event.pointerType === 'touch') return;
    const rect = glass.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
    glass.style.setProperty('--glint-x', `${x}px`);
    glass.style.setProperty('--glint-y', `${y}px`);
    // Bismuth already follows the pointer in the shared scene.
    if (!bismuth.active) {
      const shiftX = `${(x / rect.width - 0.5) * 16}px`;
      const shiftY = `${(y / rect.height - 0.5) * 8}px`;
      for (const layer of sharedGlass) {
        layer.style.setProperty('--vein-x', shiftX);
        layer.style.setProperty('--vein-y', shiftY);
      }
    }
    panel.toggleAttribute('data-glint', true);
  }
  panel.addEventListener('pointerenter', moveGlint);
  let latest;
  const paintGlint = () => moveGlint(latest);
  panel.addEventListener('pointermove', event => {
    if (!motionPeriod) return moveGlint(event);
    latest = event;
    requestMotion(paintGlint);
  });
  panel.addEventListener('pointerleave', () => {
    cancelMotion(paintGlint);
    latest = null;
    panel.removeAttribute('data-glint');
    for (const layer of sharedGlass) {
      layer.style.removeProperty('--vein-x');
      layer.style.removeProperty('--vein-y');
    }
  });
}
const seekSlider = makeSlider(
  seek,
  (value) => {
    current = value;
  },
  (value) => desktopCommand?.('seek', value),
);
volumeSlider.enableWheel(volumeDock);
speedSlider.enableWheel($('.speed-meter'));

const titleLine = $('.track h1'),
  titleText = titleLine.firstElementChild;
let titleScroll, scrollDistance = 0, scrollRate = 0;
function fitTitle() {
  // Measure the layout, not the temporary transform during a cover transition.
  const width = (node) => parseFloat(getComputedStyle(node).width);
  const distance = reduceMotion.matches ? 0 : Math.max(0, Math.ceil(width(titleText) - width(titleLine)));
  if (distance === scrollDistance) return;
  scrollDistance = distance;
  titleLine.toggleAttribute('data-scroll', distance > 0);
  if (!distance) {
    titleScroll?.cancel();
    titleScroll = null;
    return;
  }
  // Supply concrete endpoints to the compositor. A CSS variable in a running
  // transform animation can keep the previous song's distance on screen.
  const duration = 1200 + distance * 1000 / 32;
  const hold = 600 / duration;
  const frames = [
    { transform: 'translateX(0)' },
    { transform: 'translateX(0)', offset: hold },
    { transform: `translateX(-${distance}px)`, offset: 1 - hold },
    { transform: `translateX(-${distance}px)` },
  ];
  // Drive the normalized timeline from the panel clock too. A free-running
  // transform forces the compositor to present at full monitor refresh.
  scrollRate = 1000 / duration;
  if (titleScroll) titleScroll.effect.setKeyframes(frames);
  else {
    titleScroll = titleText.animate(frames, { duration: 1000, iterations: Infinity, direction: 'alternate' });
    titleScroll.pause();
    titleScroll.currentTime = 0;
    wakeFrame();
  }
}
const titleFit = new ResizeObserver(fitTitle);
titleFit.observe(titleLine);
titleFit.observe(titleText);
reduceMotion.addEventListener('change', fitTitle);

let closeVolumeTimer;
function setVolumePopup(open) {
  clearTimeout(closeVolumeTimer);
  if (open && volumeToggle.disabled) return;
  if (open && volumePopup.inert) desktopCommand?.('inspectVolume');
  volumeToggle.setAttribute('aria-expanded', open);
  volumePopup.inert = !open;
}
function leaveVolume() {
  clearTimeout(closeVolumeTimer);
  closeVolumeTimer = setTimeout(() => {
    if (!volumeSlider.dragging && !volumeDock.matches(':hover, :has(:focus-visible)')) setVolumePopup(false);
  }, 140);
}
volumeDock.addEventListener('pointerenter', () => setVolumePopup(true));
volumeDock.addEventListener('pointerleave', leaveVolume);
volume.addEventListener('lostpointercapture', leaveVolume);
volumeToggle.addEventListener('focus', () => {
  if (volumeToggle.matches(':focus-visible')) setVolumePopup(true);
});
volumeToggle.onclick = () => desktopCommand?.('mutePlayer');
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

const settingsList = $('.config-scroll');
function connectSettingsNav() {
  const nav = $('.config-nav'), picker = $('#config-jump');
  const groups = $$('.config-scroll > .group');
  let current, highlight, jumping = false;

  function choose(group) {
    if (current === group) return;
    nav.querySelector('[aria-current]')?.removeAttribute('aria-current');
    current = group;
    picker.value = group.id;
    const button = nav.children[picker.selectedIndex];
    button.setAttribute('aria-current', 'location');
    if (button.offsetTop < nav.scrollTop) nav.scrollTop = button.offsetTop;
    else if (button.offsetTop + button.offsetHeight > nav.scrollTop + nav.clientHeight)
      nav.scrollTop = button.offsetTop + button.offsetHeight - nav.clientHeight;
  }
  function follow() {
    if (jumping) return;
    const top = settingsList.scrollTop;
    if (current && !current.hidden && Math.abs(top - target(current)) < 2) return;
    const bottom = top > 0 && top + settingsList.clientHeight >= settingsList.scrollHeight - 1;
    choose(groups.findLast(group => !group.hidden && (bottom || group.offsetTop <= top + 16)) ?? groups[0]);
  }
  function target(group) {
    // The final sections share a scroll position when they fit on screen together.
    return Math.min(group.offsetTop - 4, settingsList.scrollHeight - settingsList.clientHeight);
  }
  function showDestination() {
    const still = reduceMotion.matches;
    highlight = uiAnimate(current, still ? { opacity: [1, 1] } : [
      { opacity: 0 }, { opacity: 1, offset: .18 }, { opacity: 1, offset: .38 }, { opacity: 0 }
    ], { pseudoElement: '::before', duration: still ? 900 : 1350, easing: 'ease-in-out' });
  }
  function jump(group) {
    highlight?.cancel();
    const top = target(group);
    jumping = !reduceMotion.matches && Math.abs(settingsList.scrollTop - top) > 1;
    choose(group);
    settingsList.scrollTo({ top, behavior: jumping ? 'smooth' : 'instant' });
    if (!jumping) showDestination();
  }
  const observer = new ResizeObserver(follow);
  for (const group of groups) {
    const heading = group.querySelector('h2');
    const button = document.createElement('button');
    button.setAttribute('aria-controls', group.id);
    button.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#${group.dataset.icon}"/></svg><span></span>`;
    const label = button.lastElementChild;
    label.textContent = heading.textContent;
    const option = new Option(heading.textContent, group.id);
    if (heading.dataset.en) option.dataset.en = label.dataset.en = heading.dataset.en;
    button.onclick = () => jump(group);
    nav.append(button);
    picker.add(option);
    const visibility = () => { button.hidden = option.hidden = group.hidden; };
    visibility();
    new MutationObserver(visibility).observe(group, { attributeFilter: ['hidden'] });
    observer.observe(group);
  }
  picker.onchange = () => jump(groups[picker.selectedIndex]);
  observer.observe(settingsList);
  settingsList.addEventListener('scroll', follow);
  settingsList.addEventListener('scrollend', () => {
    if (jumping && !current.hidden && Math.abs(settingsList.scrollTop - target(current)) < 2)
      showDestination();
    jumping = false;
    follow();
  });
  return jump;
}
const jumpToSettings = connectSettingsNav();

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
if (appearance.language === 'en') language.value = 'en';
language.onchange = setLanguage;
setLanguage();

const tooltip = $('#tooltip');
let hintTimer, hintTarget;
function hideHint() {
  clearTimeout(hintTimer);
  hintTarget = null;
  tooltip.removeAttribute('data-visible');
}
function hintText(node) {
  if (node === volumeToggle || node.id === 'queue-station') return '';
  if (node.id === 'lyrics-button') {
    const action = node.getAttribute('aria-pressed') === 'true'
      ? bilingual('Скрыть текст песни', 'Hide lyrics')
      : bilingual('Показать текст песни', 'Show lyrics');
    const source = node.dataset.lyricSource;
    return [node.dataset.lyricStatus, action, source ? bilingual('Источник: ', 'Source: ') + source : node.hasAttribute('data-lrclib') &&
      bilingual('Поиск в LRCLIB по названию, исполнителю и длительности', 'Search LRCLIB by title, artist and duration'),
      bilingual('ПКМ — поиск, задержка и автосмещение', 'Right-click for search, delay and auto layout')]
      .filter(Boolean).join('\n');
  }
  if (node.id === 'music-return') return bilingual('Сменить сервис', 'Switch service');
  if (node.id === 'music-glow') return node.getAttribute('aria-pressed') === 'true'
    ? bilingual('Отключить цвет «Моей волны»', 'Turn off My Vibe colors')
    : bilingual('Включить цвет «Моей волны»', 'Turn on My Vibe colors');
  if (node.matches('#online-artwork') && node.value !== 'auto') return '';
  if (node.id === 'marble-pattern' && !node.disabled) return '';
  if (node.matches('#refresh-devices'))
    return bilingual('Найти доступные плееры и устройства звука.', 'Find available players and audio devices.');
  if (node.matches('#open-player')) return bilingual('Показать окно выбранного плеера.', 'Show the selected player window.');
  if (node.matches('#preset-default')) return bilingual('Вернуть исходную скорость кнопки.', 'Restore the original preset speed.');
  if (node.matches('#preset-editor .primary')) return bilingual('Сохранить скорость кнопки.', 'Save this preset speed.');
  if (node.matches('.picker-list button, .track p, .track h1'))
    return node.scrollWidth > node.clientWidth ? node.textContent : '';
  if (node === cover) {
    if (artwork.hasAttribute('data-picking') || artwork.hasAttribute('data-moving')) return '';
    return artwork.hasAttribute('data-choose')
      ? playerChoiceHint()
      : bilingual('Нажмите, чтобы сменить вид.\nПКМ — выбрать плеер.', 'Click to switch layouts.\nRight-click to choose a player.');
  }
  const description = node.getAttribute('aria-describedby');
  if (description) return document.getElementById(description).textContent.trim();
  return node.dataset.hint ?? node.getAttribute('aria-label');
}
function scheduleHint(event) {
  const node = event.target.closest('button, [data-hint], select[aria-describedby], .effects input[type=range], .track h1, .track p');
  const clicked = event.type === 'click';
  if (!clicked && (node === hintTarget || event.pointerType === 'touch')) return;
  hideHint();
  if (!node || node.closest('header') || (event.type === 'focusin' && !node.matches(':focus-visible'))) return;
  hintTarget = node;
  hintTimer = setTimeout(() => {
    if (!node.isConnected || (!clicked && !node.matches(':hover, :focus-visible')) || !node.offsetWidth) return;
    if (speedTrack.hasAttribute('data-show-tip') || node.matches('select:open')) return;
    const message = hintText(node);
    if (!message) return;
    tooltip.toggleAttribute('data-discord', node.id === 'discord-help');
    tooltip.textContent = message;
    const bounds = tooltip.parentElement.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    const anchor = (node.closest('.audio') ?? node).getBoundingClientRect();
    const width = tooltip.offsetWidth, height = tooltip.offsetHeight;
    const above = anchor.top - bounds.top - height - 8;
    let x = box.left - bounds.left + (box.width - width) / 2;
    let y = above >= 10 ? above : anchor.bottom - bounds.top + 8;
    if (node.closest('.music-tools')) {
      // The native page covers any part of the hint below the toolbar.
      if (above < 10) {
        x = box.left - bounds.left - width - 8;
        y = box.top - bounds.top + (box.height - height) / 2;
      }
    }
    if (node.closest('.speed-panel[data-site]')) y = Math.max(y, speedPanel.getBoundingClientRect().top - bounds.top - 6);
    if (node === seek.parentElement && box.bottom + height + 12 < $('.audio').getBoundingClientRect().top)
      y = box.bottom - bounds.top + 6;
    if (node === cover && above < $('header').getBoundingClientRect().bottom - bounds.top) {
      if (node.closest('.compact')) {
        y = box.bottom - bounds.top + 8;
      } else if (box.right + width + 16 <= bounds.right) {
        x = box.right - bounds.left + 8;
        y = box.top - bounds.top + (box.height - height) / 2;
      } else {
        y = box.bottom - bounds.top - height - 10;
      }
    }
    tooltip.style.left = `${Math.max(8, Math.min(x, bounds.width - width - 8))}px`;
    tooltip.style.top = `${Math.min(y, bounds.height - height - 10)}px`;
    tooltip.dataset.visible = '';
  }, clicked ? 0 : node === cover ? 950 : 500);
}
document.addEventListener('pointerover', scheduleHint);
document.addEventListener('focusin', scheduleHint);
for (const type of ['pointerout', 'focusout'])
  document.addEventListener(type, (event) => {
    if (hintTarget && !hintTarget.contains(event.relatedTarget)) hideHint();
  });
for (const type of ['pointerdown', 'keydown', 'scroll', 'change'])
  document.addEventListener(type, hideHint, true);
window.addEventListener('blur', hideHint);
window.addEventListener('resize', hideHint);

const bufferMeter = $('.queue-meters');
const bufferDelays = $$('.queue-meters .delay'), bufferFills = $$('.queue-meters .queue');

// Keep native keyboard, wheel and touch scrolling; only draw and drag the thumb.
function connectScrollbar(list, fade = false) {
  const bar = list.querySelector(':scope > .scrollbar') ?? list.nextElementSibling;
  const thumb = bar.querySelector('.scroll-thumb');
  let scrollRange = 0, thumbRange = 0, grabOffset = 0;
  function positionThumb() {
    if (fade) {
      list.toggleAttribute('data-above', list.scrollTop > 1);
      list.toggleAttribute('data-below', scrollRange - list.scrollTop > 1);
    }
    if (scrollRange > 0) thumb.style.translate = `0 ${(list.scrollTop / scrollRange) * thumbRange}px`;
  }
  const sizeObserver = new ResizeObserver(() => {
    const height = list.clientHeight;
    scrollRange = list.scrollHeight - height;
    bar.hidden = !height || scrollRange <= 0;
    if (bar.hidden) return positionThumb();
    const track = bar.clientHeight;
    const size = Math.min(track, Math.max(32, track * height / list.scrollHeight));
    thumb.style.height = `${size}px`;
    thumbRange = track - size;
    positionThumb();
  });
  sizeObserver.observe(list);
  for (const item of list.children) sizeObserver.observe(item);
  list.addEventListener('scroll', positionThumb);
  function dragScrollbar(event) {
    if (!bar.hasPointerCapture(event.pointerId) || thumbRange <= 0) return;
    const top = event.clientY - bar.getBoundingClientRect().top - grabOffset;
    list.scrollTop = (top / thumbRange) * scrollRange;
  }
  bar.onpointerdown = (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const box = thumb.getBoundingClientRect();
    grabOffset = event.clientY >= box.top && event.clientY <= box.bottom ? event.clientY - box.top : box.height / 2;
    bar.setPointerCapture(event.pointerId);
    bar.dataset.dragging = '';
    dragScrollbar(event);
  };
  bar.onpointermove = dragScrollbar;
  bar.onlostpointercapture = () => delete bar.dataset.dragging;
  // An inset track already receives the list's native wheel scrolling.
  if (bar.parentElement === list) return;
  bar.onwheel = (event) => {
    if (event.ctrlKey) return;
    event.preventDefault();
    list.scrollTop += event.deltaY * [1, 16, list.clientHeight][event.deltaMode];
  };
}
connectScrollbar(settingsList);
connectScrollbar($('.queue-scroll'), true);
connectScrollbar($('#music-list'), true);
connectScrollbar($('.catalog-scroll'), true);

function scrollTabs(viewport) {
  const strip = viewport.parentElement;
  const track = viewport.querySelector('.nav-track');
  const tabs = [...track.querySelectorAll('button')];
  const leftEdge = strip.querySelector('.nav-left'), rightEdge = strip.querySelector('.nav-right');
  let offset = 0, limit = 0;
  function move(destination, smooth = true) {
    offset = Math.max(0, Math.min(limit, destination));
    viewport.toggleAttribute('data-sliding', smooth);
    viewport.style.setProperty('--offset', `${-offset}px`);
    // Keep the fade outside the viewport when the corresponding edge is clear.
    const left = leftEdge.toggleAttribute('data-show', offset > 10);
    const right = rightEdge.toggleAttribute('data-show', limit - offset > 10);
    viewport.style.setProperty('--left', left ? '0px' : '36px');
    viewport.style.setProperty('--right', right ? '0px' : '36px');
  }
  function reveal(tab, smooth = true) {
    const center = tab.offsetLeft + tab.offsetWidth / 2;
    move(Math.round(center - viewport.clientWidth / 2), smooth);
  }
  new ResizeObserver(() => {
    const overflow = track.clientWidth - viewport.clientWidth;
    if (limit === overflow) return;
    limit = overflow;
    viewport.toggleAttribute('data-overflow', limit > 0);
    reveal(track.querySelector('[aria-selected=true], [aria-pressed=true]'), false);
  }).observe(viewport);
  function page(direction) {
    // At minimum width each middle tab needs its own stop clear of both arrows.
    const room = viewport.clientWidth - 64;
    if (room >= track.clientWidth / 2) {
      move(direction > 0 ? limit : 0);
      return;
    }
    const stops = tabs.map(tab => Math.round(tab.offsetLeft + (tab.offsetWidth - viewport.clientWidth) / 2));
    if (direction < 0) stops.reverse();
    move(stops.find(x => (x - offset) * direction > 1) ?? (direction > 0 ? limit : 0));
  }
  leftEdge.onclick = () => page(-1);
  rightEdge.onclick = () => page(1);
  strip.onwheel = (event) => {
    if (!limit || viewport.inert || event.ctrlKey) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    event.preventDefault();
    // Accumulate against the destination, even if the previous glide is still in flight.
    if (event.deltaMode || Math.abs(delta) >= 50) page(Math.sign(delta));
    else move(offset + delta);
  };
  // Keep arrow keys for focus even when the glass lens handles the tab list.
  strip.addEventListener('keydown', (event) => {
    const index = tabs.indexOf(event.target);
    if (index < 0) return;
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    tabs[(next + tabs.length) % tabs.length].focus({ preventScroll: true });
  }, true);
  for (const tab of tabs) {
    tab.addEventListener('focus', () => {
      if (limit && tab.matches(':focus-visible')) reveal(tab);
    });
    tab.addEventListener('click', () => {
      if (limit) reveal(tab);
    });
  }
}
$$('.nav-window').forEach(scrollTabs);
function connectIsland(island, changePanel) {
  const choices = island.querySelectorAll('.nav-track button');
  choices.forEach((button, index) => {
    button.onclick = () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      interactiveFrames(580);
      trimHiddenMarble();
      island.style.setProperty('--selected', index);
      changePanel(() => {
        for (const choice of choices) {
          const selected = choice === button;
          const panel = document.getElementById(choice.getAttribute('aria-controls'));
          choice.setAttribute('aria-pressed', selected);
          panel.classList.toggle('active', selected);
          panel.inert = !selected;
        }
      });
      // Only text needs paint throttling. Leave the highlight and panel motion
      // on the browser timeline, like the main navigation.
      for (const choice of choices) {
        for (const animation of choice.getAnimations()) {
          if (animation.transitionProperty === 'color') syncTransition(animation);
        }
      }
    };
  });
}
const speedPanel = $('.speed-panel');
// Keep a single marble surface (and its animation clock) across all three screens.
const musicDock = $('.music-dock');
const speedRows = $$('.audio > :is(.speed-meter, .meters)');
$('.audio').append(musicDock);
function updateSpeedPanel() {
  const services = $('#services.active');
  const onSite = !!services && !$('.music-site').hidden;
  const visible = !!services || player.classList.contains('active') || !!$('#effects.active');
  speedPanel.toggleAttribute('data-site', onSite);
  speedPanel.classList.toggle('active', visible);
  speedPanel.inert = !visible;
  if (visible) {
    musicDock.inert = !services || onSite || services.hasAttribute('data-site');
    for (const row of speedRows) row.inert = !musicDock.inert;
  }
  if (!visible || !musicDock.inert) closeEditor();
}
function playerChoiceHint() {
  return bilingual('Для встроенного плеера откройте «Сервисы».\nПКМ по обложке — выбрать другое приложение.',
    'Open Services for the built-in player.\nRight-click the cover to choose another app.');
}
const tabs = $$('nav [role=tab]');
tabs.forEach(
  (tab) =>
    (tab.onclick = () => {
      if (tab.getAttribute('aria-selected') === 'true') return;
      interactiveFrames(580);
      trimHiddenMarble();
      const previous = $('.view.active');
      const next = document.getElementById(tab.dataset.view);
      const strip = '.effect-island:not([inert])';
      const swapStrips = previous.querySelector(strip) && next.querySelector(strip);
      tabs.forEach((item) => item.setAttribute('aria-selected', item === tab));
      setVolumePopup(false);
      for (const view of $$('.view')) {
        const selected = view === next;
        view.classList.toggle('swap-strips', !!swapStrips && (selected || view === previous));
        view.classList.toggle('active', selected);
        view.setAttribute('aria-hidden', !selected);
      }
      updateSpeedPanel();
    }),
);
function setCompact(compact) {
  player.classList.toggle('compact', compact);
  setVolumePopup(false);
  cover.setAttribute('aria-expanded', !compact);
  updateLabels();
}

// Follow the visible lines rather than the full-width track container. Move
// across the bottom of the cover before rounding its corner (reverse on expand).
function layoutBounds(item) {
  const bounds = item.getBoundingClientRect();
  if (item.matches('.track > *')) {
    // Line spacing differs between layouts. Use the actual glyph scale, including
    // an interrupted transition, and leave the last letter of fitting titles intact.
    const style = getComputedStyle(item);
    const scale = style.transform === 'none' ? 1 : new DOMMatrixReadOnly(style.transform).a;
    bounds.fontSize = parseFloat(style.fontSize) * scale;
    bounds.clipped = item.scrollWidth > item.clientWidth;
  }
  return bounds;
}
function layoutFrames(item, first, last, compact, flipCover) {
  const art = item === artwork;
  const line = item.matches('.track > *');
  const rail = item.matches('.painted-slider');
  // Narrow lyrics layouts change both the button sizes and the gaps. Move
  // each control from its actual position, even on an interrupted transition.
  const scale = line ? first.fontSize / last.fontSize : rail ? 1 : first.width / last.width;
  // In a shallow window the stacked cover can be the smaller one. Grow it
  // only after it has cleared the title, and do the reverse on the way back.
  const shrinkAcross = art && (compact ? first.width >= last.width : first.width <= last.width);
  const steps = flipCover ? 32 : 1;
  return Array.from({ length: steps + 1 }, (_, index) => {
    const step = index / steps;
    const across = !flipCover ? 1 - step : compact ? (1 - step) ** 3 : 1 - step ** 3;
    const vertical = !flipCover ? 1 - step : compact ? 1 - step ** 4 : (1 - step) ** 4;
    // Pace the whole group by distance travelled on both axes, including the bend.
    const offset = (1 - across) * 0.58 + (1 - vertical) * 0.42;
    const bend = flipCover ? Math.sin(Math.PI * step) ** 2 : 0;
    const x = (first.left - last.left) * across + (art ? -22 : 28) * bend;
    const leading = line ? (first.height - last.height * scale) / 2 : 0;
    const y = (first.top - last.top + leading) * vertical - (art ? 5 * bend : 0);
    const size = 1 + (scale - 1) * (shrinkAcross ? across : vertical);
    const width = rail ? 1 + (first.width / last.width - 1) * across : size;
    const frame = { offset, transform: `translate(${x}px, ${y}px) scale(${width}, ${size})`, transformOrigin: 'top left' };
    if (line && first.clipped && first.width < last.width * scale - 2) {
      const visible = last.width + (first.width - last.width) * across;
      frame.clipPath = `inset(0 ${Math.max(0, last.width - visible / size)}px 0 0)`;
    }
    // Keep the corner radius and shadow in screen pixels while the artwork scales.
    if (art) frame['--cover-unit'] = `${1 / size}px`;
    return frame;
  });
}
cover.onclick = () => {
  if (artwork.hasAttribute('data-choose')) return;
  changeLayout(() => setCompact(!player.classList.contains('compact')), true);
};
function changeLayout(change, flipCover = false) {
  const lyrics = flipCover && player.hasAttribute('data-lyrics') && $('#lyrics');
  const previous = lyrics && lyrics.getBoundingClientRect();
  const firstBounds = transitionItems.map(layoutBounds);
  coverAnimations.forEach((animation) => animation.cancel());
  change();
  const compact = player.classList.contains('compact');
  if (reduceMotion.matches || !player.classList.contains('active')) {
    artwork.removeAttribute('data-moving');
    return;
  }
  artwork.setAttribute('data-moving', '');
  const duration = 440;
  const timing = { duration, easing: 'cubic-bezier(.3,0,.7,1)' };
  interactiveFrames(duration + 20);
  const lastBounds = transitionItems.map(layoutBounds);
  coverAnimations = [];
  transitionItems.forEach((item, index) => {
    const first = firstBounds[index], last = lastBounds[index];
    if (!first.width || !last.width) return;
    coverAnimations.push(uiAnimate(item, layoutFrames(item, first, last, compact, flipCover), timing));
  });
  if (lyrics) {
    // On narrow screens the lyrics move below the compact player. Follow
    // the centre of the current line, independently of its scrolling.
    const next = lyrics.getBoundingClientRect();
    const dx = previous.x - next.x + (previous.width - next.width) / 2;
    const dy = previous.y - next.y + (previous.height - next.height) / 2;
    if (dx || dy) coverAnimations.push(uiAnimate(lyrics, [
      { transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' },
    ], timing));
  }
  if (coverAnimations.length) coverAnimations[0].onfinish = () => artwork.removeAttribute('data-moving');
  else artwork.removeAttribute('data-moving');
}
const sliders = [volumeSlider, seekSlider];
// Long rails use every display refresh without redrawing the entire UI at that rate.
const fastSliders = [speedSlider];
let railFrame = 0, railTime = 0;
function moveRails(time) {
  railFrame = 0;
  if (minimized || document.hidden) return;
  const delta = Math.max(0, time - railTime);
  for (const slider of fastSliders) if (slider.moving) slider.animate(delta, time);
  railTime = time;
  if (fastSliders.some(slider => slider.moving)) railFrame = requestMotion(moveRails);
}
function wakeRails() {
  if (railFrame || minimized || document.hidden) return;
  railTime = performance.now();
  railFrame = requestMotion(moveRails);
}
// One display clock for progress, sliders and marble. Sleep between deadlines
// instead of dispatching two callbacks per monitor refresh on high-Hz screens.
const framePeriod = 1000 / 30, interactivePeriod = 1000 / 60, idlePeriod = 1000 / 12;
// Keep the browser's keyframes, easing and reversal rules, but advance related
// transitions together. Independent clocks repaint the window at monitor Hz.
const transitions = new Map(), limitedAnimations = new Map();
function syncTransition(animation, group = transitions, ambient = false) {
  if (minimized || document.hidden || reduceMotion.matches || animation.playState !== 'running') return;
  const start = performance.now() - animation.currentTime;
  const end = animation.effect.getComputedTiming().endTime;
  animation.pause();
  group.set(animation, { start, end });
  if (group === transitions && !ambient) interactiveFrames(end + 20);
  else scheduleFrame();
}
function advanceTransitions(time, group = transitions) {
  for (const [animation, { start, end }] of group) {
    // A reversed CSS transition cancels its predecessor. Seeking a cancelled
    // animation would bring its old colors or geometry back onto the element.
    if (animation.playState === 'paused') {
      const elapsed = Math.max(0, time - start);
      if (elapsed < end && !reduceMotion.matches) {
        animation.currentTime = elapsed;
        continue;
      }
      if (end === Infinity) animation.play();
      else animation.finish();
    }
    group.delete(animation);
  }
}
function uiAnimate(element, frames, options) {
  const animation = element.animate(frames, options);
  if (motionPeriod) syncTransition(animation, limitedAnimations);
  return animation;
}
function limitCss(event) {
  if (event.animationName === 'marble-drift') return;
  for (const animation of event.target.getAnimations({ subtree: !!event.pseudoElement })) {
    if (animation.effect.target === event.target && (animation.transitionProperty || animation.animationName)) {
      syncTransition(animation, limitedAnimations);
    }
  }
}
// A frame budget shared by the fast animations. Input, audio and site WebViews
// stay independent. The normal mode keeps the native compositor timeline.
const motions = new Set();
let motionPeriod = 0, motionDue = 0;
function setAnimationLimit(fps) {
  const period = fps ? 1000 / fps : 0;
  if (period === motionPeriod) return;
  motionPeriod = period;
  motionDue = due = 0;
  for (const type of ['transitionrun', 'animationstart']) {
    if (fps) document.addEventListener(type, limitCss);
    else document.removeEventListener(type, limitCss);
  }
  if (!fps) {
    for (const a of limitedAnimations.keys()) if (a.playState === 'paused') a.play();
    limitedAnimations.clear();
  }
  scheduleFrame();
}
function requestMotion(callback) {
  if (!motionPeriod) return requestAnimationFrame(callback);
  motions.add(callback);
  scheduleFrame();
  return callback;
}
function cancelMotion(id) {
  if (typeof id === 'function') motions.delete(id);
  else cancelAnimationFrame(id);
}
let frameId = 0,
  marbleTime = 0,
  panelTime = 0,
  backdropDue = 0,
  idleAt = 0,
  wakeTimer = 0,
  scheduled = 0,
  earlyFrame = 0,
  wakeLead = 9,
  due = 0,
  interactiveUntil = 0,
  minimized = false;
function wakeFrame() {
  backdropDue = due = 0;
  scheduleFrame();
}
// Pointer glints and sliders have their own fast clock. Wake the scenery only
// on leaving idle; extending this deadline must not schedule extra frames.
function activity() {
  const now = performance.now();
  if (now >= idleAt) wakeFrame();
  idleAt = now + 2500;
}
for (const event of ['pointermove', 'pointerdown', 'keydown', 'wheel'])
  document.addEventListener(event, activity, { passive: true, capture: true });
function nextFrame() {
  return Math.max(motionDue, motions.size || limitedAnimations.size ? 0 : due);
}
function scheduleFrame() {
  if (frameId || minimized || document.hidden) return;
  const next = nextFrame();
  if (next === Infinity || (wakeTimer && scheduled <= next)) return;
  clearTimeout(wakeTimer);
  scheduled = next;
  const wait = next - performance.now() - wakeLead;
  if (wait > 0) {
    wakeTimer = setTimeout(() => {
      wakeTimer = 0;
      frameId = requestAnimationFrame(frame);
    }, wait);
  } else {
    wakeTimer = 0;
    frameId = requestAnimationFrame(frame);
  }
}
function interactiveFrames(ms) {
  const now = performance.now();
  const wasInteractive = now < interactiveUntil;
  interactiveUntil = Math.max(interactiveUntil, now + ms);
  if (wasInteractive && (frameId || wakeTimer)) return;
  clearTimeout(wakeTimer);
  wakeTimer = 0;
  due = 0;
  wakeFrame();
}
function visibilityChanged() {
  cancelMotion(railFrame);
  railFrame = 0;
  if (fastSliders.some(slider => slider.moving)) wakeRails();
  cancelAnimationFrame(frameId);
  clearTimeout(wakeTimer);
  frameId = wakeTimer = due = motionDue = lastFrame = earlyFrame = 0;
  wakeLead = 9;
  if (minimized || document.hidden) {
    advanceTransitions(Infinity);
    advanceTransitions(Infinity, limitedAnimations);
    for (const surface of marbles) surface.trim?.();
  }
  document.documentElement.toggleAttribute('data-sleeping', minimized || document.hidden);
  idleAt = performance.now() + 2500;
  wakeFrame();
}
document.addEventListener('visibilitychange', visibilityChanged);
reduceMotion.addEventListener('change', visibilityChanged);
function frame(time) {
  if (minimized || document.hidden) {
    frameId = 0;
    return;
  }
  // Two consecutive callbacks give the display interval. On fast displays
  // a fixed 9 ms lead wakes the renderer several times per idle frame.
  if (earlyFrame) {
    wakeLead = Math.max(1, Math.min(9, time - earlyFrame - 2));
    earlyFrame = 0;
  }
  const next = nextFrame();
  if (time < next - 1) {
    frameId = 0;
    if (next === Infinity) return;
    earlyFrame = time;
    frameId = requestAnimationFrame(frame);
    return;
  }
  // Carry fractional deadlines across refreshes (e.g. 60 FPS on 144 Hz).
  if (motionPeriod) motionDue = (time - motionDue < motionPeriod ? motionDue : time) + motionPeriod;
  try {
    if (motions.size) {
      for (const task of [...motions]) if (motions.delete(task)) task(time);
    }
    if (limitedAnimations.size) advanceTransitions(time, limitedAnimations);
    if (time >= due - 1) paintUI(time);
  } finally {
    frameId = 0;
    scheduleFrame();
  }
}
function paintUI(time) {
  // The first browser frame can arrive before desktop.js connects the panels.
  if (!desktopFrame) {
    due = Infinity;
    return;
  }
  const delta = lastFrame ? time - lastFrame : framePeriod;
  const onPlayer = player.classList.contains('active');
  const scrolling = onPlayer && titleScroll;
  const step = reduceMotion.matches ? 0 : Math.min(100, delta);
  marbleTime += step;
  const interacting = time < interactiveUntil || sliders.some((s) => s.dragging);
  const idle = !interacting && time >= idleAt;
  const motion = !reduceMotion.matches && stoneHost.hasAttribute('data-motion');
  if (motion) panelTime += step;
  const fast = interacting || (!idle && bismuth.moving);
  const paintPanels = fast || time >= backdropDue - 1;
  if (paintPanels && marbleVisible && marbles.length) paintMarbles(time, panelTime);
  // Sample the moving light every UI frame. A second deadline can skip a
  // refresh even when the frame clock is on time, especially without input.
  const glowMoving = motion && backgroundFrame?.(panelTime);
  const smooth = !idle || bismuth.moving || (glowMoving && !speedPanel.hasAttribute('data-site'));
  const scenery = fast ? interactivePeriod : smooth ? framePeriod : idlePeriod;
  if (paintPanels) {
    backdropDue = motion || fast || time < tintStart + 1250
      ? (!fast && time - backdropDue < scenery ? backdropDue : time) + scenery : Infinity;
  }
  const rippling = reflections?.paint(delta) || bassWave?.paint(delta);
  const droplets = step && onPlayer && paintLyricDrops?.();
  const scenes = step && paintAtmospheres?.(marbleTime);
  if (step && scrolling) titleScroll.currentTime += step * scrollRate;
  const advancing = onPlayer ? desktopFrame?.(time) : musicFrame?.(time, delta);
  sliders.forEach((slider) => slider.animate(delta, time));
  paintEqualizer?.();
  advanceTransitions(time);
  lastFrame = time;
  const animating = !reduceMotion.matches && (droplets || scenes || scrolling ||
    glowMoving || (marbleVisible && (motion || time < tintStart + 1250) && marbles.some((s) => s.ready)));
  const moving = sliders.some((s) => s.moving && (s !== seekSlider || !advancing));
  if (interacting || advancing || rippling || animating || moving || transitions.size) {
    const detail = moving || scrolling || rippling || droplets || (onPlayer ? advancing === 'words' : advancing);
    const period = Math.max(motionPeriod, fast ? interactivePeriod : detail ? framePeriod : scenery);
    due = (due && time - due < period ? due : time) + period;
  } else due = Infinity;
}
wakeFrame();
