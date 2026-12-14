const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const player = $('#player'),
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
const transitionItems = ['.art', '.track h1', '.track p', '.transport', '#elapsed', '.progress .painted-slider', '#duration'].map($);
let coverAnimations = [];
let desktopLabels, desktopFrame, desktopCommand, saveAppearance, backgroundFrame;
let reflections;
const appearance = window.savedAppearance ?? {};
const marbles = [];

function makeSlider(input, onValue, onCommit) {
  const rail = $('#slider-art').content.firstElementChild.cloneNode(true);
  const [track, fill, glow, thumb] = rail.children;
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
    fill.setAttribute(vertical ? 'y2' : 'x2', position);
    fill.toggleAttribute('data-empty', painted === 0);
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
    track.setAttribute('x2', vertical ? '50%' : '100%');
    track.setAttribute('y2', vertical ? '0%' : '50%');
    fill.setAttribute(vertical ? 'x2' : 'y2', '50%');
    thumb.setAttribute(vertical ? 'cx' : 'cy', '50%');
    glow.setAttribute(vertical ? 'cx' : 'cy', '50%');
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
            if (input === speed) flashSpeedTip();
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
        reduceMotion.matches || (input === speed && pointer !== null) || Math.abs(gap) < 0.00015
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
function pulse(button) {
  clearTimeout(pulseTimers.get(button));
  button.setAttribute('data-pulse', '');
  pulseTimers.set(button, setTimeout(() => button.removeAttribute('data-pulse'), 150));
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
const speedThumb = speedTrack.querySelector('.slider-thumb');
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
speed.addEventListener('pointermove', (event) => {
  if (event.pointerType === 'touch' || speedSlider.dragging) return;
  const thumb = speedThumb.getBoundingClientRect();
  hoverSpeedThumb(Math.abs(event.clientX - (thumb.left + thumb.width / 2)) <= 12);
});
speed.addEventListener('pointerleave', () => hoverSpeedThumb(false));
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
for (const panel of $$('.tab-strip, .audio, .reverb-banner')) {
  const glass = panel.querySelector('.glass-layer');
  const stone = panel.classList.contains('audio') ? panel : panel.closest('.app');
  function moveGlint(event) {
    if (reduceMotion.matches || event.pointerType === 'touch') return;
    const rect = panel.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
    panel.style.setProperty('--glint-x', `${x}px`);
    panel.style.setProperty('--glint-y', `${y}px`);
    stone.style.setProperty('--vein-x', `${(x / rect.width - 0.5) * 16}px`);
    stone.style.setProperty('--vein-y', `${(y / rect.height - 0.5) * 8}px`);
    if (!panel.hasAttribute('data-glint')) {
      // Commit the new position while invisible, even during a previous fade-out.
      panel.dataset.glint = 'enter';
      void getComputedStyle(glass, '::after').translate;
      panel.dataset.glint = '';
    }
  }
  panel.addEventListener('pointerenter', moveGlint);
  panel.addEventListener('pointermove', moveGlint);
  panel.addEventListener('pointerleave', () => {
    panel.removeAttribute('data-glint');
    stone.style.removeProperty('--vein-x');
    stone.style.removeProperty('--vein-y');
  });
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
  if (node.matches('#online-artwork') && node.value !== 'auto') return '';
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
      ? bilingual('Нажмите ПКМ, чтобы выбрать плеер.', 'Right-click to choose a player.')
      : bilingual('Нажмите, чтобы сменить вид.\nПКМ — выбрать плеер.', 'Click to switch layouts.\nRight-click to choose a player.');
  }
  const description = node.getAttribute('aria-describedby');
  if (description) return document.getElementById(description).textContent.trim();
  return node.dataset.hint || node.getAttribute('aria-label');
}
function scheduleHint(event) {
  const node = event.target.closest('button, [data-hint], select[aria-describedby], .effect-knob input, .track h1, .track p');
  if (node === hintTarget || event.pointerType === 'touch') return;
  hideHint();
  if (!node || node.closest('header') || (event.type === 'focusin' && !node.matches(':focus-visible'))) return;
  hintTarget = node;
  hintTimer = setTimeout(() => {
    if (!node.isConnected || !node.matches(':hover, :focus-visible') || !node.offsetWidth) return;
    if (speedTrack.hasAttribute('data-show-tip') || node.matches('select:open')) return;
    const message = hintText(node);
    if (!message) return;
    tooltip.textContent = message;
    const bounds = tooltip.parentElement.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    const anchor = (node.closest('.audio') ?? node).getBoundingClientRect();
    const width = tooltip.offsetWidth, height = tooltip.offsetHeight;
    const above = anchor.top - bounds.top - height - 8;
    let x = box.left - bounds.left + (box.width - width) / 2;
    let y = above >= 10 ? above : anchor.bottom - bounds.top + 8;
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
  }, node === cover ? 950 : 500);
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

// Keep native keyboard, wheel and touch scrolling; only draw and drag the thumb.
const settingsList = $('.config-scroll'),
  scrollBar = $('.scrollbar'),
  scrollThumb = $('.scroll-thumb');
let scrollRange = 0, thumbRange = 0, grabOffset = 0;
function positionThumb() {
  if (scrollRange > 0) scrollThumb.style.translate = `0 ${(settingsList.scrollTop / scrollRange) * thumbRange}px`;
}
const settingsSize = new ResizeObserver(() => {
  const height = settingsList.clientHeight;
  scrollRange = settingsList.scrollHeight - height;
  scrollBar.hidden = scrollRange <= 0;
  if (scrollBar.hidden) return;
  const size = Math.max(32, height * height / settingsList.scrollHeight);
  scrollThumb.style.height = `${size}px`;
  thumbRange = height - size;
  positionThumb();
});
settingsSize.observe(settingsList);
for (const item of settingsList.children) settingsSize.observe(item);
settingsList.addEventListener('scroll', positionThumb);
function dragScrollbar(event) {
  if (!scrollBar.hasPointerCapture(event.pointerId) || thumbRange <= 0) return;
  const top = event.clientY - scrollBar.getBoundingClientRect().top - grabOffset;
  settingsList.scrollTop = (top / thumbRange) * scrollRange;
}
scrollBar.onpointerdown = (event) => {
  if (event.button !== 0 || !event.isPrimary) return;
  event.preventDefault();
  const box = scrollThumb.getBoundingClientRect();
  grabOffset = event.clientY >= box.top && event.clientY <= box.bottom ? event.clientY - box.top : box.height / 2;
  scrollBar.setPointerCapture(event.pointerId);
  scrollBar.dataset.dragging = '';
  dragScrollbar(event);
};
scrollBar.onpointermove = dragScrollbar;
scrollBar.onlostpointercapture = () => delete scrollBar.dataset.dragging;
scrollBar.onwheel = (event) => {
  if (event.ctrlKey) return;
  event.preventDefault();
  settingsList.scrollTop += event.deltaY * [1, 16, settingsList.clientHeight][event.deltaMode];
};

const nav = $('nav'), navWindow = $('.nav-window'), navTrack = $('.nav-track');
const tabs = $$('nav [role=tab]');
const leftEdge = $('#nav-left'), rightEdge = $('#nav-right');
let navOffset = 0, navLimit = 0;
function moveTabs(offset, smooth = true) {
  navOffset = Math.max(0, Math.min(navLimit, offset));
  navWindow.toggleAttribute('data-sliding', smooth);
  navWindow.style.setProperty('--offset', `${-navOffset}px`);
  // Keep the fade outside the viewport when the corresponding edge is clear.
  const left = leftEdge.toggleAttribute('data-show', navOffset > 10);
  const right = rightEdge.toggleAttribute('data-show', navLimit - navOffset > 10);
  navWindow.style.setProperty('--left', left ? '0px' : '36px');
  navWindow.style.setProperty('--right', right ? '0px' : '36px');
}
function revealTab(tab, smooth = true) {
  const center = tab.offsetLeft + tab.offsetWidth / 2;
  moveTabs(Math.round(center - navWindow.clientWidth / 2), smooth);
}
new ResizeObserver(() => {
  const limit = navTrack.clientWidth - navWindow.clientWidth;
  if (navLimit === limit) return;
  navLimit = limit;
  navWindow.toggleAttribute('data-overflow', limit > 0);
  revealTab($('nav [aria-selected=true]'), false);
}).observe(navWindow);
function pageTabs(direction) {
  // Stop in the middle if the center label would otherwise be cropped at both ends.
  const middle = Math.round(navLimit / 2);
  const step = navWindow.clientWidth < tabs[1].offsetLeft + tabs[1].offsetWidth + 32 &&
    (middle - navOffset) * direction > 0;
  moveTabs(step ? middle : direction > 0 ? navLimit : 0);
}
leftEdge.onclick = () => pageTabs(-1);
rightEdge.onclick = () => pageTabs(1);
nav.onwheel = (event) => {
  if (!navLimit || event.ctrlKey) return;
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
  event.preventDefault();
  // Accumulate against the destination, even if the previous glide is still in flight.
  if (event.deltaMode || Math.abs(delta) >= 50) pageTabs(Math.sign(delta));
  else moveTabs(navOffset + delta);
};
nav.onkeydown = (event) => {
  const index = tabs.indexOf(event.target);
  if (index < 0) return;
  const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  tabs[(next + tabs.length) % tabs.length].focus({ preventScroll: true });
};
tabs.forEach((tab) => tab.addEventListener('focus', () => {
  if (navLimit && tab.matches(':focus-visible')) revealTab(tab);
}));
tabs.forEach(
  (tab) =>
    (tab.onclick = () => {
      if (navLimit) revealTab(tab);
      if (tab.getAttribute('aria-selected') === 'true') return;
      interactiveFrames(580);
      tabs.forEach((item) => item.setAttribute('aria-selected', item === tab));
      setVolumePopup(false);
      for (const view of $$('.view')) {
        const selected = view.id === tab.dataset.view;
        view.classList.toggle('active', selected);
        view.setAttribute('aria-hidden', !selected);
      }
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
function layoutFrames(item, first, last, compact) {
  const art = item === artwork;
  const line = item.matches('.track > *');
  const rail = item.matches('.painted-slider');
  const scale = art ? first.width / last.width : line ? first.fontSize / last.fontSize : 1;
  // In a shallow window the stacked cover can be the smaller one. Grow it
  // only after it has cleared the title, and do the reverse on the way back.
  const shrinkAcross = art && (compact ? first.width >= last.width : first.width <= last.width);
  return Array.from({ length: 33 }, (_, index) => {
    const step = index / 32;
    const across = compact ? (1 - step) ** 3 : 1 - step ** 3;
    const vertical = compact ? 1 - step ** 4 : (1 - step) ** 4;
    // Pace the whole group by distance travelled on both axes, including the bend.
    const offset = (1 - across) * 0.58 + (1 - vertical) * 0.42;
    const bend = Math.sin(Math.PI * step) ** 2;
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
  const firstBounds = transitionItems.map(layoutBounds);
  coverAnimations.forEach((animation) => animation.cancel());
  const compact = !player.classList.contains('compact');
  setCompact(compact);
  if (reduceMotion.matches) {
    artwork.removeAttribute('data-moving');
    return;
  }
  artwork.setAttribute('data-moving', '');
  const duration = 440;
  interactiveFrames(duration + 20);
  const lastBounds = transitionItems.map(layoutBounds);
  coverAnimations = transitionItems.map((item, index) =>
    item.animate(layoutFrames(item, firstBounds[index], lastBounds[index], compact), {
      duration, easing: 'cubic-bezier(.3,0,.7,1)',
    }),
  );
  if (compact)
    coverAnimations.push(volumeToggle.animate([{ opacity: 0 }, { opacity: 1 }], { delay: 150, duration: 230, fill: 'backwards' }));
  coverAnimations[0].onfinish = () => artwork.removeAttribute('data-moving');
};
const sliders = [speedSlider, volumeSlider, seekSlider];
// One display clock for progress, sliders and marble. Sleep between deadlines
// instead of dispatching two callbacks per monitor refresh on high-Hz screens.
const framePeriod = 1000 / 30, interactivePeriod = 1000 / 60;
let frameId = 0,
  marbleTime = 0,
  wakeTimer = 0,
  due = 0,
  interactiveUntil = 0,
  minimized = false;
function wakeFrame() {
  if (!frameId && !wakeTimer && !minimized && !document.hidden) frameId = requestAnimationFrame(frame);
}
function interactiveFrames(ms) {
  const now = performance.now();
  const wasInteractive = now < interactiveUntil;
  interactiveUntil = now + ms;
  if (wasInteractive && (frameId || wakeTimer)) return;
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
  const onPlayer = player.classList.contains('active');
  const scrolling = onPlayer && titleScroll;
  const step = reduceMotion.matches ? 0 : Math.min(100, delta);
  marbleTime += step;
  // Measure visible panels before updating animated styles and slider geometry.
  marbles.forEach((surface) => surface.paint(time, marbleTime));
  const rippling = reflections?.paint(delta);
  if (step) {
    backgroundFrame?.(marbleTime);
    if (scrolling) titleScroll.currentTime += step * scrollRate;
  }
  const advancing = onPlayer && desktopFrame?.(time);
  sliders.forEach((slider) => slider.animate(delta));
  lastFrame = time;
  const interacting = time < interactiveUntil || sliders.some((s) => s.dragging);
  const animating = !reduceMotion.matches && (backgroundFrame || scrolling || marbles.some((s) => s.ready));
  if (interacting || advancing || rippling || animating || sliders.some((s) => s.moving)) {
    const period = interacting ? interactivePeriod : framePeriod;
    due = (due && time - due < period ? due : time) + period;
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
