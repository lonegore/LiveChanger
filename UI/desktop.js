if (location.origin === 'https://livechanger.local' && window.chrome?.webview) {
  const bridge = window.chrome.webview;
  const app = $('.app'),
    artImage = cover.querySelector('img');
  const alarm = $('#app-error');
  const picker = $('#player-picker'),
    pickerList = $('.picker-list');
  let pickerPinned = false,
    closePickerTimer,
    quickSelection,
    maximized = false;
  const playlist = { position: 0, duration: 0, pace: 0, at: 0, identity: '' };
  const optionSignatures = new WeakMap();
  let state,
    requestedSpeed = 100,
    pendingSeek,
    pendingVolume,
    volumeIdentity;
  let positionLabel;

  const send = (action, value) => bridge.postMessage({ action, value });
  const text = (node, value) => {
    if (node.textContent !== value) node.textContent = value;
  };
  const localized = (note) => (note ? bilingual(note.ru, note.en) : '');
  let visibleError = '',
    dismissTimer,
    hideTimer;
  function showError(message) {
    if (visibleError === message) return;
    visibleError = message;
    clearTimeout(dismissTimer);
    clearTimeout(hideTimer);
    if (message) {
      text(alarm.firstElementChild, message);
      alarm.removeAttribute('data-leaving');
      alarm.hidden = false;
      dismissTimer = setTimeout(() => send('dismiss'), 4500);
    } else {
      alarm.dataset.leaving = '';
      hideTimer = setTimeout(
        () => {
          alarm.hidden = true;
          text(alarm.firstElementChild, '');
        },
        reduceMotion.matches ? 0 : 250,
      );
    }
  }

  // The host captures the mouse in screen coordinates for the rest of the gesture.
  const edges = [
    ['ew', '7px auto 7px 0'],
    ['ew', '7px 0 7px auto'],
    ['ns', '0 7px auto'],
    ['nwse', '0 auto auto 0'],
    ['nesw', '0 0 auto auto'],
    ['ns', 'auto 7px 0'],
    ['nesw', 'auto auto 0 0'],
    ['nwse', 'auto 0 0 auto'],
  ];
  edges.forEach(([cursor, inset], i) => {
    const edge = document.createElement('div');
    edge.className = 'sizing-edge';
    edge.style.inset = inset;
    edge.style.cursor = `${cursor}-resize`;
    if (cursor !== 'ns') edge.style.width = '7px';
    if (cursor !== 'ew') edge.style.height = '7px';
    edge.onpointerdown = (event) => {
      if (event.button !== 0 || maximized) return;
      event.preventDefault();
      send('resize', i + 1);
    };
    app.append(edge);
  });
  const timecode = (time) => {
    const seconds = Math.max(0, Math.floor(time));
    const pad = (number) => String(number).padStart(2, '0');
    const minutes = Math.floor(seconds / 60);
    return minutes < 60
      ? `${minutes}:${pad(seconds % 60)}`
      : `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(seconds % 60)}`;
  };
  const engineLabels = {
    Starting: ['Начальный запас', 'Building initial buffer'],
    Refilling: ['Ожидание входного звука', 'Waiting for input'],
    LiveSpeed: ['Скорость возвращается к 1×', 'Returning to x1.00'],
    NearLimit: ['Предел очереди · переход к 1×', 'Buffer limit · returning to x1.00'],
    FadingToLive: ['Предел очереди · сброс', 'Buffer limit · resetting'],
    Playing: ['Обработка включена', 'Processing active'],
  };

  const artworkLabels = {
    Idle: ['Нет трека', 'No track'],
    Loading: ['Загрузка…', 'Loading…'],
    Missing: ['Windows не передала обложку', 'No artwork from Windows'],
    Empty: ['Пустой файл обложки', 'Empty artwork file'],
    TooLarge: ['Файл больше 16 МБ', 'File exceeds 16 MB'],
    ReadError: ['Ошибка чтения из Windows', 'Could not read from Windows'],
    InvalidImage: ['Ошибка декодирования', 'Could not decode image'],
    Ready: ['Получена', 'Received'],
    Recovered: ['Получена повторно', 'Received from a fresh session'],
    Yandex: ['Яндекс Музыка', 'Yandex Music'],
    Deezer: ['Deezer', 'Deezer'],
    DisplayError: ['Ошибка отображения', 'Could not display image'],
  };
  let artworkDisplayError = false;
  let artworkResolution = '';
  function showArtworkStatus(status) {
    const received = ['Ready', 'Recovered', 'Yandex', 'Deezer'].includes(status);
    const label = artworkLabels[received && artworkDisplayError ? 'DisplayError' : status] ?? artworkLabels.Idle;
    const size = received && !artworkDisplayError && artworkResolution ? ` · ${artworkResolution}` : '';
    const search = state?.media.searching ? bilingual(' · Поиск HD…', ' · Searching for HD…') : '';
    text($('#artwork-status'), bilingual(...label) + size + search);
  }
  function populate(selector, options, selected, placeholder) {
    const select = $(selector);
    const signature = JSON.stringify([placeholder, options]);
    if (signature !== optionSignatures.get(select)) {
      select.replaceChildren(
        new Option(placeholder, ''),
        ...options.map((item) => new Option(item.name, item.id)),
      );
      optionSignatures.set(select, signature);
    }
    if (select.value !== (selected ?? '')) select.value = selected ?? '';
  }

  function showPicker(pin = false, context = false) {
    if (!context && !artwork.hasAttribute('data-choose')) return;
    setVolumePopup(false);
    clearTimeout(volumeTimer);
    clearTimeout(closePickerTimer);
    pickerPinned ||= pin;
    picker.hidden = false;
    artwork.dataset.picking = '';
    if (artwork.hasAttribute('data-choose')) cover.setAttribute('aria-expanded', 'true');
  }
  function closePicker() {
    clearTimeout(closePickerTimer);
    pickerPinned = false;
    picker.hidden = true;
    delete artwork.dataset.picking;
    if (artwork.hasAttribute('data-choose')) cover.setAttribute('aria-expanded', 'false');
  }
  function updatePicker(players, choose) {
    artwork.toggleAttribute('data-choose', choose);
    volumeToggle.disabled = choose;
    if (!choose) {
      if (!picker.hidden && !pickerPinned) closePicker();
      cover.removeAttribute('aria-controls');
      cover.setAttribute('aria-expanded', !player.classList.contains('compact'));
    } else {
      cover.setAttribute('aria-label', bilingual('Выберите плеер', 'Choose a player'));
      cover.setAttribute('aria-controls', picker.id);
      cover.setAttribute('aria-expanded', !picker.hidden);
    }
    const items = players.length
      ? players
      : [{ id: 'settings', name: bilingual('Настройки звука', 'Audio settings') }];
    const signature = JSON.stringify([
      items,
      state.devices.session,
      state.devices.manualSource,
      language.value,
    ]);
    if (signature === optionSignatures.get(picker)) return;
    optionSignatures.set(picker, signature);
    pickerList.replaceChildren(
      ...items.map((item) => {
        const button = document.createElement('button');
        button.title = item.name;
        button.textContent = item.id === 'manual' ? bilingual('Другое…', 'Other app…') : item.name;
        button.dataset.key = item.id;
        if (item.id === state.devices.session || (item.id === 'manual' && state.devices.manualSource))
          button.setAttribute('aria-current', 'true');
        button.onclick = () => {
          closePicker();
          if (
            item.id === 'settings' ||
            (item.id === 'manual' && state.devices.manualSource && state.audio.idle)
          )
            openAudioSettings();
          else if (item.id === state.devices.session) return;
          else {
            quickSelection = item.id;
            send('pickSession', item.id);
          }
        };
        return button;
      }),
    );
  }
  function openAudioSettings() {
    $('[data-view=config]').click();
    const row = $('#process-row').hidden ? $('#session') : $('#process');
    const list = $('.config-scroll');
    row.focus({ preventScroll: true });
    // Only the list may scroll. Centering all ancestors also moves the window controls.
    const field = row.getBoundingClientRect();
    list.scrollTop += field.top - list.getBoundingClientRect().top + (field.height - list.clientHeight) / 2;
  }
  artwork.addEventListener('pointerenter', () => showPicker());
  cover.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    showPicker(true, true);
    if (event.button !== 2) pickerList.firstElementChild?.focus({ preventScroll: true });
  });
  cover.addEventListener(
    'click',
    (event) => {
      if (picker.hidden || artwork.hasAttribute('data-choose')) return;
      closePicker();
      event.stopImmediatePropagation();
    },
    true,
  );
  artwork.addEventListener('pointerleave', () => {
    if (!pickerPinned) closePickerTimer = setTimeout(closePicker, 180);
  });
  document.addEventListener('pointerdown', (event) => {
    if (!picker.hidden && !artwork.contains(event.target)) closePicker();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !picker.hidden) {
      closePicker();
      cover.focus({ preventScroll: true });
    }
  });
  document.addEventListener('focusin', (event) => {
    if (!picker.hidden && !artwork.contains(event.target)) closePicker();
  });
  $('nav').addEventListener('click', closePicker);

  function windowButton() {
    const button = $('#window-maximize');
    button.title = maximized
      ? bilingual('Восстановить размер', 'Restore down')
      : bilingual('Развернуть окно', 'Maximize window');
    button.setAttribute('aria-label', button.title);
    button.querySelector('use').setAttribute('href', maximized ? '#restore' : '#maximize');
  }

  function showVolume() {
    if (!state) return;
    const { phase, percent, canOpen } = state.volume;
    const ready = phase === 'ready';
    volumeControl.dataset.phase = phase;
    volume.disabled = !ready;
    $('#volume-help').hidden = ready;
    $('#open-player').hidden = !canOpen || phase === 'loading' || phase === 'idle';
    if (!ready) {
      const description = !canOpen
        ? bilingual('Выберите плеер в настройках.', 'Choose a player in Settings.')
        : phase === 'loading'
          ? bilingual('Проверяем громкость…', 'Looking for the volume control…')
          : phase === 'timeout'
            ? bilingual('Плеер не ответил на запрос громкости.', 'The player did not respond.')
            : bilingual(
                'Плеер не предоставляет свой ползунок громкости.',
                'The player does not expose its volume slider.',
              );
      text($('#volume-message'), description);
      $('#open-player').title = description;
      text($('#volume-value'), '—');
    } else {
      if (
        pendingVolume &&
        (percent === pendingVolume.value || performance.now() > pendingVolume.until || state.error)
      )
        pendingVolume = null;
      if (!volumeSlider.dragging && !pendingVolume) volumeSlider.follow(percent);
      text($('#volume-value'), `${volume.value}%`);
    }
  }

  function render() {
    if (!state) return;
    const { audio, devices, media, error } = state;
    windowButton();
    const choose = bilingual('Не выбрано', 'Not selected');
    $('#mode').value = audio.byProcess ? 'app' : 'system';
    $('#process-row').hidden = !devices.needsProcess;
    $('#cable-row').hidden = audio.byProcess;
    for (const selector of ['#mode', '#process', '#cable', '#output', '#refresh-devices'])
      $(selector).disabled = !audio.idle;
    populate('#process', devices.processes, audio.source, choose);
    populate('#cable', devices.endpoints, audio.cable, choose);
    populate('#output', devices.endpoints, audio.output, choose);
    const players = devices.sessions.map((item) => ({ id: item.id, name: item.name.replace(/\.exe$/i, '') }));
    if (audio.byProcess) players.push({ id: 'manual', name: bilingual('Другое приложение…', 'Other app…') });
    populate(
      '#session',
      players,
      devices.manualSource ? 'manual' : devices.session,
      audio.byProcess
        ? bilingual('Выберите плеер', 'Choose a player')
        : bilingual('Без медиасессии', 'No media session'),
    );
    $('#session').disabled = !devices.canSetSession;
    const noPlayer = !devices.session && !(audio.byProcess && audio.source);
    updatePicker(players, noPlayer && devices.canSetSession);
    if (
      quickSelection &&
      (quickSelection === devices.session || (quickSelection === 'manual' && devices.manualSource))
    ) {
      quickSelection = null;
      if (devices.needsProcess && !audio.source) openAudioSettings();
    }
    $('#track-behavior').value = audio.trackBehavior;
    $('#limit-behavior').value = audio.limitBehavior;
    $('#online-artwork').value = state.onlineArtwork ? 'auto' : 'windows';
    const start = $('#start');
    start.disabled = !audio.capturing && !audio.canStart;
    text(
      start,
      audio.starting ? '…' : audio.capturing ? bilingual('Стоп', 'Stop') : bilingual('Старт', 'Start'),
    );
    start.title =
      start.disabled && !audio.starting
        ? bilingual('Выберите источник и выход в настройках', 'Choose a source and output in Settings')
        : '';
    $('#reset').disabled = !audio.canReset;
    text($('#delay'), `${audio.delay == null ? '0' : audio.delay.toFixed(1)} ${bilingual('с', 's')}`);
    text($('#queue'), `${audio.queue ?? 0}%`);
    text($('#diagnostic'), localized(audio.diagnostic));
    text($('#app-version'), `LiveChanger ${state.version}`);
    showArtworkStatus(media.artworkStatus);
    const engine = engineLabels[audio.engine];
    const engineText = audio.paused ? bilingual('На паузе', 'Paused') : engine ? bilingual(...engine) : '—';
    const actualText = audio.actual == null || audio.paused ? '' : ` · x${audio.actual.toFixed(2)}`;
    const resetText = audio.resets ? ` · ${bilingual('автосбросов', 'auto-resets')}: ${audio.resets}` : '';
    text($('#engine'), engineText + actualText + resetText);
    text(
      $('.track h1'),
      media.title ||
        (noPlayer ? bilingual('Выберите плеер', 'Choose a player') : bilingual('Нет трека', 'No track')),
    );
    $('.track h1').title = media.title || '';
    $('.track p').title = media.artist || '';
    text(
      $('.track p'),
      media.artist ||
        (!media.linked
          ? audio.source && audio.byProcess
            ? bilingual('Нет данных от плеера', 'No player metadata')
            : bilingual('Нажмите на обложку', 'Click the cover')
          : media.waiting
            ? bilingual('Ожидание метаданных очереди', 'Waiting for queued track information')
            : bilingual('Исполнитель не указан', 'Unknown artist')),
    );
    play.disabled = !media.canPlay;
    seek.disabled = !media.canSeek;
    $('[data-skip="-1"]').disabled = !media.canPrevious;
    $('[data-skip="1"]').disabled = !media.canNext;
    $('#shuffle-button').disabled = !media.canShuffle;
    $('#repeat-button').disabled = !media.canRepeat;
    $('#shuffle-button').setAttribute('aria-pressed', media.shuffle);
    $('#repeat-button').setAttribute('aria-pressed', media.repeat);
    play.querySelector('use').setAttribute('href', media.playing ? '#pause' : '#play');
    text($('#duration'), timecode(media.duration));
    showError(localized(error));
    showVolume();
  }

  desktopLabels = render;
  function setPosition(media) {
    const now = performance.now();
    const identity = JSON.stringify([media.title, media.artist, media.duration]);
    const sameTrack = identity === playlist.identity;
    if (
      pendingSeek &&
      (!sameTrack ||
        now >= pendingSeek.until ||
        Math.abs(media.position - pendingSeek.position) < 1.5 ||
        state.error)
    )
      pendingSeek = null;
    if (!pendingSeek) {
      const estimate = playlist.position + ((now - playlist.at) * playlist.pace) / 1000;
      const close = sameTrack && media.pace > 0 && Math.abs(estimate - media.position) < 0.35;
      playlist.position = close ? estimate + 0.35 * (media.position - estimate) : media.position;
      playlist.at = now;
      playlist.pace = media.pace;
    }
    playlist.duration = media.duration;
    playlist.identity = identity;
  }

  desktopFrame = (time) => {
    const { position, duration, pace, at } = playlist;
    const scrub = seekSlider.dragging;
    const heard = scrub
      ? (current * duration) / 10000
      : Math.max(0, Math.min(duration, position + (Math.max(0, time - at) * pace) / 1000));
    if (!scrub) seekSlider.follow(duration ? (10000 * heard) / duration : 0);
    const stamp = timecode(heard);
    if (stamp !== positionLabel) {
      text(elapsed, stamp);
      seek.setAttribute('aria-valuetext', stamp);
      positionLabel = stamp;
    }
    return pace > 0 && heard < duration;
  };

  desktopCommand = (action, value) => {
    if (action === 'speed') {
      if (requestedSpeed === value) return;
      requestedSpeed = value;
    } else if (action === 'seek' && playlist.duration) {
      const position = (value * playlist.duration) / 10000;
      pendingSeek = { position, until: performance.now() + 1400 };
      Object.assign(playlist, { position, at: performance.now(), pace: 0 });
    } else if (action === 'volume') {
      pendingVolume = { value, until: performance.now() + 2000 };
    }
    send(action, value);
  };

  setCompact(!appearance.expanded);
  showRate();
  seek.disabled = volume.disabled = true;
  artImage.src = 'cover-empty.svg';
  marble = startMarble($('nav'));
  const glow = document.createElement('div');
  glow.className = 'app-glow';
  glow.setAttribute('aria-hidden', 'true');
  app.prepend(glow);
  const motion = $('#background-motion');
  const theme = $('#theme'),
    accent = $('#accent-color');
  const neutral = [146, 146, 152];
  let coverTint = neutral;
  theme.value = ['dark', 'custom'].includes(appearance.theme) ? appearance.theme : 'cover';
  if (/^#[0-9a-f]{6}$/i.test(appearance.accent)) accent.value = appearance.accent;
  function saveAppearance() {
    send('appearance', {
      language: language.value,
      theme: theme.value,
      accent: accent.value,
      motion: motion.value === 'on',
      expanded: !player.classList.contains('compact'),
    });
  }
  language.addEventListener('change', saveAppearance);
  function applyTheme() {
    const custom = theme.value === 'custom';
    const tint = custom
      ? accent.value
          .slice(1)
          .match(/../g)
          .map((hex) => parseInt(hex, 16))
      : theme.value === 'dark'
        ? neutral
        : coverTint;
    app.dataset.theme = theme.value;
    $('#accent-row').hidden = !custom;
    text($('#accent-hex'), accent.value.toUpperCase());
    app.style.setProperty('--tone', `rgb(${tint.join(' ')})`);
    marble?.tint(tint);
  }
  theme.onchange = () => {
    applyTheme();
    saveAppearance();
  };
  accent.oninput = applyTheme;
  accent.onchange = saveAppearance;
  applyTheme();
  motion.value = appearance.motion ? 'on' : 'off';
  app.toggleAttribute('data-motion', motion.value === 'on');
  motion.onchange = () => {
    app.toggleAttribute('data-motion', motion.value === 'on');
    saveAppearance();
  };
  function blurredCover(image) {
    // Keep a small, pre-blurred surface per transition, not a full-window blur filter.
    const canvas = document.createElement('canvas');
    // The central 112px fill the window; keep the outer pixels for motion and resizing.
    canvas.width = canvas.height = 168;
    const context = canvas.getContext('2d');
    context.filter = 'blur(10px)';
    context.drawImage(image, 0, 0, 168, 168);
    if (!glow.childElementCount || reduceMotion.matches) {
      glow.replaceChildren(canvas);
      return;
    }
    glow.append(canvas);
    // A rapid second skip should continue from the visible blend, not a flat tint.
    const finish = () => {
      while (canvas.previousElementSibling) canvas.previousElementSibling.remove();
    };
    canvas.addEventListener('animationend', finish, { once: true });
    canvas.addEventListener('animationcancel', finish, { once: true });
  }
  let previousCover, emptyTimer;
  function applyArtwork() {
    const available = artImage.src.startsWith('data:image/') && artImage.naturalWidth > 0;
    artworkResolution = available ? `${artImage.naturalWidth}×${artImage.naturalHeight}` : '';
    showArtworkStatus(state?.media.artworkStatus);
    if (previousCover?.src === artImage.src) return;
    coverTint = available ? artworkTone(artImage) : neutral;
    if (available) blurredCover(artImage);
    if (previousCover && !reduceMotion.matches) {
      const old = previousCover;
      old.className = 'outgoing';
      cover.querySelector('.outgoing')?.remove();
      cover.append(old);
      old.onanimationend = old.onanimationcancel = () => old.remove();
    }
    previousCover = artImage.cloneNode();
    app.toggleAttribute('data-art', available);
    if (theme.value === 'cover') applyTheme();
  }
  artImage.addEventListener('load', applyArtwork);
  artImage.addEventListener('error', () => {
    if (artImage.src.startsWith('data:')) {
      artworkDisplayError = true;
      showArtworkStatus(state?.media.artworkStatus);
      artImage.src = 'cover-empty.svg';
    }
  });
  if (artImage.complete) applyArtwork();

  let viewportTick;
  // Post back after style, layout and paint, without waiting another refresh interval.
  const painted = new MessageChannel();
  painted.port1.onmessage = ({ data }) => send('present', data);
  function layoutViewport(data) {
    const root = document.documentElement;
    root.toggleAttribute('data-sizing', !!data.width);
    root.style.setProperty('--view-w', data.width ? `${data.width / devicePixelRatio}px` : '');
    root.style.setProperty('--view-h', data.height ? `${data.height / devicePixelRatio}px` : '');
  }
  bridge.addEventListener('message', ({ data }) => {
    if (data.type === 'window') {
      app.toggleAttribute('data-native-drag', data.nativeDrag);
      maximized = data.maximized;
      if (minimized !== data.minimized) {
        minimized = data.minimized;
        clearTimeout(volumeTimer);
        visibilityChanged();
      }
      app.toggleAttribute('data-maximized', maximized);
      windowButton();
    } else if (data.type === 'viewport') {
      // The WebView surface extends past the window only during native edge drags.
      cancelAnimationFrame(viewportTick);
      layoutViewport(data);
      if (data.frame) viewportTick = requestAnimationFrame(() => painted.port2.postMessage(data.frame));
    } else if (data.type === 'artwork') {
      // Windows can send the new title before its thumbnail is decoded.
      clearTimeout(emptyTimer);
      artworkDisplayError = false;
      artworkResolution = '';
      showArtworkStatus(state?.media.artworkStatus);
      if (data.artwork) artImage.src = data.artwork;
      else if (state?.media.linked) emptyTimer = setTimeout(() => (artImage.src = 'cover-empty.svg'), 400);
      else artImage.src = 'cover-empty.svg';
    } else if (data.type === 'state') {
      state = data;
      playing = data.media.playing;
      setPosition(data.media);
      const identity = JSON.stringify([data.audio.byProcess, data.audio.source, data.devices.session]);
      const sourceChanged = identity !== volumeIdentity;
      if (sourceChanged) {
        volumeIdentity = identity;
        pendingVolume = null;
        closePicker();
        setVolumePopup(false);
      }
      updateLabels();
      wakeFrame();
      if (sourceChanged && artwork.matches(':hover')) scheduleVolume();
      document.documentElement.dataset.loaded = '';
    }
  });

  const buttonCommands = {
    '#start': 'start',
    '#reset': 'reset',
    '.play': 'play',
    '[data-skip="-1"]': 'previous',
    '[data-skip="1"]': 'next',
    '#shuffle-button': 'shuffle',
    '#repeat-button': 'repeat',
    '#refresh-devices': 'refreshDevices',
    '#window-minimize': 'minimize',
    '#window-maximize': 'maximize',
    '#window-close': 'close',
    '#dismiss-error': 'dismiss',
    '#open-player': 'openPlayer',
  };
  for (const [selector, action] of Object.entries(buttonCommands)) $(selector).onclick = () => send(action);
  const selectors = {
    '#mode': 'mode',
    '#process': 'process',
    '#cable': 'cable',
    '#output': 'output',
    '#session': 'session',
    '#track-behavior': 'trackBehavior',
    '#limit-behavior': 'limitBehavior',
    '#online-artwork': 'onlineArtwork',
  };
  for (const [selector, action] of Object.entries(selectors))
    $(selector).onchange = (e) => send(action, e.target.value);
  volumeToggle.addEventListener('click', () => {
    if (!volumePopup.inert) send('inspectVolume');
  });
  let volumeTimer;
  function scheduleVolume() {
    clearTimeout(volumeTimer);
    if (!picker.hidden || player.classList.contains('compact') || artwork.hasAttribute('data-choose')) return;
    volumeTimer = setTimeout(() => {
      if (artwork.matches(':hover') && !player.classList.contains('compact')) send('inspectVolume');
    }, 290);
  }
  artwork.addEventListener('pointerenter', scheduleVolume);
  artwork.addEventListener('pointerleave', () => clearTimeout(volumeTimer));
  cover.addEventListener('focus', () => {
    if (cover.matches(':focus-visible') && !player.classList.contains('compact')) send('inspectVolume');
  });
  seek.addEventListener('keydown', (event) => {
    const direction = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    if (!direction || !playlist.duration) return;
    event.preventDefault();
    seek.value = Math.max(0, Math.min(10000, Number(seek.value) + (direction * 50000) / playlist.duration));
    seek.dispatchEvent(new Event('input'));
  });
  cover.addEventListener('click', (event) => {
    if (artwork.hasAttribute('data-choose')) {
      showPicker(true);
      if (!event.detail) pickerList.firstElementChild?.focus({ preventScroll: true });
      return;
    }
    const compact = player.classList.contains('compact');
    saveAppearance();
    showVolume();
    if (!compact && artwork.matches(':hover')) scheduleVolume();
  });
  $('header').addEventListener('pointerdown', (event) => {
    if (event.button === 0 && !app.hasAttribute('data-native-drag') && !event.target.closest('button, nav'))
      send('drag');
  });
  send('ready');
  if (!window.savedAppearance) saveAppearance();
}
