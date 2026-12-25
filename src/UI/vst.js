function vstCommand(command, args) {
  desktopCommand?.('vst', { command, ...args });
}

function copyVstSlot(slot) {
  const id = crypto.randomUUID();
  vstCommand('copy', { id: slot.id, to: id });
  return { ...slot, id };
}

function createVst(saved, apply) {
  const sound = saved ?? { enabled: false, slots: [] };
  const toggle = $('#vst-toggle'), chain = $('#vst-chain'), menu = $('#vst-menu');
  const dialog = $('#vst-dialog'), list = $('#vst-list'), search = $('#vst-search');
  const stars = $('#vst-stars'), scan = $('#vst-scan'), retry = $('#vst-retry');
  const bars = $$('#vst-levels b'), summary = $('#vst-summary');
  const t = bilingual;
  const paths = $('#vst-paths'), defaults = $('#vst-defaults'), switchView = $('#vst-folders');
  const expanded = new Set();
  const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  let catalog = { plugins: [], folders: [] }, scanning = null;
  let status = {}, fallback = false, folders = false, favorite = false, drag, signature;
  const plugin = slot => catalog.plugins.find(item => item.key === slot.key);
  const node = (tag, text, cls) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  };
  function button(label, fn, title = label) {
    const b = node('button', label);
    b.title = title;
    b.setAttribute('aria-label', title);
    b.onclick = fn;
    return b;
  }
  function refresh() {
    const busy = scanning != null;
    const count = sound.slots.length;
    const time = ((status.latency || 0) / 48).toFixed(1);
    const broken = status.blocked || status.failed?.length || status.missing?.length;
    const text = status.blocked ? t('Сбой VST3 · Цепочка отключена', 'VST3 failed · Chain bypassed')
      : busy ? t('Поиск · ', 'Scanning · ') + scanning
      : fallback ? t('VST3 недоступны при выводе через сайт', 'VST3 unavailable with website output')
      : `${t('Активно', 'Active')}: ${status.active || 0} / ${count}  ·  ${t('Задержка', 'Latency')}: ${t(time.replace('.', ','), time)} ${t('мс', 'ms')}`;
    if (summary.textContent !== text) summary.textContent = text;
    retry.hidden = !broken;
    $('#vst-add').disabled = count >= 16;
    $('#vst-add').title = count >= 16 ? t('До 16 плагинов', 'Up to 16 plug-ins') : '';
    if ($('#effects.active #vst-panel.active')) {
      [status.input, status.output].forEach((peak, i) => {
        const level = Math.max(0, Math.min(1, 1 + Math.log10(peak || .001) / 3));
        bars[i].style.transform = `scaleX(${level})`;
      });
    }
  }
  function changed() {
    draw();
    apply();
  }
  function add(item) {
    if (sound.slots.length >= 16) return;
    sound.slots.push({ id: crypto.randomUUID(), name: item.name, key: item.key, enabled: true, unloaded: false });
    sound.enabled = true;
    if (dialog.open) dialog.close();
    changed();
    chain.scrollTop = chain.scrollHeight;
  }
  function reorder(from, to) {
    if (from === to || to < 0 || to >= sound.slots.length) return;
    const rows = [...chain.children], positions = rows.map(r => r.offsetTop);
    sound.slots.splice(to, 0, sound.slots.splice(from, 1)[0]);
    // Keep the captured grip attached while moving its neighbours.
    if (to > from) {
      for (let i = from + 1; i <= to; i++) chain.insertBefore(rows[i], rows[from]);
    } else {
      for (let i = from - 1; i >= to; i--) chain.insertBefore(rows[i], rows[from].nextSibling);
    }
    if (!reduceMotion.matches) rows.forEach((row, i) => {
      if (row === drag?.row) return;
      const dy = positions[i] - row.offsetTop;
      if (dy) uiAnimate(row, [{ translate: `0 ${dy}px` }, { translate: '0 0' }], { duration: 190, easing: 'ease-out' });
    });
    apply();
  }
  function handleDrag(grip, row, slot) {
    let settling;
    grip.onkeydown = e => {
      if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const index = sound.slots.indexOf(slot);
      reorder(index, index + (e.key === 'ArrowUp' ? -1 : 1));
      grip.focus();
    };
    grip.onpointerdown = e => {
      if (e.button !== 0 || drag) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const top = row.getBoundingClientRect().top;
      settling?.cancel();
      const offset = top - row.getBoundingClientRect().top;
      row.style.transform = `translateY(${offset}px)`;
      drag = { row, id: e.pointerId, offset: e.clientY - top };
      row.classList.add('vst-drag');
    };
    grip.onpointermove = e => {
      if (drag?.row !== row || drag.id !== e.pointerId) return;
      const r = chain.getBoundingClientRect();
      if (e.clientY < r.top + 16) chain.scrollTop -= 12;
      if (e.clientY > r.bottom - 16) chain.scrollTop += 12;
      const index = sound.slots.indexOf(slot);
      const height = row.getBoundingClientRect().height;
      const y = Math.max(0, Math.min(r.height - height, e.clientY - drag.offset - r.top)) + chain.scrollTop;
      const step = Math.round(y / height);
      reorder(index, Math.max(0, Math.min(sound.slots.length - 1, step)));
      row.style.transform = `translateY(${y - sound.slots.indexOf(slot) * height}px)`;
    };
    grip.onlostpointercapture = () => {
      if (drag?.row !== row) return;
      const { redraw } = drag;
      const from = row.style.transform;
      drag = null;
      row.classList.remove('vst-drag');
      row.style.transform = '';
      if (reduceMotion.matches) {
        if (redraw) draw();
        return;
      }
      settling = uiAnimate(row, [{ transform: from, zIndex: 1 }, { transform: 'translateY(0)', zIndex: 1 }],
        { duration: 340, easing: 'cubic-bezier(.22,.74,.24,1)' });
      if (redraw) settling.onfinish = settling.oncancel = draw;
    };
  }
  function actions(slot, anchor, e) {
    e?.preventDefault();
    const index = sound.slots.indexOf(slot), id = slot.id;
    menu.replaceChildren();
    const action = (label, run) => menu.append(button(label, () => { menu.hidePopover(); run(); }));
    if (!slot.unloaded && !status.blocked && !status.missing?.includes(id) && !status.failed?.includes(id)) {
      action(t('Открыть редактор', 'Open editor'), () => vstCommand('editor', { id }));
      action(t('Параметры', 'Parameters'), () => vstCommand('params', { id }));
    }
    if (sound.slots.length < 16) action(t('Дублировать', 'Duplicate'), () => {
      sound.slots.splice(index + 1, 0, copyVstSlot(slot));
      changed();
    });
    action(slot.unloaded ? t('Загрузить', 'Load') : t('Выгрузить из памяти', 'Unload from memory'), () => {
      slot.unloaded = !slot.unloaded;
      changed();
    });
    if (plugin(slot)) action(t('Показать в папке', 'Show in folder'), () => vstCommand('show', { id: slot.key }));
    action(t('Удалить из цепочки', 'Remove from chain'), () => {
      sound.slots.splice(index, 1);
      if (!sound.slots.length) sound.enabled = false;
      changed();
    });
    menu.showPopover();
    const rect = anchor.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(e?.clientX ?? rect.left, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(e?.clientY ?? rect.bottom, innerHeight - menu.offsetHeight - 8))}px`;
  }
  function draw() {
    refresh();
    if (drag) { drag.redraw = true; return; }
    chain.replaceChildren();
    if (!sound.slots.length) {
      const empty = node('div', '', 'vst-empty');
      empty.append(node('strong', t('Перетащите сюда .vst3', 'Drop a .vst3 here')),
        node('span', t('Или добавьте эффект из библиотеки · Windows x64, стерео', 'Or add an effect from the library · Windows x64, stereo')));
      chain.append(empty);
    }
    for (const slot of sound.slots) {
      const row = node('div', '', 'vst-row'), id = slot.id;
      const grip = button('⠿', null, t('Перетащить или переместить стрелками ↑ ↓', 'Drag or use ↑ ↓ to reorder'));
      grip.className = 'vst-grip';
      handleDrag(grip, row, slot);
      const power = button('', () => { slot.enabled = !slot.enabled; changed(); }, slot.name);
      power.setAttribute('role', 'switch');
      power.setAttribute('aria-checked', slot.enabled && !slot.unloaded);
      power.disabled = slot.unloaded;
      const label = node('div', '', 'vst-label');
      const problem = status.missing?.includes(id) ? t('Не найден', 'Missing') :
        status.failed?.includes(id) ? t('Ошибка загрузки', 'Load error') : '';
      const warning = status.unsaved?.includes(id) ? t('Настройки не сохранены', 'Settings not saved') : '';
      const subtitle = slot.unloaded ? t('Выгружен', 'Unloaded') : problem || warning || plugin(slot)?.vendor || 'VST3';
      label.append(node('strong', slot.name), node('small', subtitle));
      label.title = plugin(slot)?.path || slot.name;
      const edit = button(slot.unloaded ? t('Загрузить', 'Load') : t('Редактор', 'Editor'), () => {
        if (slot.unloaded) { slot.unloaded = false; changed(); }
        else vstCommand('editor', { id });
      });
      edit.className = 'action';
      edit.disabled = !slot.unloaded && (status.blocked || !!problem);
      if (edit.disabled) edit.title = problem || t('Нажмите «Повторить»', 'Click Retry');
      const more = button('•••', () => actions(slot, more), t('Действия', 'Actions'));
      row.ondblclick = e => { if (!e.target.closest('button')) edit.click(); };
      row.oncontextmenu = e => actions(slot, more, e);
      row.append(grip, power, label, edit, more);
      chain.append(row);
    }
  }
  function scanStatus() {
    const note = $('#vst-note');
    note.textContent = scanning != null ? t('Сканирование: ', 'Scanning: ') + scanning :
      catalog.skipped ? t('Пропущено: ', 'Skipped: ') + catalog.skipped + t(' · Нужны эффекты VST3 x64', ' · VST3 x64 effects required') :
      catalog.found === 0 ? t('В этих папках нет эффектов VST3 x64.', 'No VST3 x64 effects found in these folders.') :
      t('Сканируйте только плагины из проверенных источников.', 'Only scan plug-ins from sources you trust.');
    note.title = note.textContent;
  }
  function pluginRow(item, busy) {
    const row = node('div', '', 'vst-bar');
    const star = button(item.favorite ? '★' : '☆', () => vstCommand('star', { id: item.key }),
      `${t('Избранное', 'Favorite')}: ${item.name}`);
    star.setAttribute('aria-pressed', item.favorite);
    star.disabled = busy;
    const title = `${t('Добавить', 'Add')}: ${item.name}`;
    const entry = button('', () => add(item), title);
    entry.title = item.path;
    entry.className = 'vst-label';
    entry.append(node('span', item.name));
    row.append(star, entry, button('+', () => add(item), title));
    return row;
  }
  function showPlugins(busy) {
    const query = search.value.trim().toLowerCase();
    const groups = new Map();
    for (const item of catalog.plugins) {
      if (favorite && !item.favorite) continue;
      const vendor = item.vendor.trim() || t('Без разработчика', 'Unknown developer');
      const key = vendor.toLowerCase();
      if (query && !`${item.name.toLowerCase()} ${key}`.includes(query)) continue;
      if (!groups.has(key)) groups.set(key, { key, vendor, items: [] });
      groups.get(key).items.push(item);
    }
    for (const { key, vendor, items } of [...groups.values()].sort((a, b) => names.compare(a.vendor, b.vendor))) {
      const group = node('div', '', 'vst-group');
      const heading = node('button', '', 'vst-maker');
      heading.append(node('span', vendor), node('small', String(items.length)));
      const panel = node('div', '', 'vst-plugins'), rows = node('div');
      panel.append(rows);
      function disclose(open) {
        heading.setAttribute('aria-expanded', open);
        panel.inert = !open;
        if (open && !rows.childElementCount) {
          items.sort((a, b) => names.compare(a.name, b.name));
          for (const item of items) rows.append(pluginRow(item, busy));
        }
      }
      disclose(!!query || favorite || groups.size === 1 || expanded.has(key));
      heading.onclick = () => {
        const open = panel.inert;
        if (!query && !favorite) {
          if (open) expanded.add(key);
          else expanded.delete(key);
        }
        disclose(open);
      };
      group.append(heading, panel);
      list.append(group);
    }
    if (!groups.size) list.append(node('div', t('Совпадений нет', 'No matches'), 'vst-empty'));
  }
  function showLibrary() {
    $('#vst-title').textContent = t('Библиотека VST3', 'VST3 library');
    $('#vst-tools').hidden = false;
    $('#vst-search-bar').hidden = folders;
    paths.hidden = !folders;
    switchView.hidden = !catalog.plugins.length;
    switchView.textContent = folders ? t('Плагины', 'Plug-ins') : t('Папки', 'Folders');
    search.placeholder = t('Название или разработчик', 'Name or developer');
    search.setAttribute('aria-label', search.placeholder);
    stars.setAttribute('aria-pressed', favorite);
    const busy = scanning != null;
    scan.querySelector('span').textContent = busy ? t('Отменить', 'Cancel') : t('Сканировать', 'Scan');
    scan.disabled = !busy && !catalog.folders.length;
    scan.title = scan.disabled ? t('Добавьте папку для поиска', 'Add a folder to scan') : '';
    defaults.disabled = busy || !catalog.canRestore;
    $('#vst-open').disabled = $('#vst-folder').disabled = busy;
    scanStatus();
    list.replaceChildren();
    if (folders) {
      for (const folder of catalog.folders) {
        const row = $('#vst-path').content.firstElementChild.cloneNode(true);
        const label = row.querySelector('span'), remove = row.querySelector('button');
        label.title = label.textContent = folder;
        remove.title = t('Убрать из списка', 'Remove from list');
        remove.setAttribute('aria-label', `${remove.title}: ${folder}`);
        remove.disabled = busy;
        remove.onclick = () => vstCommand('forget', { folder });
        list.append(row);
      }
      if (!catalog.folders.length) list.append(node('div', t('Добавьте папку или верните стандартные', 'Add a folder or restore defaults'), 'vst-empty'));
      return;
    }
    showPlugins(busy);
  }
  function openLibrary() {
    search.value = '';
    favorite = false;
    folders = !catalog.plugins.length;
    showLibrary();
    dialog.showModal();
    list.scrollTop = 0;
    if (!folders) search.focus();
  }
  function parameters({ id, fields }) {
    const slot = sound.slots.find(s => s.id === id);
    if (!slot) return;
    $('#vst-title').textContent = slot.name;
    $('#vst-tools').hidden = $('#vst-search-bar').hidden = paths.hidden = switchView.hidden = true;
    list.replaceChildren();
    for (let i = 0; i + 3 < fields.length; i += 4) {
      const parameter = Number(fields[i]), steps = Number(fields[i+2]);
      const label = node('label', '', 'vst-param'), range = node('input'), output = node('output');
      range.type = 'range';
      range.min = 0;
      range.max = steps || 10000;
      range.step = 1;
      range.value = Math.round(Number(fields[i+3]) * range.max);
      const paint = () => { output.value = `${+(range.value * 100 / range.max).toFixed(2)}%`; };
      paint();
      range.oninput = () => {
        paint();
        vstCommand('set', { id, parameter, amount: range.value / range.max });
      };
      label.append(node('span', fields[i+1]), range, output);
      list.append(label);
    }
    if (!fields.length) list.textContent = t('Нет доступных параметров', 'No editable parameters');
    dialog.showModal();
  }
  $('#vst-add').onclick = openLibrary;
  $('#vst-close').onclick = () => dialog.close();
  if (!('closedBy' in dialog)) {
    let pressedOutside = false;
    const outside = e => {
      if (e.target !== dialog) return false;
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom;
    };
    dialog.onpointerdown = e => { pressedOutside = e.button === 0 && outside(e); };
    dialog.onclick = e => { if (pressedOutside && outside(e)) dialog.close(); };
  }
  dialog.onclose = async () => {
    await Promise.allSettled(dialog.getAnimations().map(a => a.finished));
    if (!dialog.open) list.replaceChildren();
  };
  switchView.onclick = () => { folders = !folders; showLibrary(); list.scrollTop = 0; };
  defaults.onclick = () => vstCommand('defaults');
  $('#vst-folder').onclick = () => {
    if (!folders) switchView.click();
    vstCommand('folder');
  };
  $('#vst-open').onclick = () => vstCommand('open');
  scan.onclick = () => vstCommand(scanning == null ? 'scan' : 'cancel');
  retry.onclick = () => vstCommand('retry');
  const filter = () => { showLibrary(); list.scrollTop = 0; };
  search.oninput = filter;
  stars.onclick = () => { favorite = !favorite; filter(); };
  language.addEventListener('change', draw);
  for (const type of ['dragover', 'drop']) window.addEventListener(type, event => {
    if (!$('#effects.active #vst-panel.active') || !event.dataTransfer.types.includes('Files') ||
        (!event.target.closest('#vst-panel') && !event.target.closest('#vst-dialog'))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    event.dataTransfer.dropEffect = 'copy';
    if (type !== 'drop') return;
    const files = [...event.dataTransfer.files].filter(f => /\.vst3$/i.test(f.name));
    if (files.length) window.chrome.webview.postMessageWithAdditionalObjects({ action: 'vstDrop' }, files);
  }, true);
  window.chrome?.webview?.addEventListener('message', ({ data }) => {
    if (data.type === 'vstParams') parameters(data);
    if (data.type === 'vstScan' || data.type === 'vstLibrary') {
      const progress = scanning != null && data.type === 'vstScan';
      scanning = data.type === 'vstScan' ? data.path : null;
      if (progress) return scanStatus();
      if (scanning == null) {
        catalog = data;
        if (data.added?.length === 1) add(catalog.plugins.find(p => p.key === data.added[0]));
        else if (data.added?.length || data.found > 0) {
          folders = favorite = false;
          search.value = '';
          list.scrollTop = 0;
          if (!dialog.open && data.added?.length) openLibrary();
        } else if (data.skipped && !dialog.open) openLibrary();
        draw();
      }
      if (dialog.open && !$('#vst-tools').hidden) showLibrary();
    }
    if (data.type === 'state' && data.audio.vst) {
      const previous = status, wasFallback = fallback;
      status = data.audio.vst;
      fallback = data.audio.directMusic && !data.audio.capturing;
      const key = JSON.stringify([status.blocked, status.missing, status.failed, status.unsaved]);
      if (signature !== key) { signature = key; draw(); }
      else if (fallback !== wasFallback || previous.active !== status.active ||
               previous.latency !== status.latency || $('#effects.active #vst-panel.active')) refresh();
    }
  });
  draw();
  return { sound, toggle, load(values) {
    sound.enabled = values?.enabled ?? false;
    sound.slots = (values?.slots ?? []).map(copyVstSlot);
    draw();
  }};
}
