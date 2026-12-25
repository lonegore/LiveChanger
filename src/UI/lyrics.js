// Untimed text must not be spread over the duration of a song. Keep explicit
// gaps (including instrumental breaks) and repeated chorus timestamps.
function timedLyrics(source, duration = 0) {
  const offset = Number(source.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1] || 0);
  const lines = [];
  for (const row of source.split(/\r?\n/)) {
    const stamps = [...row.matchAll(/\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    const last = stamps.at(-1);
    const raw = row.slice(last.index + last[0].length).trim();
    if (raw.length > 2000 || stamps.length + lines.length > 2000) return [];
    const tags = [...raw.matchAll(/<(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?>/g)];
    let text = raw, words;
    if (tags.length && !tags[0].index && stamps.length === 1) {
      text = '';
      words = [];
      for (let i = 0; i < tags.length; i++) {
        const tag = tags[i], next = tags[i + 1];
        const start = Math.round((tag[1] * 60 + Number(tag[2]) + Number(`0.${tag[3] || 0}`)) * 1000) - offset;
        if (words.length) words.at(-1).end = start;
        const piece = raw.slice(tag.index + tag[0].length, next?.index);
        text += piece;
        if (piece.trim()) words.push({ to: text.trimEnd().length, start });
      }
      text = text.trimEnd();
    }
    for (const [, min, sec, fraction] of stamps) {
      const time = min * 60 + Number(sec) + Number(`0.${fraction || 0}`) - offset / 1000;
      lines.push({ time, text, words });
    }
  }
  lines.sort((a, b) => a.time - b.time);
  for (let i = 0; i < lines.length; i++) {
    const last = lines[i].words?.at(-1);
    if (last && last.end == null) last.end = (lines[i + 1]?.time ?? duration) * 1000;
  }
  return lines.some(line => line.text) ? lines : [];
}

// Measure only the active line. The gradient travels through the spaces
// between words too, so it never jumps forward at a timestamp.
function lyricSweep(node, line) {
  const { words, text } = line;
  if (!words?.length || words.at(-1)?.to !== text.length || reduceMotion.matches) return;
  const target = node.querySelector('.liquid-lyric') || node;
  const range = document.createRange(), bounds = node.getBoundingClientRect();
  const parts = [];
  let cursor = 0, last = -Infinity;
  for (const { to, start, end } of words) {
    if (!Number.isInteger(to) || to <= cursor || to > text.length || !Number.isFinite(start) ||
        !Number.isFinite(end) || start < last || end <= start) return;
    while (cursor < to && /\s/.test(text[cursor])) cursor++;
    range.setStart(target.firstChild, cursor);
    range.setEnd(target.firstChild, to);
    const boxes = [...range.getClientRects()].filter(r => r.width > 0);
    const width = boxes.reduce((sum, r) => sum + r.width, 0);
    let from = start;
    for (const r of boxes) {
      const until = from + (end - start) * r.width / width;
      parts.push({ from, until, x: r.left - bounds.left, y: (r.top + r.bottom) / 2 - bounds.top, width: r.width });
      from = until;
    }
    last = end;
    cursor = to;
  }
  if (!parts.length) return;
  const style = getComputedStyle(node);
  const fade = parseFloat(style.fontSize) * Number(style.getPropertyValue('--sung-fade'));
  let band = { top: 0, bottom: bounds.height };
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i], before = parts[i - 1], after = parts[i + 1];
    const wraps = after && after.y - p.y > fade / 2;
    p.band = band;
    p.left = before?.band === band ? before.right : p.x - fade;
    p.right = after && !wraps ? (p.x + p.width + after.x) / 2 : p.x + p.width + fade;
    if (wraps) {
      band.bottom = Math.round((p.y + after.y) / 2);
      band = { top: band.bottom, bottom: bounds.height };
    }
  }
  node.dataset.sung = '';
  let index = 0, previous, row;
  return ms => {
    while (index && parts[index].from > ms) index--;
    while (index + 1 < parts.length && parts[index + 1].from <= ms) index++;
    const { from, until, left, right, band: { top, bottom } } = parts[index];
    const progress = Math.min(1, Math.max(0, (ms - from) / (until - from)));
    if (row !== top) {
      row = top;
      node.style.setProperty('--sung-top', `${top}px`);
      node.style.setProperty('--sung-height', `${bottom - top}px`);
    }
    const edge = (left + (right - left) * progress).toFixed(2) + 'px';
    if (edge !== previous) node.style.setProperty('--sung', previous = edge);
  };
}

// Music sometimes supplies just the highlighted row. Anchor the drag preview
// there; never use the estimate for playback, line clicks or a seek command.
function previewLyricRow(seconds, duration, count, { position, row }) {
  const start = Math.max(0, row);
  if (seconds < position) return Math.floor(start * seconds / position);
  if (position >= duration) return start;
  return Math.min(count - 1, start + Math.floor((count - start) * (seconds - position) / (duration - position)));
}

function connectLyrics(send) {
  const button = $('#lyrics-button'), pane = $('#lyrics'), stack = $('.lyric-lines');
  const options = $('#lyrics-options'), layoutSwitch = $('#lyrics-auto-layout');
  const message = pane.querySelector('p');
  const labels = {
    preview: ['Для текста песни открой полную версию в Яндекс Музыке.', 'Play the full track in Yandex Music to see lyrics.'],
    missing: ['Синхронный текст недоступен', 'Synced lyrics unavailable'],
    reading: ['Загружаем текст…', 'Loading lyrics…'],
    waiting: ['Выбери трек', 'Choose a track'],
    offline: ['LRCLIB временно недоступен', 'LRCLIB temporarily unavailable'],
    save: ['Не удалось сохранить выбор', 'Could not save your choice'],
    invalid: ['Нужен файл .lrc в UTF-8 с метками времени (до 100 000 символов).', 'Choose a UTF-8 .lrc file with timestamps (up to 100,000 characters).'],
    original: ['В настройках выбран только оригинал.', 'Original only is selected in Settings.'],
    none: ['Нет подходящих вариантов', 'No matching results'],
    permission: ['Разрешите LRCLIB или откройте .lrc через ПКМ.', 'Allow LRCLIB or open an .lrc file with right-click.'],
  };
  let preferred = appearance.lyricsEnabled === true;
  let soundCloud = appearance.soundCloudLyrics === true;
  let spotify = appearance.spotifyLyrics === true;
  let vk = appearance.vkLyrics === true;
  let windows = appearance.windowsLyrics === true;
  const sources = {};
  for (const key of ['yandex', 'spotify', 'soundcloud', 'vk', 'windows']) {
    const previous = key === 'vk' ? vk : key === 'soundcloud' && soundCloud;
    sources[key] = { source: 'auto', online: previous, enhanced: true, plain: false, ...appearance.lyricSources?.[key] };
    // Existing Yandex permission covered only songs without an original.
    sources[key].preferWords ??= !sources[key].online;
  }
  let autoLayout = appearance.lyricsAutoLayout !== false;
  layoutSwitch.setAttribute('aria-checked', autoLayout);
  let enabled = false, media, id = 0, pending = false, lines = [], index = -2, status = '', mirroring = false;
  let retry, retried = false, unavailable = false, layoutTimer, settleAt = 0;
  let scrollPosition, resumeTimer, selectedRow;
  let siteRow = -1, preview, confirmTimer;
  let service, offset = 0, plain = false, sweep, source = '', chosen = false, cached = false, upgraded = false;

  function clearPreview() {
    clearTimeout(confirmTimer);
    confirmTimer = 0;
    preview = null;
  }
  seek.addEventListener('lostpointercapture', () => {
    if (!preview) return;
    clearPreview();
    // A seek within the same line (or a cancelled drag) sends no new highlight.
    confirmTimer = setTimeout(() => {
      confirmTimer = 0;
      highlight(siteRow);
    }, 1000);
  });

  function resume(animate = true) {
    clearTimeout(resumeTimer);
    selectedRow = undefined;
    scrollPosition = undefined;
    pane.removeAttribute('data-browsing');
    center(animate);
  }
  pane.addEventListener('wheel', event => {
    if (!enabled || !lines.length || !event.deltaY || event.ctrlKey) return;
    event.preventDefault();
    selectedRow = undefined;
    const first = stack.firstElementChild, last = stack.lastElementChild;
    if (scrollPosition == null) {
      // Start where the text actually is, even halfway through a transition.
      scrollPosition = -new DOMMatrixReadOnly(getComputedStyle(stack).transform).m42;
      pane.setAttribute('data-browsing', '');
    }
    const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? pane.clientHeight : 1;
    scrollPosition = Math.max(first.offsetHeight / 2, Math.min(last.offsetTop + last.offsetHeight / 2,
      scrollPosition + event.deltaY * unit));
    stack.style.transitionProperty = '';
    stack.style.transform = `translateY(${-scrollPosition}px)`;
    clearTimeout(resumeTimer);
    if (!plain) resumeTimer = setTimeout(resume, 3000);
  }, { passive: false });
  stack.onclick = event => {
    const node = event.target.closest('p');
    if (!node || !enabled || !id || id !== media.lyricsKey || !pane.hasAttribute('data-seekable')) return;
    const row = Number(node.dataset.row);
    if (mirroring) {
      // Wait for Music to confirm the new line instead of scrolling back to
      // the old highlight between the click and the next player update.
      if (scrollPosition != null && row !== index) {
        selectedRow = row;
        clearTimeout(resumeTimer);
        resumeTimer = setTimeout(resume, 1000);
      } else resume();
      send('seekLyric', { id, row });
      return;
    }
    const time = Math.max(0, lines[row].time + offset / 10 + .01);
    if (time >= media.duration) return;
    desktopCommand('seekLyric', { id, time });
    follow(time);
    if (scrollPosition != null) resume();
  };

  function center(animate = false) {
    if (scrollPosition != null) return;
    const node = stack.children[Math.max(0, index)];
    if (!node) return;
    const target = `translateY(${-node.offsetTop - node.offsetHeight / 2}px)`;
    if (stack.style.transform === target) return;
    stack.style.transitionProperty = animate ? '' : 'none';
    stack.style.transform = target;
  }
  let fading, fadeTimer;
  function finishFade() {
    clearTimeout(fadeTimer);
    clearSweep(fading);
    fading = undefined;
  }
  function measure() {
    finishFade();
    sweep = undefined;
    clearSweep(stack.querySelector('[data-sung]'));
    if (!plain || scrollPosition == null) resume(false);
    wakeFrame();
  }
  new ResizeObserver(measure).observe(stack);
  reduceMotion.addEventListener('change', measure);
  function clearSweep(node) {
    if (!node?.hasAttribute('data-sung')) return;
    node.removeAttribute('data-sung');
    for (const key of ['--sung', '--sung-top', '--sung-height']) node.style.removeProperty(key);
  }
  function follow(heard) {
    if (!enabled || plain || !lines.length || !player.classList.contains('active')) return;
    if (seekSlider.dragging && scrollPosition != null) resume();
    if (mirroring) {
      if (!seekSlider.dragging || !media.duration) return;
      if (!preview) {
        clearPreview();
        preview = { position: media.position, row: siteRow };
      }
      highlight(previewLyricRow(heard, media.duration, lines.length, preview));
      return;
    }
    heard -= offset / 10;
    if (index < -1 || index >= 0 && lines[index].time > heard ||
        index + 1 < lines.length && heard >= lines[index + 1].time) {
      let start = 0, end = lines.length;
      while (start < end) {
        const mid = (start + end) >> 1;
        if (lines[mid].time <= heard) start = mid + 1;
        else end = mid;
      }
      highlight(start - 1);
    }
    if (lines[index]?.words?.length && player.hasAttribute('data-lyrics')) {
      if (sweep === undefined) sweep = lyricSweep(stack.children[index], lines[index]) ?? null;
      sweep?.(heard * 1000);
      return !!sweep;
    }
  }
  function highlight(next) {
    if (index === next) return;
    // Only the first position is instant. Seeks in either direction retarget
    // the current transition, even when skipping many lines.
    const initialized = index !== -2;
    const previous = stack.children[index];
    finishFade();
    previous?.removeAttribute('aria-current');
    // Keep the last mask still while its glow fades with the outgoing line.
    if (previous?.hasAttribute('data-sung') && !reduceMotion.matches) {
      fading = previous;
      fadeTimer = setTimeout(finishFade, 250);
    } else clearSweep(previous);
    sweep = undefined;
    // Keep line measurements for seeking, but only composite the nearby blur.
    for (let i = index - 9; i <= index + 9; i++) {
      if (Math.abs(next - i) > 9) stack.children[i]?.removeAttribute('data-near');
    }
    index = next;
    for (let i = Math.max(0, index - 9); i <= index + 9 && i < lines.length; i++) {
      const row = stack.children[i], state = i < index - 1 ? 'past' : '';
      if (row.dataset.near !== state) row.dataset.near = state;
    }
    stack.children[index]?.setAttribute('aria-current', 'true');
    if (selectedRow === index) resume();
    else center(initialized);
  }
  function label() {
    const text = status ? bilingual(...labels[status]) : '';
    const hint = status === 'reading' || !autoLayout ? text : '';
    message.toggleAttribute('data-loading', status === 'reading');
    if (message.textContent !== hint) message.textContent = hint;
    if (text) button.dataset.lyricStatus = status === 'missing' ? `${text}.` : text;
    else delete button.dataset.lyricStatus;
  }
  // In auto layout keep an existing column during the handoff between songs.
  function showColumn(show, immediate = false) {
    clearTimeout(layoutTimer);
    if (player.hasAttribute('data-lyrics') === show) return;
    // Measure stability from the track change, not from the network reply.
    // A skip cancels either direction, including brief gaps in metadata.
    const wait = settleAt - performance.now();
    if (!immediate && wait > 0) {
      layoutTimer = setTimeout(() => showColumn(show, true), wait);
      return;
    }
    pane.inert = !show;
    changeLayout(() => player.toggleAttribute('data-lyrics', show));
  }
  function sync() {
    if (!enabled || !media) return;
    // Keep Music's lyrics panel across tab changes. A failed request can
    // be retried on return, but an active reader must not be torn down.
    if (!player.classList.contains('active')) {
      // An inspected Vibe menu without a lyrics entry is conclusive for
      // this track. Don't open it again on every trip back to Player.
      if (!unavailable && (status === 'missing' || status === 'preview' || status === 'offline')) id = 0;
      return;
    }
    const next = media.lyricsKey || 0;
    if (id !== next || (!next && !status)) {
      clearTimeout(retry);
      clearTimeout(layoutTimer);
      settleAt = id || status ? performance.now() + 850 : 0;
      retried = unavailable = false;
      if (id && !next) send('syncLyrics', -1);
      id = next;
      clearPreview();
      resume(false);
      index = -2;
      mirroring = plain = chosen = cached = upgraded = false;
      source = '';
      delete button.dataset.lyricSource;
      offset = 0;
      sweep = undefined;
      pane.removeAttribute('data-plain');
      lines = [];
      stack.replaceChildren();
      pending = !!id;
      status = pending ? 'reading' : 'waiting';
      if (!autoLayout) showColumn(true, true);
      else if (!pending) showColumn(false);
      if (pending) send('syncLyrics', id);
    }
    label();
  }
  function applyPreference() {
    const wanted = service === 'windows' ? windows : service === 'spotify' ? spotify
      : service === 'soundcloud' ? soundCloud : service === 'vk' ? vk : preferred;
    const active = wanted && !button.hidden;
    if (enabled && !active) {
      clearPreview();
      resume(false);
      clearTimeout(retry);
      send('syncLyrics', wanted ? -1 : 0);
      pending = false;
      id = 0;
      delete button.dataset.lyricSource;
      status = '';
      label();
      showColumn(false, true);
    }
    if (enabled !== active) button.setAttribute('aria-pressed', active);
    enabled = active;
    sync();
  }
  function setEnabled(on) {
    if (service === 'windows') windows = on;
    else if (service === 'spotify') spotify = on;
    else if (service === 'soundcloud') soundCloud = on;
    else if (service === 'vk') vk = on;
    else preferred = on;
    saveAppearance();
    applyPreference();
  }
  function reload() {
    id = 0;
    pending = false;
    sync();
  }
  const chooser = $('#lyric-player'), mode = $('#lyric-source'), size = $('#lyric-bytes');
  const editing = () => chooser.value === 'auto' ? service || 'yandex' : chooser.value;
  const hasOriginal = () => service === 'yandex' || service === 'spotify';
  const toggles = $$('#lyrics-settings [role=switch]');
  const command = (op, args = {}) => send('lyricCommand', { op, id: media?.lyricsKey, ...args });
  let bytes = 0;
  function settings() {
    const key = editing(), config = sources[key];
    const current = chooser.querySelector(`option[value="${service || 'yandex'}"]`);
    chooser.options[0].textContent = bilingual('Автовыбор', 'Auto-select') + ' · ' + current.textContent;
    mode.value = config.source;
    for (const toggle of toggles) {
      toggle.ariaChecked = String(config[toggle.name]);
      toggle.disabled = config.source === 'original' || toggle.name !== 'online' && !config.online;
    }
    size.textContent = bytes < 0 ? bilingual('Кэш недоступен', 'Cache unavailable') :
      bilingual('Кэш: ', 'Cache: ') + (bytes < 1048576 ? Math.ceil(bytes / 1024) + bilingual(' КБ', ' KB')
        : (bytes / 1048576).toFixed(1) + bilingual(' МБ', ' MB'));
    $('#lyric-clear').disabled = bytes <= 0;
  }
  chooser.onchange = settings;
  language.addEventListener('change', settings);
  function setOption(key, value, target = editing()) {
    sources[target][key] = value;
    settings();
    saveAppearance();
    if (service !== target) return;
    if (key !== 'preferWords') return reload();
    // Keep the current reader's rows and position until a replacement is ready.
    if (enabled && id && !chosen) {
      clearTimeout(retry);
      pending = true;
      send('syncLyrics', id);
    }
  }
  mode.onchange = () => setOption('source', mode.value);
  for (const toggle of toggles) toggle.onclick = () => setOption(toggle.name, toggle.ariaChecked !== 'true');
  $('#lyric-clear').onclick = () => command('clear');
  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) command('cache');
  }).observe(size);
  settings();

  const origin = $('#lyric-origin'), consent = $('#lyric-consent'), feedback = $('#lyric-feedback');
  const priority = $('#lyric-priority');
  const lookup = $('#lyric-lookup'), hits = $('#lyric-hits'), query = $('#lyric-query'), file = $('#lyric-file');
  function feedbackFor(key) {
    feedback.textContent = key ? bilingual(...labels[key]) : '';
  }
  function updateMenu() {
    const loaded = enabled && id === media.lyricsKey && lines.length > 0;
    const spotifyOriginal = loaded && service === 'spotify' && upgraded;
    const name = !loaded ? '' : source === 'lrclib' ? 'LRCLIB' + (cached ? bilingual(' · кэш', ' · cache') : '')
      : source === 'local' ? '.lrc' : service === 'spotify' ? 'Spotify' : bilingual('Оригинал', 'Original');
    origin.textContent = name;
    if (spotifyOriginal) origin.textContent += bilingual(' · есть Spotify', ' · Spotify available');
    button.dataset.lyricSource = name + (spotifyOriginal
      ? bilingual('\nОригинал Spotify доступен', '\nSpotify original available') : '');
    const config = sources[service];
    const adjustable = loaded && !mirroring && !plain;
    // The site can alternate between a live highlight and a timed file.
    $('#lyric-adjust').hidden = !adjustable && !(hasOriginal() && config.source === 'auto' && config.online);
    for (const step of $$('#lyric-adjust button')) step.disabled = !adjustable;
    const delay = (offset / 10).toFixed(1);
    $('#lyric-delay').textContent = adjustable ? (offset > 0 ? '+' : '') + bilingual(delay.replace('.', ',') + ' с', delay + ' s') : '—';
    $('#lyric-tools').hidden = !media.lyricsKey;
    $('#lyric-forget').hidden = !chosen || !enabled;
    priority.hidden = !hasOriginal() || config.source !== 'auto';
    priority.disabled = !config.online;
    priority.ariaChecked = String(config.preferWords);
    consent.hidden = !media.lyricsKey || config.online || config.source === 'original';
  }
  function positionMenu() {
    if (!options.matches(':popover-open')) return;
    const rect = button.getBoundingClientRect();
    const left = rect.left + (rect.width - options.offsetWidth) / 2;
    options.style.left = `${Math.max(10, Math.min(left, innerWidth - options.offsetWidth - 10))}px`;
    const top = rect.top > options.offsetHeight + 18 ? rect.top - options.offsetHeight - 8 : rect.bottom + 8;
    options.style.top = `${Math.max(10, Math.min(top, innerHeight - options.offsetHeight - 10))}px`;
  }
  new ResizeObserver(positionMenu).observe(options);
  function openMenu() {
    hideHint();
    lookup.hidden = true;
    feedbackFor('');
    updateMenu();
    options.showPopover();
    positionMenu();
    layoutSwitch.focus({ preventScroll: true });
  }
  button.onclick = () => {
    setEnabled(!enabled);
    const config = sources[service];
    if (enabled && media.lyricsKey && !config.online && config.source !== 'original' &&
        (!hasOriginal() || config.source === 'lrclib')) openMenu();
  };
  button.oncontextmenu = event => {
    event.preventDefault();
    openMenu();
  };
  priority.onclick = () => {
    setOption('preferWords', !sources[service].preferWords, service);
    updateMenu();
  };
  $('#lyric-allow').onclick = () => {
    sources[service].online = true;
    settings();
    if (enabled) { saveAppearance(); reload(); }
    else setEnabled(true);
    options.hidePopover();
  };
  for (const step of $$('#lyric-adjust button')) step.onclick = () => {
    offset = Number(step.dataset.step) ? Math.min(300, Math.max(-300, offset + Number(step.dataset.step))) : 0;
    updateMenu();
    command('offset', { offset });
    wakeFrame();
  };
  function find(search) {
    if (sources[service].source === 'original') return feedbackFor('original');
    if (!sources[service].online) return consent.querySelector('button').focus();
    hits.replaceChildren();
    lookup.hidden = false;
    feedbackFor('reading');
    command('search', { query: search });
  }
  $('#lyric-find').onclick = () => {
    query.value = [media.artist, media.title].filter(Boolean).join(' ').slice(0, 240);
    find('');
  };
  $('#lyric-form').onsubmit = event => { event.preventDefault(); find(query.value.trim()); };
  $('#lyric-forget').onclick = () => command('reset');
  function candidate(row) {
    const item = document.createElement('button'), details = document.createElement('small');
    const format = row.hasWordSync ? bilingual('Слова', 'Words') : row.hasSyncedLyrics
      ? bilingual('Строки', 'Lines') : bilingual('Без времени', 'Unsynced');
    const seconds = Math.round(row.duration);
    details.textContent = [format, `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`,
      row.albumName].filter(Boolean).join(' · ');
    item.append(`${row.artistName} — ${row.trackName}`, details);
    item.onclick = () => { feedbackFor('reading'); command('select', { selected: row.id }); };
    return item;
  }
  let fileTrack;
  async function importFile(selected, key) {
    if (!key || key !== media.lyricsKey || !selected) return;
    let text;
    if (/\.lrc$/i.test(selected.name) && selected.size <= 400000) {
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(await selected.arrayBuffer()); }
      catch { /* Report unreadable files alongside invalid timestamps. */ }
    }
    if (key !== media.lyricsKey) return;
    if (!text || text.length > 100000 || !timedLyrics(text).length) {
      openMenu();
      feedbackFor('invalid');
      return;
    }
    command('local', { text });
  }
  $('#lyric-open').onclick = () => { fileTrack = media.lyricsKey; file.value = ''; file.click(); };
  file.onchange = () => importFile(file.files[0], fileTrack);
  const canDrop = event => media?.lyricsKey && (pane.contains(event.target) || button.contains(event.target));
  window.addEventListener('dragover', event => {
    event.preventDefault();
    const valid = canDrop(event) && event.dataTransfer.types.includes('Files');
    event.dataTransfer.dropEffect = valid ? 'copy' : 'none';
    pane.toggleAttribute('data-drop', !!valid);
  });
  window.addEventListener('dragleave', event => {
    if (!event.relatedTarget) pane.removeAttribute('data-drop');
  });
  window.addEventListener('drop', event => {
    event.preventDefault();
    pane.removeAttribute('data-drop');
    if (canDrop(event)) importFile(event.dataTransfer.files[0], media.lyricsKey);
  });
  layoutSwitch.onclick = () => {
    autoLayout = !autoLayout;
    layoutSwitch.setAttribute('aria-checked', autoLayout);
    if (enabled) {
      label();
      showColumn(!autoLayout || lines.length > 0, true);
    }
    saveAppearance();
  };
  window.addEventListener('resize', () => options.hidePopover());
  let visible = player.classList.contains('active');
  function followOpenPanel() {
    // The listener may have opened Spotify's lyrics after the initial fallback.
    // Keep the existing lines visible while the site reader catches up.
    if (!visible || !enabled || pending || !id || id !== media?.lyricsKey || service !== 'spotify' ||
        !media.siteLyricsOpen || chosen || source === 'local' || sources.spotify.source === 'lrclib') return;
    if (lines.length && (source !== 'lrclib' || sources.spotify.preferWords && lines.some(line => line.words?.length))) return;
    clearTimeout(retry);
    pending = true;
    send('syncLyrics', id);
  }
  new MutationObserver(() => {
    const active = player.classList.contains('active');
    if (active === visible) return;
    visible = active;
    if (!active) {
      options.hidePopover();
      resume(false);
    }
    if (pending) send('lyricsVisible', active);
    sync();
    followOpenPanel();
  }).observe(player, { attributes: true, attributeFilter: ['class'] });
  return {
    follow,
    get preferred() { return preferred; },
    get soundCloud() { return soundCloud; },
    get spotify() { return spotify; },
    get vk() { return vk; },
    get windows() { return windows; },
    sources,
    get autoLayout() { return autoLayout; },
    update(value) {
      const next = value.service || 'windows';
      // Windows can supply the title before the duration used by the cache and LRCLIB.
      if (id && id === value.lyricsKey && !media.duration && value.duration > 0) id = 0;
      if (media?.lyricsKey !== value.lyricsKey || next !== service) {
        options.hidePopover();
        hits.replaceChildren();
      }
      if (service !== next) {
        service = next;
        settings();
      }
      const opened = value.siteLyricsOpen && !media?.siteLyricsOpen;
      media = value;
      pane.toggleAttribute('data-seekable', !plain && (mirroring ? media.canClickLyrics : media.canSeek));
      button.hidden = !media.embedded && !media.lyricsKey;
      button.toggleAttribute('data-lrclib', sources[service].online && sources[service].source !== 'original');
      if (button.hidden && options.matches(':popover-open')) options.hidePopover();
      applyPreference();
      if (opened) followOpenPanel();
    },
    handle(data) {
      if (data.type === 'lyricCache') { bytes = data.bytes; settings(); return; }
      if (!data.id || data.id !== media?.lyricsKey) return;
      if (data.type === 'lyricChoice') {
        if (id !== data.id) return;
        offset = data.offset;
        chosen = data.chosen;
        updateMenu();
      } else if (data.reload) {
        options.hidePopover();
        feedbackFor('');
        hits.replaceChildren();
        if (enabled) reload();
        else setEnabled(true);
      } else if (data.error) {
        if (!options.matches(':popover-open')) openMenu();
        feedbackFor(data.error);
      } else if (data.results) {
        hits.replaceChildren(...data.results.map(candidate));
        feedbackFor(data.results.length ? '' : 'none');
      }
    },
    receive(data) {
      if (data.id !== id || !enabled) return;
      if (data.upgrade) {
        const config = sources[service];
        if (source !== 'original' || chosen || !config.preferWords || !config.online || config.source !== 'auto') return;
      } else if (!pending) return;
      // When Music already has the text in memory there may be no LRC
      // download. Follow its active line while lyrics are enabled.
      const live = Number.isInteger(data.active);
      if (live && !data.rows) {
        if (!mirroring) return;
        // A missing highlight between lines must not send the text back to the intro.
        if ((data.active < 0 && !confirmTimer && !preview) || data.active >= lines.length) return;
        siteRow = data.active;
        if (!preview && siteRow >= 0) {
          clearPreview();
          highlight(siteRow);
        }
        return;
      }
      const nextLines = live ? data.rows.map(text => ({text})) : data.plain
        ? data.plain.split(/\r?\n/).filter(s => s.trim()).slice(0, 2000).map(text => ({text}))
        : data.lines || timedLyrics(data.text || '', media.duration);
      const replacing = lines.length > 0;
      if (replacing && !nextLines.length) {
        pending = false;
        return;
      }
      clearPreview();
      pending = mirroring = live;
      plain = !!data.plain;
      source = data.source || 'original';
      upgraded = !!data.upgrade;
      cached = !!data.cached;
      pane.toggleAttribute('data-plain', plain);
      pane.toggleAttribute('data-seekable', !plain && (mirroring ? media.canClickLyrics : media.canSeek));
      const previous = lines;
      if (!replacing) {
        resume(false);
        index = -2;
      } else {
        finishFade();
        clearSweep(stack.children[index]);
      }
      sweep = undefined;
      lines = nextLines;
      updateMenu();
      unavailable = data.status === 'unavailable';
      status = lines.length ? '' : ['preview', 'offline'].includes(data.status) ? data.status :
        !sources[service].online && sources[service].source !== 'original' && !hasOriginal() ? 'permission' : 'missing';
      // A quick skip back can leave the site's lyrics control disabled for
      // the entire first request. Give it one retry without changing tabs.
      if (status === 'missing' && !unavailable && !retried) {
        retried = true;
        retry = setTimeout(() => {
          if (!enabled || !id || id !== media.lyricsKey || !player.classList.contains('active')) return;
          pending = true;
          send('syncLyrics', id);
        }, 2500);
      }
      showColumn(!autoLayout || lines.length > 0);
      label();
      // Reuse unchanged lines, including their glass canvases, across sources.
      const rows = lines.map((line, row) => {
        if (previous[row]?.text === line.text) return stack.children[row];
        const node = document.createElement('p');
        node.dataset.row = row;
        node.textContent = line.text || '•••';
        return node;
      });
      if (rows.length !== previous.length || rows.some(row => !row.isConnected)) {
        stack.replaceChildren(...rows);
        stack.querySelector('[aria-current]')?.removeAttribute('aria-current');
        for (const row of stack.querySelectorAll('[data-near]')) row.removeAttribute('data-near');
        index = -2;
      }
      if (plain) center();
      else if (mirroring) {
        siteRow = data.active < lines.length ? data.active : -1;
        highlight(siteRow);
      }
      else if (replacing) desktopFrame(performance.now());
      else wakeFrame();
    },
  };
}
