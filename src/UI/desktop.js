if (location.origin === 'https://livechanger.local' && window.chrome?.webview) {
  const bridge = window.chrome.webview;
  const app = $('.app');
  let artImage = cover.querySelector('img');
  const alarm = $('#app-error');
  const picker = $('#player-picker'),
    pickerList = $('.picker-list');
  let quickSelection,
    maximized = false;
  const playlist = { position: 0, duration: 0, pace: 0, at: 0, identity: '' };
  const optionSignatures = new WeakMap();
  let state,
    requestedSpeed = Number(speed.value),
    pendingSeek,
    pendingVolume,
    volumeIdentity;
  let positionLabel;

  const send = (action, value) => bridge.postMessage({ action, value });
  const hotkeys = connectHotkeys(send);
  const lyrics = connectLyrics(send);
  const text = (node, value) => {
    if (node.textContent !== value) node.textContent = value;
  };
  const icon = (button, href) => {
    const use = button.querySelector('use');
    if (use.getAttribute('href') !== href) use.setAttribute('href', href);
  };
  const localized = (note) => (note ? bilingual(note.ru, note.en) : '');
  const queueButton = $('#up-next'), queuePanel = $('#up-next-panel');
  const queueScroll = queuePanel.querySelector('.queue-scroll'), queueList = queueScroll.querySelector('ol');
  const queueMessage = queuePanel.querySelector('p');
  const station = $('#queue-station');
  const queueKey = media => JSON.stringify([media.service, media.lyricsKey ?? media.title, media.artist, media.queueIndex,
    media.queueSize, media.shuffle, media.repeat, media.repeatOne]);
  let queueId = 0, queueIdentity, queueEdit, catalogQueue, queueRows = [], queueLoading, queueResize;
  function clearQueue() {
    finishEdit();
    station.hidden = true;
    queueRows = [];
    queueList.replaceChildren();
  }
  function closeQueue() {
    if (queuePanel.hidden) return;
    clearTimeout(queueLoading);
    queuePanel.inert = true;
    queuePanel.hidden = true;
    queueButton.setAttribute('aria-expanded', 'false');
    send('upNext', 0);
    queueIdentity = null;
    finishEdit();
    // Keep the rows and scroll position intact while the panel fades out.
    const id = queueId;
    Promise.allSettled(queuePanel.getAnimations().map(animation => animation.finished)).then(() => {
      if (queuePanel.hidden && queueId === id) clearQueue();
    });
  }
  function updateQueue(media) {
    queueButton.disabled = !media.embedded || media.awaitingTrack;
    text($('#up-next-help'), !queueButton.disabled ? bilingual('Дальше в очереди', 'Up next')
      : media.awaitingTrack ? bilingual('Включите трек в «Сервисах».', 'Play a track in Services.')
      : bilingual('Очередь доступна во встроенных музыкальных сервисах.', 'Queue is available in built-in music services.'));
    if (queueButton.disabled) return closeQueue();
    if (queuePanel.hidden) return;
    const key = queueKey(media);
    if (queueIdentity === key || queueEdit?.action === 'play') return;
    queueIdentity = key;
    clearTimeout(queueLoading);
    queueScroll.inert = station.inert = true;
    // Fast replies open at their final height. A slow site still gets a loading indicator.
    queueLoading = setTimeout(() => {
      if (!queuePanel.hasAttribute('data-waiting')) return;
      clearQueue();
      queueScroll.hidden = true;
      queueMessage.hidden = false;
      text(queueMessage, bilingual('Загружаем очередь…', 'Loading queue…'));
      queuePanel.removeAttribute('data-waiting');
    }, 140);
    send('upNext', ++queueId);
  }
  function queueLike(row) {
    const like = row.item.querySelector('.track-like');
    like.hidden = !row.like;
    if (!row.like) return;
    const liked = catalogQueue ? isLiked(row.trackId) : row.like === 2;
    like.setAttribute('aria-pressed', liked);
    like.disabled = !!state.media.loginRequired;
    like.setAttribute('aria-label', likeLabel(liked, like.disabled));
  }
  const likeLabel = (liked, login) => login ? (state.media.service === 'spotify'
    ? bilingual('Войдите в Spotify, чтобы ставить лайки', 'Sign in to Spotify to like tracks')
    : bilingual('Войдите в SoundCloud, чтобы ставить лайки', 'Sign in to SoundCloud to like tracks'))
    : liked ? bilingual('Снять лайк', 'Unlike') : bilingual('Мне нравится', 'Like');
  function queueItem(row) {
    const item = $('#queue-row').content.firstElementChild.cloneNode(true);
    item.querySelector('b').textContent = row.title;
    item.querySelector('span').textContent = row.artist;
    const play = item.querySelector('.queue-play');
    play.disabled = !row.play;
    play.setAttribute('aria-label', `${bilingual('Воспроизвести', 'Play')} ${row.title} — ${row.artist}`);
    const remove = item.querySelector('.queue-remove');
    remove.hidden = !row.remove;
    remove.setAttribute('aria-label', bilingual('Удалить из очереди', 'Remove from queue'));
    return item;
  }
  function finishEdit() {
    queueEdit?.button.removeAttribute('aria-busy');
    queueEdit = null;
  }
  function queueError() {
    finishEdit();
    queueMessage.hidden = false;
    text(queueMessage, bilingual('Не удалось изменить очередь. Откройте её снова.',
      'Could not update the queue. Reopen it to refresh.'));
  }
  function showQueue({ id, rows, catalog, edit, queueIndex, queueSize, station: autoplay }) {
    if (queueId !== id || queuePanel.hidden) return;
    clearTimeout(queueLoading);
    const from = !edit && !reduceMotion.matches ? queuePanel.offsetHeight : 0;
    queueResize?.cancel();
    queueScroll.inert = station.inert = false;
    queuePanel.removeAttribute('data-waiting');
    catalogQueue = catalog;
    if (catalog) queueIdentity = queueKey({ ...state.media, queueIndex, queueSize });
    const removed = edit?.action === 'remove' && queueRows.splice(edit.index, 1)[0]?.item;
    const animate = removed && !reduceMotion.matches;
    const timing = { duration: 320, easing: 'cubic-bezier(.36,0,.2,1)' };
    const height = removed && `${removed.offsetHeight}px`;
    // Keep the remaining elements and their artwork in place. Cover updates
    // use the new indices even while the deleted row is still collapsing.
    const previous = queueRows;
    queueRows = rows ?? [];
    for (const [index, row] of queueRows.entries()) {
      const old = previous[index];
      if (old && old.identity === row.identity && old.trackId === row.trackId && old.title === row.title && old.artist === row.artist) {
        row.item = old.item;
      } else {
        row.item = queueItem(row);
        if (old) old.item.replaceWith(row.item);
        else {
          queueList.append(row.item);
          if (animate) uiAnimate(row.item, [{ height: '0px', opacity: 0 }, { height, opacity: 1 }], timing);
        }
      }
      queueLike(row);
    }
    for (const row of previous.slice(queueRows.length)) row.item.remove();
    station.hidden = !!queueRows.length || typeof autoplay !== 'boolean';
    if (!station.hidden) station.setAttribute('aria-checked', autoplay);
    queueMessage.hidden = !!queueRows.length || !station.hidden;
    queueScroll.hidden = !queueRows.length && !animate;
    if (!queueRows.length && station.hidden) {
      text(queueMessage, rows ? bilingual('Очередь пуста', 'The queue is empty')
        : bilingual('Сервис не показывает следующие треки.', 'The service isn’t showing upcoming tracks.'));
      if (animate) uiAnimate(queueMessage, [{ height: '0px', paddingBlock: 0, opacity: 0 },
        { height: `${queueMessage.offsetHeight}px`, paddingBlock: '8px', opacity: 1 }], timing);
    }
    if (!edit) queueScroll.scrollTop = 0;
    if (from && from !== queuePanel.offsetHeight) {
      queueResize = uiAnimate(queuePanel, [{ height: `${from}px` }, { height: `${queuePanel.offsetHeight}px` }],
        { duration: 300, easing: 'cubic-bezier(.22,.74,.24,1)' });
    }
    if (animate) {
      removed.inert = true;
      uiAnimate(removed, [{ height, opacity: 1 }, { height: '0px', opacity: 0 }], timing).onfinish = () => {
        if (!removed.isConnected) return;
        removed.remove();
        queueScroll.hidden = !queueRows.length;
        finishEdit();
      };
    } else {
      if (removed) removed.remove();
      finishEdit();
    }
  }
  station.onclick = () => {
    if (queueEdit || station.hidden) return;
    queueEdit = { button: station, action: 'station' };
    station.setAttribute('aria-busy', 'true');
    send('queueAction', { id: queueId, action: 'station', enabled: station.getAttribute('aria-checked') !== 'true' });
  };
  queueList.onclick = event => {
    const button = event.target.closest('button');
    if (queueEdit || !button || button.disabled) return;
    const item = button.closest('li');
    const index = queueRows.findIndex(row => row.item === item);
    if (index < 0) return;
    const action = button.dataset.action;
    const liked = action === 'like' ? button.getAttribute('aria-pressed') !== 'true' : null;
    queueEdit = { button, action, trackId: queueRows[index].trackId };
    button.setAttribute('aria-busy', 'true');
    hideHint();
    send('queueAction', { id: queueId, index, action, liked });
  };
  queueButton.onclick = () => {
    if (!queuePanel.hidden) return closeQueue();
    if (!player.classList.contains('active')) $('[data-view=player]').click();
    closeEditor();
    queueButton.setAttribute('aria-expanded', 'true');
    queuePanel.toggleAttribute('data-waiting', !queuePanel.offsetHeight);
    queuePanel.inert = false;
    queuePanel.hidden = false;
    updateQueue(state.media);
  };
  queuePanel.querySelector('button').onclick = closeQueue;
  document.addEventListener('pointerdown', event => {
    if (!queuePanel.hidden && !event.target.closest('#up-next, #up-next-panel')) closeQueue();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !queuePanel.hidden) {
      closeQueue();
      queueButton.focus({ preventScroll: true });
    }
  });
  for (const tab of tabs) tab.addEventListener('click', closeQueue);
  let visibleError = '',
    dismissTimer,
    hideTimer;
  function showError(message, retry = false) {
    $('#retry-output').hidden = !retry;
    if (visibleError === message) return;
    visibleError = message;
    clearTimeout(dismissTimer);
    clearTimeout(hideTimer);
    if (message) {
      text(alarm.firstElementChild, message);
      alarm.removeAttribute('data-leaving');
      alarm.hidden = false;
      if (!retry) dismissTimer = setTimeout(() => send('dismiss'), 4500);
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
    if (cursor !== 'ew') edge.style.height = i === 2 ? '3px' : '7px';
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
    SoundCloud: ['SoundCloud', 'SoundCloud'],
    Spotify: ['Spotify', 'Spotify'],
    VK: ['VK Музыка', 'VK Music'],
    DisplayError: ['Ошибка отображения', 'Could not display image'],
  };
  let artworkDisplayError = false;
  let artworkResolution = '';
  function showArtworkStatus(status) {
    const received = ['Ready', 'Recovered', 'Yandex', 'Deezer', 'SoundCloud', 'Spotify', 'VK'].includes(status);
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
        ...(placeholder == null ? [] : [new Option(placeholder, '')]),
        ...options.map((item) => new Option(item.name, item.id)),
      );
      optionSignatures.set(select, signature);
    }
    if (select.value !== (selected ?? '')) select.value = selected ?? '';
  }

  function showPicker() {
    setVolumePopup(false);
    picker.hidden = false;
    artwork.dataset.picking = '';
    if (artwork.hasAttribute('data-choose')) cover.setAttribute('aria-expanded', 'true');
  }
  function closePicker() {
    picker.hidden = true;
    delete artwork.dataset.picking;
    if (artwork.hasAttribute('data-choose')) cover.setAttribute('aria-expanded', 'false');
  }
  function updatePicker(players, choose) {
    artwork.toggleAttribute('data-choose', choose);
    volumeToggle.disabled = choose;
    if (!choose) {
      cover.removeAttribute('aria-controls');
      cover.setAttribute('aria-expanded', !player.classList.contains('compact'));
    } else {
      cover.setAttribute('aria-label', bilingual('Открыть «Сервисы»', 'Open Services'));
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
        button.textContent = item.id === 'manual' ? bilingual('Другое…', 'Other app…') : item.name;
        if (item.embedded) button.classList.add('embedded-player');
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
  cover.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    showPicker();
    if (event.button !== 2) pickerList.firstElementChild?.focus({ preventScroll: true });
  });
  cover.addEventListener(
    'click',
    (event) => {
      if (picker.hidden) return;
      closePicker();
      event.stopImmediatePropagation();
    },
    true,
  );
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
    const label = maximized
      ? bilingual('Восстановить размер', 'Restore down')
      : bilingual('Развернуть окно', 'Maximize window');
    button.setAttribute('aria-label', label);
    icon(button, maximized ? '#restore' : '#maximize');
  }

  function showVolume() {
    if (!state) return;
    const { phase, percent, canOpen } = state.volume;
    const fineVolume = state.media.embedded && !['soundcloud', 'spotify'].includes(state.media.service);
    volumeSlider.setMaximum(fineVolume ? musicVolumeMax : 100);
    const ready = phase === 'ready';
    const muted = state.volume.muted || (ready && percent === 0);
    const symbol = muted ? '#muted-speaker' : '#speaker';
    for (const icon of volumeDock.querySelectorAll('use')) {
      if (icon.getAttribute('href') !== symbol) icon.setAttribute('href', symbol);
    }
    volumeToggle.setAttribute('aria-label', muted ? bilingual('Включить звук', 'Unmute') : bilingual('Выключить звук', 'Mute'));
    const pending = (canOpen || state.media.embedded) && (phase === 'idle' || phase === 'loading');
    volumeControl.toggleAttribute('data-pending', pending);
    volumeControl.dataset.phase = phase;
    volume.disabled = !ready;
    $('#volume-help').hidden = ready;
    $('#open-player').hidden = !canOpen;
    if (!ready) {
      const description = state.devices.waitingForAudio
        ? playerAudioHint()
        : !canOpen && !state.devices.session
          ? playerChoiceHint()
        : phase === 'timeout'
          ? bilingual('Плеер не ответил на запрос громкости.', 'The player did not respond.')
          : bilingual('Громкость здесь недоступна.', 'Volume control is unavailable here.');
      text($('#volume-message'), description);
      text($('#volume-value'), '—');
    } else {
      if (
        pendingVolume &&
        (percent === pendingVolume.value || performance.now() > pendingVolume.until || state.error)
      )
        pendingVolume = null;
      if (!volumeSlider.dragging && !pendingVolume)
        volumeSlider.follow(fineVolume ? musicVolumeTick(percent) : percent);
      text($('#volume-value'), volumeLabel(volume));
    }
  }

  function playerAudioHint() {
    return bilingual(
      'Включите музыку в выбранном плеере на этом компьютере. LiveChanger найдёт звук автоматически.',
      'Play music in the selected player on this computer. LiveChanger will detect the audio automatically.',
    );
  }

  function startHint(audio, devices) {
    if (audio.waitingForPlayback) return bilingual('Обработка включится при воспроизведении. Нажмите «Стоп», чтобы отменить.',
      'Processing will start with playback. Press Stop to cancel.');
    if (audio.resuming) return bilingual('Ожидание источника. Нажмите «Стоп», чтобы отменить автозапуск обработки.',
      'Waiting for the audio source. Press Stop to cancel automatic processing.');
    if (audio.directMusic) return bilingual('Вернуть скорость 1× и отключить обработку.', 'Return to 1× and stop processing.');
    if (audio.capturing) return bilingual('Остановить обработку звука.', 'Stop audio processing.');
    if (audio.starting) return bilingual('Запускается обработка звука…', 'Starting audio processing…');
    if (audio.directSelected && audio.canStart && state.media.service === 'spotify')
      return bilingual('Включить скорость и эффекты для Spotify.', 'Apply speed and effects to Spotify.');
    if (audio.directSelected && audio.canStart)
      return bilingual('Включить скорость и эффекты без накопления задержки.', 'Apply speed and effects without building up delay.');
    if (audio.canStart) return bilingual('Начать обработку звука.', 'Start audio processing.');
    if (audio.byProcess && !state.media.embedded && !audio.source) {
      if (devices.waitingForAudio) return playerAudioHint();
      if (devices.manualSource || devices.session)
        return bilingual('Выберите аудиопроцесс в настройках звука.', 'Choose an audio process in Audio settings.');
      return playerChoiceHint();
    }
    if (!audio.byProcess && !audio.cable)
      return bilingual('Выберите виртуальный кабель в настройках звука.', 'Choose a virtual cable in Audio settings.');
    if (!audio.output)
      return bilingual('Выберите устройство вывода в настройках звука.', 'Choose an output device in Audio settings.');
    return localized(audio.diagnostic);
  }

  const cacheExit = $('#cache-exit'), clearCache = $('#clear-cache');
  let storage, storageLanguage, clearingCache = false;
  function showStorage() {
    storageLanguage = language.value;
    const format = new Intl.NumberFormat(storageLanguage, { maximumFractionDigits: 1 });
    const size = n => (n > 0 && n < 104858 ? '<' + format.format(.1) : format.format(n / 1048576)) + bilingual(' МБ', ' MB');
    let total = 0, cache = 0;
    for (const row of storage?.rows ?? []) {
      const cells = $(`#storage-breakdown [data-folder="${row.folder}"]`).cells;
      text(cells[1], row.incomplete ? '—' : size(row.total));
      text(cells[2], row.incomplete ? '—' : size(row.cache));
      total += row.total;
      cache += row.cache;
    }
    if (storage) {
      const cells = $('#storage-breakdown tfoot tr').cells;
      const partial = storage.rows.some(row => row.incomplete);
      text(cells[1], partial ? '—' : size(total));
      text(cells[2], partial ? '—' : size(cache));
    }
    clearCache.disabled = clearingCache || !storage || (!cache && !storage.incomplete);
    const freed = storage?.clear ? bilingual('Освобождено: ', 'Freed: ') + size(storage.freed) : '';
    text($('#storage-status'), clearingCache ? bilingual('Очистка…', 'Clearing…')
      : !storage ? bilingual('Подсчёт…', 'Measuring…')
      : storage.incomplete ? bilingual('Часть файлов недоступна', 'Some files are unavailable')
      : storage.pending ? (freed ? freed + '. ' : '') + bilingual('Остаток кэша будет удалён при выходе', 'Remaining cache will be cleared on exit')
      : storage.clear ? freed
      : bilingual('Кэш сайтов: ', 'Site cache: ') + size(cache));
  }
  cacheExit.onclick = () => send('clearCacheOnExit', !state.clearCacheOnExit);
  const discord = $('#discord-presence'), discordActivity = $('#discord-activity');
  const discordTrack = $('#discord-track'), discordGithub = $('#discord-github');
  $('#discord-help').onclick = scheduleHint;
  const discordOptions = $('#discord-options'), discordService = $('#discord-service'), discordHeader = $('#discord-header');
  const discordIconOption = $('#discord-icon-option'), discordIcon = $('#discord-icon'), discordSpeed = $('#discord-speed');
  discord.onclick = () => send('discordPresence', !state.discordPresence);
  discordService.onclick = () => send('discordShowService', !state.discordShowService);
  discordHeader.onclick = () => send('discordServiceHeader', !state.discordServiceHeader);
  discordIcon.onclick = () => send('discordShowIcon', !state.discordShowIcon);
  discordSpeed.onclick = () => send('discordShowSpeed', !state.discordShowSpeed);
  const discordMessages = {
    off: ['выключен', 'off'],
    idle: ['ожидание трека', 'waiting for a track'],
    connecting: ['подключение…', 'connecting…'],
    offline: ['нет связи', 'offline'],
    error: ['ошибка', 'error'],
  };
  function showDiscordStatus() {
    const status = state.discordPresence ? state.discordStatus : 'off';
    const track = status === 'linked', github = track || status === 'project';
    const active = github || status === 'active';
    text(discordActivity, active ? bilingual('передан', 'sent') : bilingual(...(discordMessages[status] ?? discordMessages.idle)));
    discordActivity.parentElement.toggleAttribute('data-ok', active);
    discordActivity.parentElement.toggleAttribute('data-warning', status === 'offline' || status === 'error');
    const yes = bilingual('есть', 'yes'), no = bilingual('нет', 'no');
    text(discordTrack, track ? yes : no);
    text(discordGithub, github ? yes : no);
    discordTrack.parentElement.toggleAttribute('data-ok', track);
    discordGithub.parentElement.toggleAttribute('data-ok', github);
  }
  clearCache.onclick = () => {
    clearingCache = true;
    showStorage();
    send('storage', 'clear');
  };
  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting && !clearingCache) send('storage');
  }).observe($('#storage-settings'));

  function renderUpdate() {
    const { phase, version, edition, installable, progress } = state.update ?? {};
    const busy = phase === 'checking' || phase === 'downloading' || state.runtime?.phase === 'installing';
    const available = bilingual(`Доступна версия ${version}`, `Version ${version} available`);
    const status = {
      checking: bilingual('Проверяем обновления…', 'Checking for updates…'),
      current: bilingual('Новых версий нет', 'No updates available'),
      available,
      offline: bilingual('Не удалось связаться с GitHub', 'Could not reach GitHub'),
      downloading: progress === 100
        ? bilingual('Проверяем и устанавливаем…', 'Verifying and installing…')
        : bilingual(`Скачивание: ${progress}%`, `Downloading: ${progress}%`),
      invalid: bilingual('Файл не прошёл проверку', 'Package verification failed'),
      failed: bilingual('Не удалось обновить приложение', 'Update failed'),
    };
    text($('#app-version'), `LiveChanger ${state.version}${edition ? ' · ' + edition : ''}`);
    text($('#update-status'), status[phase] ?? bilingual('Обновления с GitHub', 'Updates from GitHub'));
    $('#updates').toggleAttribute('data-available', !!version);
    $('#update-link').hidden = !version;
    if (version) text($('#update-link'), `${available} ↓`);
    $('#check-update').disabled = busy;
    $('#install-update').hidden = !installable;
    $('#install-update').disabled = busy;
    $('#open-release').disabled = phase === 'downloading';
    const note = $('#update-note');
    note.hidden = !version || busy || installable;
    if (!note.hidden) text(note, bilingual('Эту версию можно скачать на GitHub.', 'This version is available on GitHub.'));
    if (state.runtime) renderRuntime(state.runtime, phase === 'downloading');
  }

  function renderRuntime({ active, installed, latest, phase, outdated, restart, certificateWarning }, appBusy) {
    const busy = phase === 'checking' || phase === 'installing' || appBusy;
    const version = restart ? installed : active;
    text($('#runtime-version'), `Microsoft Edge WebView2 · ${version || '—'}`);
    text($('#runtime-latest'), latest ? bilingual(`Последняя версия: ${latest}`, `Latest version: ${latest}`) : '');
    $('#runtime-update').toggleAttribute('data-available', outdated);
    $('#runtime-warning').hidden = !certificateWarning;
    $('#check-runtime').disabled = busy;
    const install = $('#install-runtime');
    install.hidden = !restart && (!outdated || phase === 'offline');
    install.disabled = busy;
    text(install, restart ? bilingual('Перезапустить', 'Restart') : bilingual('Перезапустить и обновить', 'Restart and update'));
    text($('#runtime-status'), phase === 'checking' ? bilingual('Проверяем версию на сайте Microsoft…', 'Checking the version on Microsoft’s site…')
      : phase === 'installing' ? bilingual('Обновляем WebView2. LiveChanger перезапустится…', 'Updating WebView2. LiveChanger will restart…')
      : restart && phase === 'failed' ? bilingual('Не удалось перезапустить LiveChanger. Откройте его заново.', 'Could not restart LiveChanger. Reopen it manually.')
      : restart ? bilingual(`Сейчас используется ${active}. Новая версия готова к запуску.`, `Using ${active}. The new version is ready.`)
      : phase === 'offline' ? bilingual('Не удалось проверить версию. Попробуйте позже или откройте сайт Microsoft.', 'Could not check the version. Try again later or visit Microsoft’s site.')
      : phase === 'invalid' ? bilingual('Подпись установщика не подтверждена. Установка отменена.', 'Could not verify the installer signature. Installation canceled.')
      : phase === 'failed' ? bilingual('Не удалось обновить WebView2. Установщик доступен на сайте Microsoft.', 'Could not update WebView2. Download the installer from Microsoft’s site.')
      : outdated ? bilingual('Обновление затронет и другие приложения с WebView2.', 'This update also applies to other apps using WebView2.')
      : latest && installed ? bilingual('Установлена актуальная версия.', 'WebView2 is up to date.')
      : bilingual('Движок интерфейса и встроенных сайтов.', 'The browser engine for the interface and built-in sites.'));
  }

  function showBuffer(audio) {
    if (bufferMeter.hidden) return;
    const seconds = audio.delay == null ? '0' : audio.delay.toFixed(1);
    const delay = bilingual(`${seconds.replace('.', ',')} с`, `${seconds} s`);
    for (const label of bufferDelays) text(label, delay);
    for (const label of bufferFills) text(label, `${audio.queue ?? 0}%`);
  }
  let labelSignature;
  function render() {
    if (!state) return;
    const { audio, devices, media, error } = state;
    lyrics.update(media);
    updateQueue(media);
    windowButton();
    const choose = bilingual('Не выбрано', 'Not selected');
    $('#mode').value = audio.byProcess ? 'app' : 'system';
    $('#music-mode').value = audio.directSelected ? 'direct' : 'capture';
    const spotify = media.service === 'spotify';
    $('#music-mode').closest('label').hidden = spotify && audio.byProcess;
    $('#music-mode').disabled = spotify || !audio.idle || !audio.byProcess || !media.embedded;
    $('#process-row').hidden = !devices.needsProcess;
    $('#cable-row').hidden = audio.byProcess;
    $('#capture-lock .icon').hidden = audio.idle;
    text($('#capture-lock span'), audio.idle
      ? audio.canStart && !audio.resuming
        ? bilingual('Нажмите «Старт», чтобы включить обработку звука.', 'Press Start to turn on audio processing.')
        : startHint(audio, devices)
      : audio.starting ? startHint(audio, devices)
      : bilingual('Нажмите «Стоп», чтобы сменить режим, источник или выход.',
          'Click Stop to change the mode, source or output.'));
    for (const selector of ['#mode', '#process', '#cable', '#refresh-devices'])
      $(selector).disabled = !audio.idle;
    $('#output').disabled = !audio.idle || !devices.endpoints.length;
    const serviceName = devices.service === 'spotify' ? 'Spotify' : devices.service === 'soundcloud' ? 'SoundCloud'
      : devices.service === 'vk' ? bilingual('VK Музыка', 'VK Music') : bilingual('Яндекс Музыка', 'Yandex Music');
    const embeddedName = serviceName + bilingual(['soundcloud', 'spotify'].includes(devices.service) ? ' (встроенный)' : ' (встроенная)', ' (built-in)');
    populate('#process', devices.processes.map((item) =>
      item.embedded ? { id: item.id, name: embeddedName } : item), audio.source, choose);
    const outputs = id => id && !devices.endpoints.some(item => item.id === id)
      ? [{ id, name: bilingual('Устройство недоступно', 'Device unavailable') }, ...devices.endpoints]
      : devices.endpoints;
    populate('#cable', outputs(audio.cable), audio.cable, choose);
    populate('#output', outputs(audio.output), audio.output, devices.endpoints.length || audio.output
      ? null : bilingual('Нет устройств вывода', 'No output devices'));
    const players = devices.sessions.map((item) => ({
      id: item.id, embedded: item.embedded, name: item.embedded ? embeddedName : item.name.replace(/\.exe$/i, ''),
    }));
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
    const noPlayer = !media.linked && !devices.session && !(audio.byProcess && audio.source);
    updatePicker(players, noPlayer || media.awaitingTrack);
    $('.source-hint').hidden = !noPlayer;
    if (
      quickSelection &&
      (quickSelection === devices.session || (quickSelection === 'manual' && devices.manualSource))
    ) {
      quickSelection = null;
      if (devices.needsProcess && !audio.source) openAudioSettings();
    }
    const pauseBehavior = $('#pause-behavior');
    pauseBehavior.value = audio.pauseBehavior ?? 'keep';
    pauseBehavior.disabled = !audio.byProcess || audio.directSelected;
    text($('#pause-note'), audio.directSelected
      ? bilingual('Паузой управляет сам сервис.', 'The music service handles pauses.')
      : !audio.byProcess
      ? bilingual('Доступно при захвате одного приложения.', 'Available when capturing a single app.')
      : pauseBehavior.value === 'compensate'
        ? bilingual('При паузе в LiveChanger плеер вернётся к услышанной позиции. Если перемотка недоступна, очередь сохранится.',
            'Pausing in LiveChanger seeks back to the position you heard. If seeking is unavailable, the queue is kept.')
        : pauseBehavior.value === 'reset'
          ? bilingual('При паузе в LiveChanger накопленный звук будет пропущен.',
              'Pausing in LiveChanger skips the queued audio.')
          : bilingual('При паузе в LiveChanger накопленный звук и задержка сохранятся.',
              'Pausing in LiveChanger keeps the queued audio and delay.'));
    $('#track-behavior').value = audio.trackBehavior;
    $('#limit-behavior').value = audio.limitBehavior;
    $('#track-behavior').disabled = $('#limit-behavior').disabled = audio.directSelected;
    $('#online-artwork').value = state.onlineArtwork ? 'auto' : 'windows';
    cacheExit.ariaChecked = String(!!state.clearCacheOnExit);
    discord.ariaChecked = String(!!state.discordPresence);
    discordOptions.hidden = !state.discordPresence;
    discordService.ariaChecked = String(!!state.discordShowService);
    discordHeader.ariaChecked = String(!!state.discordServiceHeader);
    discordIconOption.hidden = !state.discordServiceHeader;
    discordIcon.ariaChecked = String(!!state.discordShowIcon);
    discordSpeed.ariaChecked = String(!!state.discordShowSpeed);
    showDiscordStatus();
    if (storageLanguage !== language.value) showStorage();
    const help = startHint(audio, devices);
    const label = audio.starting ? '…' : audio.capturing || audio.directMusic || audio.resuming
      ? bilingual('Стоп', 'Stop') : bilingual('Старт', 'Start');
    for (const start of [$('#start'), $('#settings-start')]) {
      start.disabled = audio.starting || !(audio.capturing || audio.directMusic || audio.canStart || audio.resuming);
      text(start, label);
      if (hintTarget === start && $('#start-help').textContent !== help) hideHint();
    }
    text($('#start-help'), help);
    $('#reset').disabled = !audio.canReset;
    const showTip = !audio.resuming && audio.firstStart && audio.canStart;
    $('#start-tip').hidden = !showTip;
    bufferMeter.hidden = audio.directSelected || audio.directMusic || audio.resuming || showTip;
    $('#reset').setAttribute('aria-describedby', audio.directSelected ? 'music-mode-help' : 'reset-help');
    showBuffer(audio);
    text($('#effect-status'), audio.musicEffectsFailed
      ? bilingual('Не удалось подключить эффекты. Выберите «Захват с эффектами».', 'Effects unavailable. Choose “Capture with effects”.')
      : audio.bassPreview ? bilingual('Бас · Прослушивание на 1×', 'Bass · Preview at 1×')
      : audio.directMusic ? (spotify ? bilingual('Spotify · Скорость и эффекты', 'Spotify · Speed and effects')
        : media.service === 'soundcloud' ? bilingual('SoundCloud · Напрямую', 'SoundCloud · Direct')
        : media.service === 'vk' ? bilingual('VK Музыка · Напрямую', 'VK Music · Direct')
        : bilingual('Яндекс Музыка · Напрямую', 'Yandex Music · Direct'))
      : audio.capturing
      ? audio.paused ? bilingual('Пауза', 'Paused') : bilingual('Захват включён', 'Capture active')
      : audio.waitingForPlayback ? bilingual('Обработка включится при воспроизведении.', 'Processing will start with playback.')
      : audio.starting || audio.resuming ? help
      : audio.canStart ? bilingual('Нажмите «Старт» внизу, чтобы включить обработку звука.', 'Press Start below to turn on audio processing.')
      : help.split('\n')[0]);
    text($('#diagnostic'), devices.waitingForAudio
      ? bilingual('Ожидание звука от плеера', 'Waiting for player audio')
      : localized(audio.diagnostic));
    renderUpdate();
    showArtworkStatus(media.artworkStatus);
    const engine = engineLabels[audio.engine];
    const engineText = audio.starting ? bilingual('Запускается…', 'Starting…')
      : audio.directMusic && spotify ? bilingual('Скорость и эффекты', 'Speed and effects')
      : audio.directMusic ? bilingual('Напрямую', 'Direct')
      : audio.bassPreview ? bilingual('Прослушивание баса', 'Bass preview')
      : audio.waitingForPlayback ? bilingual('Готова к воспроизведению', 'Ready for playback')
      : audio.resuming ? bilingual('Ожидание источника', 'Waiting for source')
      : audio.idle ? bilingual('Не запущена', 'Not running')
      : audio.paused ? bilingual('На паузе', 'Paused')
      : bilingual(...(engine ?? engineLabels.Playing));
    const actualText = audio.actual == null || audio.paused ? '' : ` · x${audio.actual.toFixed(2)}`;
    const resetText = audio.resets ? ` · ${bilingual('автосбросов', 'auto-resets')}: ${audio.resets}` : '';
    text($('#engine'), engineText + actualText + resetText);
    const title = media.title || (media.awaitingTrack ? serviceName : '') ||
      (noPlayer ? bilingual('Веб-плеер', 'Web player') : bilingual('Нет трека', 'No track'));
    if (titleText.textContent !== title) {
      titleText.textContent = title;
      if (titleScroll) titleScroll.currentTime = 0;
    }
    text(
      $('.track p'),
      media.artist ||
        (media.loadingPlayer ? bilingual('Загрузка…', 'Loading…')
          : spotify && media.loginRequired ? bilingual('Войдите в Spotify в «Сервисах»', 'Sign in to Spotify in Services')
          : media.needsTrack ? bilingual('Выберите трек в «Сервисах»', 'Choose a track in Services')
          : media.awaitingTrack && media.canPlay ? bilingual('Нажмите ▶ для воспроизведения', 'Press ▶ to play')
          : !media.linked
          ? audio.source && audio.byProcess
            ? bilingual('Нет данных от плеера', 'No player metadata')
            : bilingual('Откройте «Сервисы»', 'Open Services')
          : media.waiting
            ? bilingual('Ожидание метаданных очереди', 'Waiting for queued track information')
            : bilingual('Исполнитель не указан', 'Unknown artist')),
    );
    play.disabled = !media.canPlay;
    seek.disabled = !media.canSeek;
    const seekHint = seek.parentElement;
    const reason = media.seekBlocked;
    const message = reason === 'queued'
      ? bilingual('В буфере ещё звучит предыдущий трек.\nПеремотка вернётся в начале нового.',
          'You still hear the previous track.\nSeeking resumes when the next one starts.')
      : reason === 'unsupported'
        ? bilingual('Плеер не поддерживает перемотку этого трека.', 'The player does not support seeking in this track.')
        : reason === 'duration'
          ? bilingual('Плеер ещё не сообщил длительность трека.', 'The player has not reported the track length yet.')
          : reason === 'waiting' || (reason === 'empty' && media.linked)
            ? bilingual('Ожидаем данные от плеера.', 'Waiting for playback information.')
            : reason === 'empty' ? bilingual('Сначала выберите плеер.', 'Select a player first.') : '';
    if ((seekHint.dataset.hint || '') !== message) {
      if (hintTarget === seekHint) hideHint();
      if (message) seekHint.dataset.hint = message;
      else delete seekHint.dataset.hint;
      seek.ariaDescription = message;
    }
    $('[data-skip="-1"]').disabled = !media.canPrevious;
    $('[data-skip="1"]').disabled = !media.canNext;
    $('#shuffle-button').disabled = !media.canShuffle;
    $('#repeat-button').disabled = !media.canRepeat;
    $('#shuffle-button').setAttribute('aria-pressed', media.shuffle);
    $('#repeat-button').setAttribute('aria-pressed', media.repeat);
    $('#repeat-button').toggleAttribute('data-one', media.repeatOne);
    $('#repeat-button').setAttribute('aria-label', media.repeatOne ? bilingual('Повтор трека', 'Repeat track')
      : media.embedded && media.repeat ? bilingual('Повтор очереди', 'Repeat queue') : bilingual('Повтор', 'Repeat'));
    const vk = media.service === 'vk', soundCloud = media.service === 'soundcloud';
    const like = $('#like-button'), dislike = $('#dislike-button'), mix = $('#mix-button');
    mix.hidden = !vk && !soundCloud && !spotify;
    mix.disabled = !media.mix;
    mix.setAttribute('aria-label', spotify ? bilingual('Радио по треку', 'Song radio') : soundCloud ? bilingual('Станция по треку', 'Track station')
      : bilingual('Микс по треку', 'Track mix'));
    dislike.hidden = media.service !== 'yandex';
    dislike.disabled = !media.dislike;
    dislike.setAttribute('aria-pressed', media.dislike === 2);
    like.disabled = !media.like || !!media.loginRequired;
    like.setAttribute('aria-pressed', media.like === 2);
    like.setAttribute('aria-label', vk
      ? media.like === 2 ? bilingual('Убрать из моей музыки', 'Remove from My music')
        : bilingual('Добавить в мою музыку', 'Add to My music')
      : likeLabel(media.like === 2, media.loginRequired));
    for (const button of [like, mix]) {
      const hint = !button.disabled ? '' : spotify && media.loginRequired
        ? bilingual('Войдите в Spotify в «Сервисах».', 'Sign in to Spotify in Services.')
        : spotify && button === mix ? bilingual('Радио недоступно для этого трека.', 'Song radio is unavailable for this track.')
        : (noPlayer || media.awaitingTrack) && button === like
        ? bilingual('Включите трек в «Сервисах», чтобы поставить лайк.', 'Play a track in Services to like it.')
        : vk ? (media.siteTrack
        ? bilingual('LiveChanger не нашёл эту кнопку в плеере VK.', 'LiveChanger could not find this control in the VK player.')
        : bilingual('Ожидаем совпадения трека с плеером VK.', 'Waiting for the track to match the VK player.'))
        : button !== like || media.loginRequired ? ''
        : !media.embedded ? bilingual('Лайки недоступны при захвате внешнего плеера.', 'Likes are unavailable for external players.')
        : reason === 'queued' ? bilingual('В буфере ещё звучит предыдущий трек.', 'You still hear the previous track.')
        : bilingual('Лайк недоступен для текущего трека.', 'Liking is unavailable for this track.');
      if (hint !== (button.dataset.hint || '')) {
        if (hintTarget === button) hideHint();
        if (hint) button.dataset.hint = hint;
        else delete button.dataset.hint;
      }
    }
    icon(play, media.playing ? '#pause' : '#play');
    text($('#duration'), timecode(media.duration));
    $('#retry-audio').hidden = !audio.retry;
    if (!audio.retry) delete alarm.dataset.dismissed;
    const retry = audio.retry && !error && !alarm.dataset.dismissed;
    showError(localized(retry ? audio.diagnostic : error), retry);
    showVolume();
  }

  desktopLabels = render;
  function setPosition(media) {
    const now = performance.now();
    const identity = JSON.stringify([media.lyricsKey, media.title, media.artist, media.duration]);
    const sameTrack = identity === playlist.identity;
    if (media.service !== 'spotify' || !sameTrack || pendingSeek || !media.pace || media.pace !== playlist.pace)
      playlist.lastHeard = undefined;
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
      const close = sameTrack && media.pace > 0 && media.pace === playlist.pace &&
        Math.abs(estimate - media.position) < (state.audio.directMusic ? 0.06 : 0.35);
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
    let heard = scrub
      ? (current * duration) / 10000
      : Math.max(0, Math.min(duration, position + (Math.max(0, time - at) * pace) / 1000));
    // Keep a late progress sample from briefly lighting the preceding word.
    if (!scrub && !pendingSeek && pace > 0 && state.media.service === 'spotify') {
      if (heard < playlist.lastHeard && playlist.lastHeard - heard < 0.6) heard = playlist.lastHeard;
      playlist.lastHeard = heard;
    } else playlist.lastHeard = undefined;
    if (!scrub) seekSlider.follow(duration ? (10000 * heard) / duration : 0);
    const words = lyrics.follow(heard);
    const stamp = timecode(heard);
    if (stamp !== positionLabel) {
      text(elapsed, stamp);
      seek.setAttribute('aria-valuetext', stamp);
      positionLabel = stamp;
    }
    return pace > 0 && heard < duration && (words ? 'words' : true);
  };

  function playerMusic(action, amount) {
    const media = state.media;
    if (action === 'mix' || (action === 'like' && media.service !== 'yandex'))
      send('playerMusic', {action, key: media.musicKey, title: media.title, artist: media.artist,
        identity: media.siteTrack, liked: action === 'like' ? media.like !== 2 : undefined});
    else send('playerMusic', {action, key: media.musicKey, amount});
  }
  let lastGain = -Infinity;
  desktopCommand = (action, value) => {
    if (action === 'dragVolume') {
      if (state?.media.embedded && performance.now() - lastGain >= 36) {
        lastGain = performance.now();
        playerMusic('volume', value);
      }
      return;
    }
    if (action === 'mutePlayer') {
      if (!state) return;
      pendingVolume = null;
      if (state.media.embedded) return playerMusic('mute');
    } else if (action === 'speed') {
      if (requestedSpeed === value) return;
      requestedSpeed = value;
    } else if ((action === 'seek' || action === 'seekLyric') && playlist.duration) {
      const position = action === 'seekLyric' ? value.time : (value * playlist.duration) / 10000;
      if (action === 'seek' && seekSlider.dragging) lyrics.follow(position);
      pendingSeek = { position, until: performance.now() + 1400 };
      Object.assign(playlist, { position, at: performance.now(), pace: 0 });
      wakeFrame();
    } else if (action === 'volume') {
      pendingVolume = { value, until: performance.now() + 2000 };
      if (state.media.embedded) return playerMusic(action, value);
    }
    send(action, value);
  };

  setCompact(!appearance.expanded);
  showRate();
  seek.disabled = volume.disabled = true;
  artImage.src = 'cover-empty.svg';
  // The catalog and the site never show together. Reuse two small canvases
  // instead of exceeding Chromium's context limit and evicting the main nav.
  const siteLayers = new Map([
    [$('#wave-reset'), $('.catalog-wing')],
    [$('#artist-tracks'), $('.site-wing')],
  ]);
  // Reserve a context for liquid lyrics. All effect headings share two
  // canvases, so the outgoing heading keeps its last frame while fading.
  const banners = $$('.effect-panel > .effect-banner');
  for (const panel of $$('.tab-strip:not(.music-tools *), .audio, .effect-banner:not(.effect-panel > *)')) {
    const surface = startMarble(panel, siteLayers.get(panel));
    if (surface) marbles.push(surface);
  }
  let activeBanner, front = 0;
  const layers = banners.map(panel => panel.querySelector('.glass-layer'));
  for (const index of [0, 1]) {
    const surface = startMarble(banners[index], null, () => {
      const current = banners.findIndex(panel => panel.parentElement.classList.contains('active'));
      if (current !== activeBanner) {
        activeBanner = current;
        front = 1 - front;
      }
      if (index === front) return layers[current];
    });
    if (surface) marbles.push(surface);
  }
  const glow = document.createElement('div');
  glow.className = 'app-glow';
  glow.setAttribute('aria-hidden', 'true');
  app.prepend(glow);
  const playerTints = [glow, $('header'), $('.stage'), $('.audio')];
  const siteTints = [$('.site-light'), $('header'), $('.music-tools'), $('#service-picker'), $('.music-site'), $('.audio')];
  const motion = $('#background-motion');
  const pattern = $('#marble-pattern');
  const crystalSettings = connectBismuth(app);
  pattern.value = appearance.marblePattern ?? 'onyx';
  if (!pattern.value) pattern.value = 'onyx';
  loadMarble(pattern.value);
  pattern.onchange = () => {
    loadMarble(pattern.value);
    saveAppearance();
  };
  const rate = $('#animation-rate'), customFps = $('#custom-fps');
  rate.value = appearance.animationRate ?? 'display';
  if (!rate.value) rate.value = 'display';
  if (Number.isInteger(appearance.customFps)) customFps.value = appearance.customFps;
  if (!customFps.validity.valid) customFps.value = customFps.defaultValue;
  let fps = customFps.valueAsNumber;
  function applyRate() {
    const custom = rate.value === 'custom';
    $('#custom-rate').hidden = !custom;
    setAnimationLimit(custom ? fps : Number(rate.value) || 0);
  }
  applyRate();
  const glass = connectGlass(app);
  const theme = $('#theme'),
    accent = $('#accent-color');
  const neutral = [146, 146, 152];
  const glowButton = $('#music-glow');
  let coverTint = neutral, siteTint, appliedTint, waveActive = false;
  let followGlow = appearance.siteGlow !== false;
  glowButton.setAttribute('aria-pressed', followGlow);
  glowButton.onclick = () => {
    followGlow = !followGlow;
    glowButton.setAttribute('aria-pressed', followGlow);
    applyTheme();
    saveAppearance();
  };
  new MutationObserver(() => {
    if (siteTint || speedPanel.hasAttribute('data-site')) applyTheme();
  }).observe(speedPanel, { attributeFilter: ['data-site'] });
  theme.value = ['dark', 'custom'].includes(appearance.theme) ? appearance.theme : 'cover';
  const startupTab = $('#startup-tab');
  startupTab.value = tabs.some(tab => tab.dataset.view === appearance.startupTab) ? appearance.startupTab : 'player';
  const startupService = $('#startup-service');
  startupService.value = ['spotify', 'vk', 'soundcloud'].includes(appearance.startupService) ? appearance.startupService : 'yandex';
  if (/^#[0-9a-f]{6}$/i.test(appearance.accent)) accent.value = appearance.accent;
  saveAppearance = () => {
    send('appearance', {
      language: language.value,
      startupTab: startupTab.value,
      startupService: startupService.value,
      theme: theme.value,
      accent: accent.value,
      motion: motion.value === 'on',
      marblePattern: pattern.value,
      ...crystalSettings(),
      animationRate: rate.value,
      customFps: fps,
      glass,
      expanded: !player.classList.contains('compact'),
      lyricsEnabled: lyrics.preferred,
      soundCloudLyrics: lyrics.soundCloud,
      spotifyLyrics: lyrics.spotify,
      vkLyrics: lyrics.vk,
      windowsLyrics: lyrics.windows,
      lyricSources: lyrics.sources,
      lyricsAutoLayout: lyrics.autoLayout,
      speedPresets: presets.map((button) => Number(button.value)),
      detailedReverb: $('#reverb-detailed').getAttribute('aria-pressed') === 'true',
      detailedBass: $('#bass-detailed').getAttribute('aria-pressed') === 'true',
      servicesCollapsed: $('#services').hasAttribute('data-collapsed'),
      siteGlow: followGlow,
    });
  };
  language.addEventListener('change', saveAppearance);
  startupTab.onchange = saveAppearance;
  startupService.onchange = saveAppearance;
  rate.onchange = () => {
    applyRate();
    saveAppearance();
  };
  customFps.onchange = () => {
    const value = Math.round(customFps.valueAsNumber);
    if (Number.isFinite(value)) fps = Math.max(+customFps.min, Math.min(+customFps.max, value));
    customFps.value = fps;
    applyRate();
    saveAppearance();
  };
  customFps.onkeydown = event => {
    if (event.key === 'Escape') customFps.value = fps;
    if (event.key === 'Enter' || event.key === 'Escape') customFps.blur();
  };
  const scMode = $('#sc-mode'), scProxy = $('#sc-proxy'), scApply = $('#sc-apply');
  let scSaved = window.savedSoundCloud || { mode: 'auto', proxy: '' };
  let scStatus = 'closed', scInvalid = false;
  scMode.value = scSaved.mode;
  scProxy.value = scSaved.proxy;
  function showConnection() {
    const custom = scMode.value === 'proxy';
    $('#sc-endpoint').hidden = !custom;
    scApply.hidden = scStatus !== 'failed' && scMode.value === scSaved.mode && (!custom || scProxy.value.trim() === scSaved.proxy);
    text(scApply, scStatus === 'closed' ? bilingual('Сохранить', 'Save') :
      bilingual('Переподключить', 'Reconnect'));
    text($('#sc-note'), {
      auto: bilingual('Сначала напрямую, при ошибке — через ByeDPI.',
        'Try a direct connection first, then ByeDPI if it fails.'),
      direct: bilingual('Обычное подключение без ByeDPI.', 'Use the regular connection without ByeDPI.'),
      builtin: bilingual('ByeDPI работает на этом компьютере, только пока открыт SoundCloud.',
        'ByeDPI runs on this computer only while SoundCloud is open.'),
      proxy: bilingual('HTTP или SOCKS5 без пароля. Например, http://127.0.0.1:8080',
        'HTTP or SOCKS5 without authentication. Example: http://127.0.0.1:8080'),
    }[scMode.value]);
    text($('#sc-status'), scInvalid ? bilingual('Проверьте протокол, адрес и порт.', 'Check the protocol, address and port.') : {
      closed: '',
      connecting: bilingual('Подключаемся…', 'Connecting…'),
      retry: bilingual('Пробуем через ByeDPI…', 'Retrying with ByeDPI…'),
      direct: bilingual('Подключено напрямую', 'Connected directly'),
      builtin: bilingual('Подключено через ByeDPI', 'Connected via ByeDPI'),
      proxy: bilingual('Подключено через свой прокси', 'Connected via custom proxy'),
      failed: bilingual('Не удалось подключиться. Попробуйте другой режим.', 'Connection failed. Try another mode.'),
    }[scStatus]);
  }
  scMode.onchange = scProxy.oninput = () => { scInvalid = false; showConnection(); };
  scApply.onclick = () => send('soundCloudConnection', {
    mode: scMode.value, proxy: scMode.value === 'proxy' ? scProxy.value.trim() : scSaved.proxy,
  });
  scProxy.onkeydown = e => { if (e.key === 'Enter' && !scApply.hidden) scApply.click(); };
  language.addEventListener('change', showConnection);
  showConnection();
  function applyTheme() {
    const custom = theme.value === 'custom';
    const onSite = speedPanel.hasAttribute('data-site');
    const wave = followGlow && onSite && siteTint;
    const tint = wave || (custom
      ? accent.value
          .slice(1)
          .match(/../g)
          .map((hex) => parseInt(hex, 16))
      : theme.value === 'dark'
        ? neutral
        : coverTint);
    app.dataset.theme = theme.value;
    app.toggleAttribute('data-site-glow', !!wave);
    $('#accent-row').hidden = !custom;
    text($('#accent-hex'), accent.value.toUpperCase());
    if (onSite && $('#services').hasAttribute('data-vk')) {
      // Only VK has a tinted inset around its native view.
      const [r, g, b] = tint.map((channel, i) => Math.round(channel * .24 + [15, 14, 19][i]));
      $('#music-frame').style.setProperty('--vk-rim', `rgb(${r} ${g} ${b})`);
      send('musicRim', (r << 16) | (g << 8) | b);
    }
    const color = `rgb(${tint.join(' ')})`;
    // A theme or cover can reveal the animated background without changing its tint.
    if (!wave && backgroundFrame) wakeFrame();
    if (appliedTint === color && waveActive === !!wave) return;
    appliedTint = color;
    // Keep recurring Vibe changes out of the player, lyrics and catalog.
    // Even a single inherited change can start transitions on hidden rows.
    if (wave || waveActive) {
      for (const region of siteTints) region.style.setProperty('--tone', wave ? color : '');
    }
    waveActive = !!wave;
    if (!wave) app.style.setProperty('--tone', color);
    const surfaces = onSite ? [glow, ...siteTints] : player.classList.contains('active') ? playerTints : [app];
    for (const region of surfaces) {
      for (const animation of region.getAnimations({ subtree: region !== app })) {
        if (animation.transitionProperty && animation.currentTime === 0 &&
            ['--tone', 'color', 'background-color', 'stroke', 'fill', 'box-shadow'].includes(animation.transitionProperty)) {
          // My Vibe can change colour again before the previous fade finishes.
          syncTransition(animation, transitions, !!wave);
        }
      }
    }
    tintMarble(tint, !!wave);
  }
  theme.onchange = () => {
    applyTheme();
    saveAppearance();
  };
  accent.oninput = applyTheme;
  accent.onchange = saveAppearance;
  applyTheme();
  motion.value = appearance.motion === false ? 'off' : 'on';
  // Sample the original keyframes on the shared clock. Independently running
  // compositor animations otherwise redraw the entire window at monitor Hz.
  function syncMotion() {
    app.toggleAttribute('data-motion', motion.value === 'on');
    const layers = glow.getAnimations({ subtree: true })
      .filter((a) => a.animationName === 'drift' || a.animationName === 'light-pool');
    backgroundFrame = layers.length ? (tick) => {
      if (app.hasAttribute('data-site-glow') || (app.dataset.theme === 'cover' && !app.hasAttribute('data-art'))) return false;
      for (const layer of layers) layer.currentTime = tick;
      return true;
    } : null;
    wakeFrame();
  }
  syncMotion();
  reduceMotion.addEventListener('change', syncMotion);
  motion.onchange = () => {
    syncMotion();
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
    for (const animation of canvas.getAnimations()) {
      if (animation.animationName === 'color-flow') syncTransition(animation);
    }
    // A rapid second skip should continue from the visible blend, not a flat tint.
    const finish = () => {
      while (canvas.previousElementSibling) canvas.previousElementSibling.remove();
    };
    canvas.addEventListener('animationend', finish, { once: true });
    canvas.addEventListener('animationcancel', finish, { once: true });
  }
  // Compare the visible square crops, not the source dimensions. Two
  // editions can have identical frames but slightly different margins.
  function coverOffset(old, next) {
    const size = 160;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    function sample(image) {
      const w = image.naturalWidth, h = image.naturalHeight, edge = Math.min(w, h);
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(image, (w - edge) / 2, (h - edge) / 2, edge, edge, 0, 0, size, size);
      const { data } = ctx.getImageData(0, 0, size, size);
      const gray = new Uint8Array(size * size);
      for (let i = 0; i < gray.length; i++)
        gray[i] = (data[4 * i] + 2 * data[4 * i + 1] + data[4 * i + 2]) >> 2;
      return gray;
    }
    const a = sample(old), b = sample(next);
    function error(x, y) {
      let sum = 0;
      for (let row = 16; row < size - 16; row += 4)
        for (let col = 16; col < size - 16; col += 4) {
          const i = row * size + col;
          sum += Math.abs(a[i] - b[i + y * size + x]);
        }
      return sum / 1024;
    }
    const baseline = error(0, 0);
    if (baseline < 2) return null;
    let best = baseline, dx = 0, dy = 0;
    for (let y = -8; y <= 8; y++)
      for (let x = -8; x <= 8; x++) {
        const score = error(x, y);
        if (score < best) {
          best = score;
          dx = x;
          dy = y;
        }
      }
    // A different illustration or an ambiguous match should just dissolve.
    if (best > 16 || best > baseline * 0.72) return null;
    return [100 * dx / size, 100 * dy / size];
  }

  function blendArtwork(old, next, upgrade) {
    const offset = upgrade && coverOffset(old, next);
    const timing = { duration: upgrade ? 860 : 480, easing: 'ease-in-out', fill: 'both' };
    old.className = 'outgoing';
    const from = { opacity: 1 }, to = { opacity: 0 };
    let aligned;
    if (offset) {
      // Move both pictures together, so details coincide throughout the
      // dissolve. The untransformed HD image fills the narrow exposed edge.
      const [x, y] = offset;
      const zero = 'translate(0%, 0%)';
      from.transform = zero;
      to.transform = `translate(${x}%, ${y}%)`;
      aligned = next.cloneNode();
      aligned.className = 'outgoing';
      old.before(aligned);
      // Fade the last, nearly aligned pixels too: a skip may have already
      // replaced the image underneath by the time this animation finishes.
      syncTransition(aligned.animate([
        { transform: `translate(${-x}%, ${-y}%)`, opacity: 1 },
        { offset: 0.8, opacity: 1 },
        { transform: zero, opacity: 0 },
      ], timing));
    }
    const fade = old.animate([from, to], timing);
    syncTransition(fade);
    fade.onfinish = fade.oncancel = () => {
      old.remove();
      aligned?.remove();
    };
  }

  let coverTrack, emptyTimer, loadingCover;
  async function loadArtwork(src, track) {
    const next = new Image();
    loadingCover = next;
    next.alt = '';
    next.draggable = false;
    next.src = src;
    try {
      await next.decode();
    } catch {
      if (loadingCover !== next || !src.startsWith('data:')) return;
      artworkDisplayError = true;
      showArtworkStatus(state?.media.artworkStatus);
      if (track !== coverTrack) loadArtwork('cover-empty.svg');
      return;
    }
    if (loadingCover !== next) return;
    const old = artImage;
    const available = src.startsWith('data:image/');
    const upgrade = available && track === coverTrack && old.src.startsWith('data:image/') &&
      Math.min(next.naturalWidth, next.naturalHeight) > Math.min(old.naturalWidth, old.naturalHeight);
    coverTrack = track;
    if (old.src !== next.src) {
      // Keep the actual decoded thumbnail in place until the HD frame is ready.
      artImage = next;
      cover.prepend(next);
      if (old.complete && old.naturalWidth && !reduceMotion.matches) blendArtwork(old, next, upgrade);
      else old.remove();
    }
    artworkResolution = available ? `${artImage.naturalWidth}×${artImage.naturalHeight}` : '';
    showArtworkStatus(state?.media.artworkStatus);
    if (old === artImage) return;
    coverTint = available ? artworkTone(artImage) : neutral;
    if (available) blurredCover(artImage);
    app.toggleAttribute('data-art', available);
    if (theme.value === 'cover') applyTheme();
  }

  let viewportTick;
  // Post back after style, layout and paint, without waiting another refresh interval.
  const painted = new MessageChannel();
  painted.port1.onmessage = ({ data }) => send('present', data);
  let viewport;
  function layoutViewport() {
    if (!viewport) return;
    const root = document.documentElement;
    root.toggleAttribute('data-sizing', viewport.sizing);
    root.style.setProperty('--pixel', `${1 / devicePixelRatio}px`);
    root.style.setProperty('--view-w', `${viewport.width / devicePixelRatio}px`);
    root.style.setProperty('--view-h', `${viewport.height / devicePixelRatio}px`);
  }
  window.addEventListener('resize', layoutViewport);
  const { receive: musicMessage, isLiked } = connectServices(send, timecode);
  bridge.addEventListener('message', ({ data }) => {
    if (data.type === 'hotkeys') {
      hotkeys(data);
    } else if (data.type === 'hotkeySpeed') {
      requestedSpeed = data.speed;
      speed.value = data.speed;
      speed.dispatchEvent(new Event('input'));
    } else if (data.type === 'storage') {
      if (clearingCache && !data.clear) return;
      storage = data;
      clearingCache = false;
      showStorage();
    } else if (data.type === 'soundCloudSettings') {
      scInvalid = !data.connection;
      if (!scInvalid) {
        scSaved = data.connection;
        scProxy.value = scSaved.proxy;
      }
      showConnection();
    } else if (data.type === 'soundCloudStatus') {
      scStatus = data.status;
      showConnection();
    } else if (data.type === 'syncLyrics') {
      lyrics.receive(data);
    } else if (['lyricCache', 'lyricChoice', 'lyricResults'].includes(data.type)) {
      lyrics.handle(data);
    } else if (data.type === 'upNext') {
      showQueue(data);
    } else if (data.type === 'queuePlayed' && data.id === queueId) {
      closeQueue();
    } else if (data.type === 'queueFailed' && data.id === queueId && !queuePanel.hidden) {
      queueError();
    } else if (data.type === 'upNextCover' && data.id === queueId && !queuePanel.hidden) {
      for (const index of data.indices) {
        const cover = queueRows[index]?.item.querySelector('img');
        if (cover) cover.src = data.image;
      }
    } else if (data.type === 'musicGlow') {
      siteTint = data.rgb;
      if (followGlow && speedPanel.hasAttribute('data-site')) applyTheme();
    } else if (data.type.startsWith('music')) {
      if (siteTint && (data.type === 'musicSiteClosed' || (data.type === 'musicSite' && data.failed))) {
        siteTint = null;
        applyTheme();
      }
      musicMessage(data);
      if (!queuePanel.hidden && catalogQueue && queueRows.length && ['musicFavoriteIds', 'musicLike', 'musicAccount'].includes(data.type)) {
        for (const row of queueRows) queueLike(row);
        if (data.type === 'musicLike' && queueEdit?.action === 'like' && queueEdit.trackId === data.id) {
          if (data.confirmed) finishEdit();
          else queueError();
        }
      }
    } else if (data.type === 'window') {
      app.toggleAttribute('data-native-drag', data.nativeDrag);
      maximized = data.maximized;
      if (minimized !== data.minimized) {
        minimized = data.minimized;
        if (minimized) setVolumePopup(false);
        visibilityChanged();
      }
      app.toggleAttribute('data-maximized', maximized);
      windowButton();
    } else if (data.type === 'viewport') {
      // The WebView surface extends past the window only during native edge drags.
      cancelAnimationFrame(viewportTick);
      viewport = data;
      if (data.sizing) {
        viewportTick = requestAnimationFrame(() => {
          layoutViewport();
          if (data.frame) painted.port2.postMessage(data.frame);
        });
      } else layoutViewport();
    } else if (data.type === 'artwork') {
      // Windows can send the new title before its thumbnail is decoded.
      clearTimeout(emptyTimer);
      loadingCover = null;
      artworkDisplayError = false;
      artworkResolution = '';
      showArtworkStatus(state?.media.artworkStatus);
      if (data.artwork) loadArtwork(data.artwork, JSON.stringify([state?.media.title, state?.media.artist]));
      else if (state?.media.title) emptyTimer = setTimeout(() => loadArtwork('cover-empty.svg'), state.media.service === 'vk' ? 180 : 1500);
      else loadArtwork('cover-empty.svg');
    } else if (data.type === 'state') {
      reflections.meter(data.audio.reverbPeak);
      bassWave.meter(data.audio.bassPeak);
      // Transport samples and meters don't change labels, device lists or settings.
      const signature = JSON.stringify({
        ...data,
        media: { ...data.media, position: 0, pace: 0 },
        audio: { ...data.audio, actual: data.audio.actual?.toFixed(2), delay: 0, queue: 0, bassPeak: 0, reverbPeak: 0, vst: null },
      });
      if (signature === labelSignature) {
        state.media.position = data.media.position;
        state.media.pace = data.media.pace;
        state.audio = data.audio;
        setPosition(state.media);
        showBuffer(state.audio);
        if (pendingVolume) showVolume();
        if (due === Infinity) {
          due = 0;
          scheduleFrame();
        }
        return;
      }
      labelSignature = signature;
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
      document.documentElement.dataset.loaded = '';
    }
  });

  const buttonCommands = {
    '#check-update': 'checkUpdate',
    '#check-runtime': 'checkRuntime',
    '#open-runtime': 'openRuntime',
    '#install-runtime': 'installRuntime',
    '#open-release': 'openRelease',
    '#install-update': 'installUpdate',
    '#start': 'start',
    '#settings-start': 'start',
    '#reset': 'reset',
    '.play': 'play',
    '[data-skip="-1"]': 'previous',
    '[data-skip="1"]': 'next',
    '#refresh-devices': 'refreshDevices',
    '#window-minimize': 'minimize',
    '#window-maximize': 'maximize',
    '#window-close': 'close',
    '#retry-audio': 'retryAudio',
    '#retry-output': 'retryAudio',
    '#open-player': 'openPlayer',
  };
  for (const [selector, action] of Object.entries(buttonCommands)) $(selector).onclick = () => send(action);
  $('#dismiss-error').onclick = () => {
    if (!$('#retry-output').hidden) alarm.dataset.dismissed = '1';
    send('dismiss');
  };
  for (const action of ['shuffle', 'repeat', 'like', 'dislike', 'mix']) {
    $(`#${action}-button`).onclick = () => {
      if (state.media.embedded) playerMusic(action);
      else if (action === 'shuffle' || action === 'repeat') send(action);
    };
  }
  $('[data-view=config]').addEventListener('click', () => send('checkUpdate', 'auto'));
  $('#update-link').onclick = () => {
    jumpToSettings($('#updates'));
    $('#check-update').focus({ preventScroll: true });
  };
  const selectors = {
    '#mode': 'mode',
    '#process': 'process',
    '#cable': 'cable',
    '#output': 'output',
    '#session': 'session',
    '#music-mode': 'musicMode',
    '#pause-behavior': 'pauseBehavior',
    '#track-behavior': 'trackBehavior',
    '#limit-behavior': 'limitBehavior',
    '#online-artwork': 'onlineArtwork',
  };
  for (const [selector, action] of Object.entries(selectors))
    $(selector).onchange = (e) => send(action, e.target.value);
  seek.addEventListener('keydown', (event) => {
    const direction = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    if (!direction || !playlist.duration) return;
    event.preventDefault();
    seek.value = Math.max(0, Math.min(10000, Number(seek.value) + (direction * 50000) / playlist.duration));
    seek.dispatchEvent(new Event('input'));
  });
  cover.addEventListener('click', (event) => {
    if (artwork.hasAttribute('data-choose')) {
      $('[data-view=services]').click();
      return;
    }
    saveAppearance();
    showVolume();
  });
  // WebView2 normally takes the native caption hit. Handle any remaining
  // gaps here, including the floating service strips during a layout change.
  const header = $('header');
  app.addEventListener('pointerdown', event => {
    // The lens clips the tabs while travelling, exposing the track underneath.
    if (event.button !== 0 || !event.isPrimary || event.target.closest('button, input, select, a, .sizing-edge, .nav-window')) return;
    if (!header.contains(event.target) &&
        !(event.target.closest('.music-tools') && event.clientY < header.getBoundingClientRect().bottom)) return;
    event.preventDefault();
    send('drag');
  });
  send('ready');
  if (startupTab.value !== 'player') {
    app.setAttribute('data-starting', '');
    tabs.find(tab => tab.dataset.view === startupTab.value).click();
    requestAnimationFrame(() => app.removeAttribute('data-starting'));
  }
  if (!window.savedAppearance) saveAppearance();
}
