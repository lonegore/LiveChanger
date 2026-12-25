// Indices are part of the portable preset format (see StereoAtmosphere).
const scenes = [
  ['Ночной путь', 'Midnight Drive', `
    <circle cx="92" cy="21" r="10"/>
    <path opacity=".3" d="M0 19h12v-8h8v23h8V23h17v15h13v6h47v-9h9V18h9v12h7V8h18v13h12v39H0Z"/>
    <path d="M25 67 72 41h15l44 26M80 43v18"/>`],
  ['Под водой', 'Underwater', `
    <path opacity=".35" d="m45 0-32 58L72 0h13L61 49l53-49"/>
    <path d="M0 12Q18 19 48 10T106 10T160 7"/>
    <circle cx="84" cy="37" r="4"/><circle cx="93" cy="23" r="2"/><circle cx="70" cy="48" r="1"/>`],
  ['Пустой ТЦ', 'Empty Mall', `
    <path opacity=".3" d="M0 0h160L94 35H66Z"/>
    <path d="M0 0l66 35v7L0 62M160 0 94 35v7l66 20M48 0l27 34h10l27-34M20 14v41m24-29v22m96-34v41m-24-29v22M0 25l65 12m95-12L94 37"/>`],
  ['За стеной', 'Next Room', `
    <path opacity=".3" d="M64 46V7h32v39l37 20H45Z"/>
    <path fill="var(--surface)" d="M64 46V7l23 6v40zM96 46V7H64"/><circle cx="81" cy="32" r="1.5"/>`],
  ['Кассета', 'Old Cassette', `
    <g transform="translate(52 14) rotate(-8 28 16)">
      <rect width="56" height="34" rx="4"/><rect x="7" y="7" width="42" height="14" rx="7"/>
      <circle cx="15" cy="14" r="3"/><circle cx="41" cy="14" r="3"/><path d="M10 34l4-8h28l4 8"/>
    </g>`],
  ['Мир грёз', 'Dreamscape', `
    <circle cx="80" cy="27" r="15"/>
    <path opacity=".5" d="M0 33q12-8 22 4 19-9 37 10 18-6 28 7 11-16 32-13 9-16 22-10 9-14 19-10v46H0"/>
    <path d="M44 16v8m-4-4h8m60-10v6m-3-3h6"/>`],
  ['Подземка', 'Underground', `
    <path d="M29 52a51 48 0 0 1 102 0M43 49a37 35 0 0 1 74 0M55 46a25 23 0 0 1 50 0M67 43a13 11 0 0 1 26 0M28 66l48-25h8l48 25M9 21l64 19m78-19L87 40"/>`],
  ['Воспоминание', 'Distant Memory', `
    <circle cx="90" cy="24" r="11"/>
    <path opacity=".38" d="M0 25 32 12 72 35 95 31 136 15 160 20V40H0Z"/>
    <path d="M0 39h160m-89 5h34m-25 5h16m-25 5h24M0 30l34-9 43 18m83-15-28-3-36 18"/>`],
];

function createAtmospheres(saved, apply, snapshot, loadPreset) {
  const sound = { enabled: false, first: 0, second: 5, blend: 0, depth: 75, color: 0, space: 0, ...saved };
  const tabs = $$('#scene-tabs button');
  const gallery = $('#scene-gallery');
  const map = $('#scene-map'), colors = $('.map-colors');
  const pad = $('#scene-pad');
  const bounds = $('.star-bounds');
  const slots = ['first', 'second'];
  let slot = 'first';

  function show(button) {
    if (button.getAttribute('aria-pressed') === 'true') return;
    hideHint();
    interactiveFrames(540);
    $('#scene-tabs').style.setProperty('--selected', tabs.indexOf(button));
    for (const tab of tabs) {
      const active = tab === button;
      tab.setAttribute('aria-pressed', active);
      document.getElementById(tab.getAttribute('aria-controls')).inert = !active;
    }
    $('.scene-mixer').inert = $('.scene-depth').inert = button === tabs[2];
  }
  for (const tab of tabs) tab.onclick = () => show(tab);
  for (const key of slots) {
    const button = $(`#scene-${key}`);
    button.innerHTML = '<span></span><b></b>';
    button.onclick = () => {
      slot = key;
      show(tabs[0]);
      paint();
    };
  }

  function control(key) {
    const input = $(`#scene-${key}`);
    input.value = sound[key];
    const slider = makeSlider(input, () => {
      sound[key] = Number(input.value);
      apply();
    });
    slider.enableWheel(input, true);
    sliders.push(slider);
    return slider;
  }
  const blend = control('blend'), depth = control('depth');
  const cards = scenes.map(([, , art], index) => {
    const button = document.createElement('button');
    button.innerHTML = `<svg viewBox="0 0 160 66" aria-hidden="true">${art}</svg>
      <span></span><b aria-hidden="true"></b>`;
    button.onclick = () => {
      const other = slot === 'first' ? 'second' : 'first';
      if (sound[other] === index) sound[other] = sound[slot];
      sound[slot] = index;
      if (sound.blend === (slot === 'first' ? 100 : 0)) blend.follow(sound.blend = 50, 280);
      apply(true);
    };
    gallery.append(button);
    return button;
  });

  function setPoint(x, y) {
    const clamp = value => Math.round(Math.max(-100, Math.min(100, value)));
    sound.color = clamp(x);
    sound.space = clamp(y);
    apply(true);
  }
  pad.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    pad.setPointerCapture(event.pointerId);
    pad.toggleAttribute('data-moving', true);
    pad.onpointermove(event);
  };
  pad.onlostpointercapture = () => pad.removeAttribute('data-moving');
  pad.onpointermove = event => {
    if (!pad.hasPointerCapture(event.pointerId)) return;
    // The full map captures drags; only the star is constrained by the labels.
    const rect = bounds.getBoundingClientRect();
    setPoint((event.clientX - rect.x) * 200 / rect.width - 100, 100 - (event.clientY - rect.y) * 200 / rect.height);
  };
  pad.ondblclick = () => {
    pad.removeAttribute('data-moving');
    setPoint(0, 0);
  };
  pad.onkeydown = event => {
    const directions = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
    const direction = directions[event.key];
    if (!direction) return;
    event.preventDefault();
    const step = event.shiftKey ? 1 : 5;
    setPoint(sound.color + direction[0] * step, sound.space + direction[1] * step);
  };

  // Use the same capped clock as the marble instead of waking the compositor
  // on every display refresh for eight independent animations.
  const illustrations = cards.map(card => card.querySelector('svg'));
  const view = $('#effects'), panel = $('#atmosphere-panel');
  paintAtmospheres = time => {
    if (!view.classList.contains('active') || !panel.classList.contains('active')) return;
    if (!map.inert) {
      const phase = time * Math.PI / 12000;
      colors.style.transform = `translate(${3 * Math.sin(phase)}%, ${3.5 * Math.cos(phase * 1.5)}%)`;
    }
    if (gallery.inert) return !map.inert;
    illustrations.forEach((art, i) => {
      const progress = (1 + Math.sin(time * Math.PI / 9000 + i * 2.4)) / 2;
      art.style.transform = `scale(${1.015 + progress * .095}) translateY(${progress * 2}%)`;
    });
    return true;
  };
  let lastPaint;
  function paint() {
    const state = [language.value, slot, sound.first, sound.second, sound.blend, sound.depth, sound.color, sound.space];
    if (lastPaint && state.every((v, i) => v === lastPaint[i])) return;
    lastPaint = state;
    const names = scenes.map(([ru, en]) => bilingual(ru, en));
    cards.forEach((card, i) => {
      card.querySelector('span').textContent = names[i];
      card.querySelector('b').textContent = i === sound.first ? 'A' : i === sound.second ? 'B' : '';
      card.setAttribute('aria-pressed', i === sound[slot]);
    });
    for (const key of slots) {
      const button = $(`#scene-${key}`);
      button.setAttribute('aria-pressed', key === slot);
      button.firstChild.textContent = `${key === 'first' ? 'A' : 'B'} · ${names[sound[key]]}`;
      button.lastChild.textContent = `${key === 'first' ? 100 - sound.blend : sound.blend}%`;
    }
    $('output[for=scene-depth]').value = `${sound.depth}%`;
    pad.style.setProperty('--x', `${50 + sound.color / 2}%`);
    pad.style.setProperty('--y', `${50 - sound.space / 2}%`);
    pad.setAttribute('aria-label', bilingual(`Яркость ${sound.color}, пространство ${sound.space}`,
      `Brightness ${sound.color}, space ${sound.space}`));
  }
  function load(values) {
    Object.assign(sound, values);
    blend.follow(sound.blend, 280);
    depth.follow(sound.depth, 280);
  }
  setupSoundLibrary(snapshot, loadPreset);
  return { sound, toggle: $('#atmosphere-toggle'), paint, load };
}

function setupSoundLibrary(snapshot, loadPreset) {
  const presets = window.savedSoundPresets ?? [];
  const input = $('#sound-name'), form = $('#sound-save');
  const list = $('#sound-list'), info = $('#sound-info');
  let editing = null, pending = null;
  function current() {
    const effects = structuredClone(snapshot());
    effects.vst.slots = effects.vst.slots.map(copyVstSlot);
    effects.bypassed = false;
    return { effects };
  }
  function clearEdit() {
    editing = pending = null;
    input.value = '';
  }
  function save(removedRow) {
    desktopCommand?.('soundPresets', presets);
    clearEdit();
    if (!removedRow || reduceMotion.matches) {
      render();
      return;
    }
    // Persist immediately. Only the outgoing row stays until its space closes.
    removedRow.inert = true;
    removedRow.style.overflow = 'hidden';
    const height = `${removedRow.getBoundingClientRect().height}px`;
    const paddingBlock = getComputedStyle(removedRow).paddingBlock;
    const collapse = uiAnimate(removedRow, [
      { height, paddingBlock, opacity: 1 },
      { opacity: 0, offset: .4 },
      { height: '0px', paddingBlock: '0px', opacity: 0 },
    ], { duration: 300, easing: 'cubic-bezier(.33,0,.24,1)' });
    collapse.onfinish = () => {
      if (!removedRow.isConnected) return;
      removedRow.remove();
      if (!list.childElementCount) render();
    };
  }
  // Keep the caret in the empty field while the save button is held down.
  form.querySelector('button').onmousedown = event => {
    if (event.button === 0 && document.activeElement === input && !input.value.trim()) event.preventDefault();
  };
  form.onsubmit = event => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) {
      input.focus();
      pulse(input, 320);
      return;
    }
    if (presets.some(p => p !== editing && p.name.toLowerCase() === name.toLowerCase())) {
      info.textContent = bilingual('Такое название уже есть.', 'This name is already in use.');
      return;
    }
    if (editing) editing.name = name;
    else {
      if (presets.length >= 48) {
        info.textContent = bilingual('Можно сохранить до 48 пресетов.', 'You can save up to 48 presets.');
        return;
      }
      presets.unshift({ name, ...current() });
      list.scrollTop = 0;
    }
    save();
  };
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
    if (!editing && !pending && event.target !== input) return;
    if (list.closest('[inert], [aria-hidden=true]')) return;
    event.preventDefault();
    clearEdit();
    render();
  });
  function render() {
    input.placeholder = bilingual('Название пресета', 'Preset name');
    info.textContent = editing ? bilingual('Esc — отменить переименование.', 'Esc to cancel renaming.')
      : bilingual('Сохраняются настройки всех эффектов.', 'Saves settings for all effects.');
    list.replaceChildren();
    if (!presets.length) list.textContent = bilingual('Здесь появятся ваши пресеты', 'Your presets will appear here');
    for (const preset of presets) {
      const row = document.createElement('div');
      list.append(row);
      function action(label, click) {
        const button = document.createElement('button');
        button.textContent = label;
        button.onclick = click;
        row.append(button);
        return button;
      }
      action(preset.name, () => {
        loadPreset(preset);
        clearEdit();
        render();
        info.textContent = bilingual('Применён: ', 'Applied: ') + preset.name;
      });
      if (pending?.preset === preset) {
        const remove = pending.remove;
        action(remove ? bilingual('Да, удалить', 'Yes, delete') : bilingual('Заменить звук', 'Replace sound'), () => {
          if (remove) presets.splice(presets.indexOf(preset), 1);
          else Object.assign(preset, current());
          save(remove ? row : null);
        });
        action(bilingual('Отмена', 'Cancel'), () => { pending = null; render(); });
        continue;
      }
      action(bilingual('Переименовать', 'Rename'), () => {
        clearEdit();
        editing = preset;
        input.value = preset.name;
        input.select();
        render();
      });
      const confirm = remove => {
        clearEdit();
        pending = { preset, remove };
        render();
      };
      action(bilingual('Обновить', 'Update'), () => confirm(false))
        .setAttribute('aria-describedby', 'sound-update-help');
      action(bilingual('Удалить', 'Delete'), () => confirm(true));
    }
  }
  language.addEventListener('change', () => { clearEdit(); render(); });
  render();
}
