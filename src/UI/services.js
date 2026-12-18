function connectServices(send, timecode) {
  const input = $('#music-query'), filter = $('#music-filter'), list = $('#music-list');
  const items = $('#music-rows');
  const more = $('#music-more');
  let loadingMore = false, moreError = false, restartLikes = false;
  const status = $('#music-status'), next = $('#music-next'), back = $('#music-back');
  const rows = new Map();
  const likedTracks = new Set(), pendingLikes = new Set(), ratedTracks = new Set();
  let selectedVersions = new Set();
  let serial = 0, query = '', page = 0, state = 'idle', results, matches;
  const view = $('#services'), catalog = $('.music-catalog'), site = $('.music-site');
  const pageScroll = $('.catalog-scroll');
  const frame = $('#music-frame');
  const spotifyHelp = $('#spotify-login-help');
  spotifyHelp.querySelector('.round').onclick = () => { spotifyHelp.hidden = true; };
  $('#spotify-login-restart').onclick = () => send('musicSite', 'spotifyLogin');
  const spotifyProfile = $('#spotify-profile');
  spotifyProfile.onclick = () => send('musicSite', 'spotifyProfile');
  function loginHelpLabel() {
    const { problem, status } = spotifyHelp.dataset;
    const alternate = spotifyHelp.dataset.alternate === 'true';
    spotifyProfile.textContent = alternate ? bilingual('Вернуть основной профиль', 'Use main profile')
      : bilingual('Другой профиль', 'Use separate profile');
    spotifyHelp.querySelector('[role=status]').textContent = problem === 'profile'
      ? alternate ? bilingual('Открыт отдельный профиль Spotify. Выбор сохранён.', 'Using the separate Spotify profile. Your choice is saved.')
      : bilingual('Не удаётся войти? Попробуй отдельный профиль Spotify. Данные основного сохранятся.',
          'Trouble signing in? Try a separate Spotify profile. Your main profile stays intact.')
      : problem === 'external'
      ? bilingual('Вход через сторонние сервисы здесь недоступен. Введи почту, привязанную к Spotify.',
          'Third-party sign-in is unavailable here. Enter the email linked to your Spotify account.')
      : problem === 'blocked'
      ? bilingual('LiveChanger остановил переход за пределы Spotify.', 'LiveChanger blocked a redirect outside Spotify.')
      : problem === 'certificate'
      ? bilingual('Не удалось проверить сертификат Spotify. Не вводи данные. Проверь дату и время Windows и обнови WebView2 в «Настройки → Обновления».',
          'Could not verify Spotify’s certificate. Do not enter your details. Check the Windows clock and update WebView2 in Settings → Updates.')
      : problem !== 'http'
      ? bilingual('WebView2 не удалось загрузить страницу входа Spotify.', 'WebView2 could not load the Spotify sign-in page.')
      : status === '429'
      ? bilingual('Spotify ограничил частоту запросов (429). Попробуй позже.', 'Spotify is limiting requests (429). Try again later.')
      : bilingual(`Ошибка при входе в Spotify (HTTP ${status}).`, `Spotify sign-in request failed (HTTP ${status}).`);
  }
  const yandex = $('#yandex-panel'), island = $('#service-picker'), fold = $('#service-fold');
  const originals = $('#originals-panel'), badges = $('#originals-badge');
  const lyrics = $('#lyrics-panel'), lines = $('#lyrics-lines');
  const switches = [...originals.querySelectorAll('[data-original]')];
  let reloadCatalog = false;
  const refresh = $('#originals-refresh');
  let source = 'likes', database, updatedTimer;
  const history = [], profile = $('#music-profile'), related = $('#music-related'), copy = $('#copy-track');
  const listen = $('#music-listen'), heading = listen.parentElement, popular = profile.querySelector('h3');
  let albumLike, albumLiked;
  let entity, restore, covers = [];
  let playback = {}, siteOpen = false;
  const wave = $('#music-wave');
  const heart = $('#music-heart');
  const reset = $('#wave-reset'), dock = $('.music-dock'), menu = $('#dock-actions');
  let signedIn = false, song = {}, noteTimer;
  const versionButton = $('#dock-version');
  const versionName = original => original ? bilingual('Без цензуры', 'Uncensored version')
    : bilingual('С цензурой', 'Censored version');
  function notice(message) {
    const note = $('#dock-note');
    clearTimeout(noteTimer);
    function show() {
      note.textContent = message;
      note.toggleAttribute('data-visible', true);
      noteTimer = setTimeout(() => note.removeAttribute('data-visible'), 4300);
    }
    if (note.textContent !== message && note.hasAttribute('data-visible') && !reduceMotion.matches) {
      note.removeAttribute('data-visible');
      noteTimer = setTimeout(show, 380);
    } else show();
  }
  function changeVersion(id) {
    hideHint();
    showMenu(false);
    if (id === playback.id && playback.originalState === -2)
      return notice(bilingual('Для отрывка замена недоступна', 'Unavailable for previews'));
    send('musicVersion', id);
  }
  versionButton.onclick = () => changeVersion(playback.id);
  function showMenu(open) {
    menu.inert = !open;
    menu.hidden = !open;
    $('#dock-more').setAttribute('aria-expanded', open);
    hideHint();
  }
  $('#dock-more').onclick = () => showMenu(menu.hidden);
  document.addEventListener('pointerdown', event => {
    if (!menu.hidden && !event.target.closest('#dock-more, #dock-actions')) showMenu(false);
  });
  view.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !menu.hidden) {
      showMenu(false);
      $('#dock-more').focus();
    }
  });
  $('#dock-queue').onclick = () => {
    showMenu(false);
    if (!lyrics.hidden) $('#lyrics-back').click();
    if (!originals.hidden) $('#originals-back').click();
    visit('queue');
  };
  $('#dock-artist').onclick = () => {
    showMenu(false);
    if (!lyrics.hidden) $('#lyrics-back').click();
    if (!originals.hidden) $('#originals-back').click();
    const artist = song.artists?.[0];
    if (artist?.id) return visit('artist', artist.id, artist.name);
    input.value = song.artist.slice(0, 160);
    search(input.value);
  };
  function control(action) {
    showMenu(false);
    send('musicControl', {action, key: song.key});
  }
  function showLike(id) {
    const button = rows.get(id)?.row.querySelector('.track-like');
    if (!button || button.hidden) return;
    const liked = likedTracks.has(id);
    button.setAttribute('aria-pressed', liked);
    button.setAttribute('aria-label', liked ? bilingual('Убрать из «Моих лайков»', 'Remove from My Favorites')
      : bilingual('Добавить в «Мои лайки»', 'Add to My Favorites'));
    button.disabled = pendingLikes.has(id);
    button.setAttribute('aria-busy', button.disabled);
  }
  function markLike(id, liked) {
    // A confirmed change takes precedence over the background reader's
    // earlier snapshot, even if it hasn't reached this track yet.
    ratedTracks.add(id);
    if (liked) likedTracks.add(id);
    else likedTracks.delete(id);
    showLike(id);
  }
  function likeTrack(id, index) {
    if (pendingLikes.has(id)) return;
    if (song.trackId === id && song.like && !playback.pending && !waveState.switching) {
      control('like');
      return;
    }
    if (!signedIn) return notice(bilingual('Войдите в Яндекс Музыку', 'Sign in to Yandex Music'));
    pendingLikes.add(id);
    showLike(id);
    send('musicLike', {serial, index, liked: !likedTracks.has(id)});
  }
  for (const button of dock.querySelectorAll('[data-music]'))
    button.onclick = () => control(button.dataset.music);
  reset.onclick = () => control('reset');
  const gain = $('#dock-volume'), level = $('.dock-volume output'), timeline = $('#dock-seek');
  const elapsed = $('#dock-elapsed'), duration = $('#dock-duration');
  let volumeTimer, wheelTimer, seekTimer, pendingGain, seekKey, clock, seekUntil = 0, volumeUntil = 0;
  const adjust = (action, amount) => send('musicControl', {action, key: song.key, amount});
  function applyGain() {
    clearTimeout(volumeTimer);
    volumeTimer = null;
    if (pendingGain !== undefined) adjust('volume', pendingGain);
    pendingGain = undefined;
  }
  const gainSlider = makeSlider(gain, () => {
    level.textContent = volumeLabel(gain);
    volumeUntil = performance.now() + 550;
    pendingGain = volumePercent(gain);
    volumeTimer ??= setTimeout(applyGain, 36);
  }, applyGain);
  gainSlider.setMaximum(musicVolumeMax);
  gainSlider.enableWheel($('.dock-volume'));
  $('.dock-volume').addEventListener('wheel', event => {
    if (!event.defaultPrevented) return;
    gain.toggleAttribute('data-wheel', true);
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => gain.removeAttribute('data-wheel'), 850);
  });
  function stamps(seconds) {
    const now = timecode(seconds), total = timecode(clock?.duration || 0);
    if (elapsed.textContent !== now) {
      elapsed.textContent = now;
      timeline.setAttribute('aria-valuetext', now);
    }
    if (duration.textContent !== total) duration.textContent = total;
  }
  const positionSlider = makeSlider(timeline, value => {
    seekKey ??= song.key;
    stamps(value / 10000 * (clock?.duration || 0));
  }, value => {
    if (seekKey !== song.key || !clock) return;
    clock = {...clock, position: value / 10000 * clock.duration, at: performance.now()};
    seekUntil = clock.at + 450;
    clearTimeout(seekTimer);
    seekTimer = setTimeout(() => adjust('seek', value), 100);
  });
  timeline.addEventListener('lostpointercapture', () => { seekKey = null; });
  timeline.addEventListener('keydown', event => {
    const direction = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    if (!direction || !clock) return;
    event.preventDefault();
    timeline.value = Number(timeline.value) + direction * 50000 / clock.duration;
    timeline.dispatchEvent(new Event('input'));
  });
  sliders.push(gainSlider, positionSlider);
  const visual = connectWave(send, (item, serial, index) => {
    if (item.kind === 'wave') {
      siteOpen = true;
      send('musicRecommendation', {serial, index});
    } else visit(item.kind, item.id, item.title);
  });
  musicFrame = time => {
    if (!site.hidden || !view.classList.contains('active')) return false;
    const waveVisible = !reduceMotion.matches && !yandex.inert && !catalog.hidden && !catalog.hasAttribute('data-detail');
    if (waveVisible) visual.frame(time, playback.playing ?? song.playing);
    if (!clock || positionSlider.dragging) return waveVisible;
    const delta = Math.min(1400, Math.max(0, time - clock.at));
    const position = Math.min(clock.duration, clock.position + delta * clock.rate / 1000);
    positionSlider.follow(position / clock.duration * 10000);
    stamps(position);
    return waveVisible || (clock.rate > 0 && position < clock.duration && delta < 1400);
  };
  function syncSliders() {
    gain.disabled = song.volume == null;
    if (!gainSlider.dragging && performance.now() >= volumeUntil) {
      const percent = song.mute === 2 ? 0 : song.volume ?? 0;
      gainSlider.follow(musicVolumeTick(percent));
      level.textContent = volumeLabel(gain);
    }
    timeline.disabled = !clock || !song.seek || !!playback.pending || !!waveState.switching;
    if (!clock) {
      positionSlider.follow(0);
      stamps(0);
    }
    wakeFrame();
  }
  let dockCaption;
  function showDock() {
    $('#dock-lyrics').hidden = !playback.lyrics;
    versionButton.hidden = !playback.canSwitch || playback.id !== song.trackId;
    versionButton.disabled = playback.originalState === -2;
    versionButton.lastElementChild.textContent = versionName(!playback.selected);
    $('#music-login span').textContent = signedIn ? bilingual('Аккаунт', 'Account') : bilingual('Войти', 'Sign in');
    const text = $('.dock-song .music-text');
    const title = song.title || bilingual('Яндекс Музыка', 'Yandex Music');
    const artists = song.artists?.length ? song.artists :
      [{name: song.artist || (song.title ? '' : bilingual('Выберите трек', 'Choose a track'))}];
    const caption = JSON.stringify([title, song.albumId, artists]);
    if (dockCaption !== caption) {
      dockCaption = caption;
      text.firstElementChild.replaceChildren(link(title, 'album', song.albumId, true));
      text.lastElementChild.replaceChildren();
      credits(text.lastElementChild, artists, true);
    }
    $('#dock-artist').disabled = !song.artist;
    $('#dock-queue').disabled = !song.queue;
    for (const button of dock.querySelectorAll('[data-music]')) {
      const action = button.dataset.music;
      button.disabled = !song[action] || !!waveState.switching || !!playback.pending;
      if (['mute','like','dislike','shuffle','repeat'].includes(action)) button.setAttribute('aria-pressed', song[action] >= 2);
      if (action === 'repeat') {
        button.toggleAttribute('data-one', song.repeat === 3);
        button.setAttribute('aria-label', song.repeat === 3 ? bilingual('Повтор трека', 'Repeat track')
          : song.repeat === 2 ? bilingual('Повтор очереди', 'Repeat queue') : bilingual('Повтор', 'Repeat'));
      }
      if (action === 'toggle' || action === 'mute') {
        const icon = action === 'toggle' ? (playback.playing ?? song.playing ? 'pause' : 'play') : (song.mute === 2 ? 'muted-speaker' : 'speaker');
        button.querySelector('use').setAttribute('href', `#${icon}`);
        button.setAttribute('aria-label', ({
          pause: bilingual('Пауза', 'Pause'), play: bilingual('Воспроизвести', 'Play'),
          'muted-speaker': bilingual('Включить звук', 'Unmute'), speaker: bilingual('Выключить звук', 'Mute'),
        })[icon]);
      }
    }
    reset.hidden = !song.source;
    reset.disabled = !!waveState.pending;
    const sourceLabel = reset.querySelector('.wave-source');
    if (sourceLabel.textContent !== (song.source || '')) sourceLabel.textContent = song.source || '';
    const resetLabel = bilingual(`Сбросить волну «${song.source}»`, `Reset Vibe “${song.source}”`);
    if (reset.ariaLabel !== resetLabel) reset.ariaLabel = resetLabel;
    syncSliders();
  }
  let waveState = {}, detailTitle;
  const isLibrary = () => ['likes', 'playlists', 'albums', 'detail'].includes(source);
  const isGrid = () => source === 'playlists' || source === 'albums';
  function showWave() {
    const {pending, playing, error} = waveState;
    wave.setAttribute('aria-busy', !!pending);
    wave.toggleAttribute('data-error', !!error);
    wave.toggleAttribute('data-playing', !!playing);
    wave.querySelector('use').setAttribute('href', playing ? '#pause' : '#play');
    $('.wave-heading small').textContent = pending ? bilingual('Подключаемся…', 'Connecting…')
      : error === 'login' ? bilingual('Войдите в Яндекс Музыку', 'Sign in to Yandex Music')
      : error === 'page' ? bilingual('Яндекс не загрузился · Повторить', 'Yandex did not load · Retry')
      : error === 'control' ? bilingual('Кнопка волны не найдена · Повторить', 'Wave button not found · Retry')
      : error === 'changed' ? bilingual('Обновите список рекомендаций', 'Refresh recommendations')
      : error === 'audio' ? bilingual('Звук не начался · Повторить', 'Audio did not start · Retry')
      : error === 'pause' ? bilingual('Не удалось поставить на паузу · Повторить', 'Could not pause · Retry')
      : error ? bilingual('Не удалось запустить · Повторить', 'Could not start · Retry')
      : playing ? bilingual('Сейчас играет', 'Now playing') : bilingual('Слушать', 'Listen');
    wave.setAttribute('aria-label', playing ? bilingual('Приостановить Мою волну', 'Pause My Vibe')
      : bilingual('Слушать Мою волну', 'Play My Vibe'));
    showDock();
  }
  wave.onclick = () => {
    if (waveState.pending) return;
    pulse(wave, 190);
    siteOpen = true;
    send('musicWave');
  };
  function foldLabel() {
    const collapsed = view.hasAttribute('data-collapsed');
    const label = collapsed
      ? bilingual('Показать выбор сервиса', 'Show service picker')
      : bilingual('Скрыть выбор сервиса', 'Hide service picker');
    fold.setAttribute('aria-label', label);
  }
  function collapsePicker(collapsed) {
    view.toggleAttribute('data-collapsed', collapsed);
    island.inert = collapsed;
    fold.setAttribute('aria-expanded', !collapsed);
    foldLabel();
  }
  collapsePicker(!!appearance.servicesCollapsed);
  // The catalog remembers its own fold state. The site only needs the space
  // left beside the main tabs, measured inside the actual window gutters.
  new ResizeObserver(([entry]) => {
    const split = entry.contentRect.width >= 1030;
    if (split === view.hasAttribute('data-split')) return;
    view.toggleAttribute('data-split', split);
    if (!site.hidden) {
      island.inert = split;
      if (view.classList.contains('active')) interactiveFrames(320);
    }
  }).observe(view);
  fold.onclick = () => {
    interactiveFrames(540);
    collapsePicker(!view.hasAttribute('data-collapsed'));
    saveAppearance();
  };
  connectIsland(island, change => {
    change();
    hideHint();
    for (const name of Object.keys(webTabs))
      if (!$(`#${name}-panel`).inert) return showWebPlayer(name);
    if (!yandex.inert && view.dataset.site) return openSite('home');
    watchList();
  });
  // Selecting the current service again returns to the same page and track.
  const yandexTab = $('[aria-controls=yandex-panel]');
  const webTabs = {
    spotify: $('[aria-controls=spotify-panel]'), soundcloud: $('[aria-controls=soundcloud-panel]'), vk: $('[aria-controls=vk-panel]')
  };
  yandexTab.addEventListener('click', () => {
    if (!yandex.inert) showHome();
  }, { capture: true });
  for (const [name, tab] of Object.entries(webTabs)) {
    tab.addEventListener('click', () => {
      if (!$(`#${name}-panel`).inert) showWebPlayer(name);
    }, { capture: true });
    $(`#${name}-home`).onclick = () => showWebPlayer(name);
  }
  connectScrollbar($('.originals-scroll'));
  connectScrollbar(lines.parentElement);
  $('#dock-lyrics').onclick = () => {
    showMenu(false);
    if (!originals.hidden) $('#originals-back').click();
    lyrics.querySelector('h1').textContent = song.title;
    lines.textContent = bilingual('Загружаем текст…', 'Loading lyrics…');
    lyrics.hidden = false;
    catalog.hidden = true;
    watchList();
    send('originalLyrics');
  };
  $('#lyrics-back').onclick = () => {
    lyrics.hidden = true;
    catalog.hidden = false;
    lines.textContent = '';
    watchList();
  };

  function watchList() {
    const showing = site.hidden && !catalog.hidden && !yandex.inert && view.classList.contains('active');
    if (!showing) {
      visual.close();
      copy.hidden = true;
    }
    if (showing && state === 'idle') {
      search('');
      return;
    }
    const visible = site.hidden && !view.dataset.site && view.classList.contains('active');
    if (!visible) showMenu(false);
    send('musicList', visible);
    if (showing) requestAnimationFrame(loadMore);
  }
  function showPlayback(entries = rows) {
    showMatches(entries);
    showDock();
    showFavorites();
    if (state === 'ready') updateCount();
    $('#music-retry').hidden = !playback.failed;
    for (const [id, { row }] of entries) {
      const button = row.querySelector('.music-track');
      if (id === playback.id) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
      if (id === playback.pending) button.setAttribute('aria-busy', 'true');
      else button.removeAttribute('aria-busy');
      button.querySelector('use').setAttribute('href', id === playback.id && playback.playing ? '#pause' : '#play');
    }
  }
  let sitePaint = 0, siteVisible = false, entering;
  function layoutSite() {
    if (site.hidden || !view.classList.contains('active')) {
      cancelAnimationFrame(sitePaint);
      sitePaint = 0;
      entering = null;
      if (siteVisible) send('musicBounds', null);
      siteVisible = false;
      return;
    }
    // Let the native child paint at its final size behind the incoming rim.
    // It may move on screen only once the rim itself has been composited.
    if (entering || sitePaint) return;
    if (!siteVisible) {
      siteVisible = true;
      sendBounds(true);
      const fade = site.getAnimations().find(a => a.animationName === 'site-frame-in');
      if (fade && fade.playState !== 'finished') {
        entering = fade;
        const resume = () => {
          if (entering !== fade) return;
          entering = null;
          finishEntry();
        };
        fade.finished.then(resume, resume);
        return;
      }
      finishEntry();
      return;
    }
    sendBounds(false);
  }
  function finishEntry() {
    sitePaint = requestAnimationFrame(() => {
      sitePaint = requestAnimationFrame(() => {
        sitePaint = 0;
        layoutSite();
      });
    });
  }
  function sendBounds(preparing) {
    const px = n => Math.round(n * devicePixelRatio);
    const box = frame.getBoundingClientRect();
    send('musicBounds', {
      x: px(box.left), y: px(box.top), radius: px(parseFloat(getComputedStyle(frame).borderTopLeftRadius)), preparing,
      width: px(box.right) - px(box.left), height: px(box.bottom) - px(box.top),
    });
  }
  function showSite(show) {
    if (show) {
      visual.invalidate();
      if (site.hidden) send('musicFavorites', false);
    }
    if (show === site.hidden && view.classList.contains('active')) {
      view.setAttribute('data-switching', '');
      interactiveFrames(360);
    }
    fold.hidden = show;
    island.inert = view.hasAttribute(show ? 'data-split' : 'data-collapsed');
    island.querySelector('.nav-window').inert = show;
    $('.music-tools').inert = !show;
    $('.service-surface').inert = show;
    site.hidden = !show;
    updateSpeedPanel();
    hideHint();
    layoutSite();
    watchList();
  }
  function serviceLabel() {
    const tab = webTabs[view.dataset.site] || yandexTab;
    $('#music-return span').textContent = tab.querySelector('span').textContent;
  }
  function setSite(target) {
    if (target !== 'reload') {
      if (webTabs[target]) view.dataset.site = target;
      else delete view.dataset.site;
      view.toggleAttribute('data-vk', target === 'vk');
    }
    serviceLabel();
    $('#music-glow').hidden = !!view.dataset.site;
    $('#music-host').textContent = '';
    $('#music-continue').hidden = true;
    spotifyHelp.hidden = true;
    frame.firstElementChild.hidden = false;
    frame.lastElementChild.hidden = true;
    siteOpen = true;
  }
  function openSite(target) {
    setSite(target);
    send('musicSite', target);
    showSite(true);
  }
  function showWebPlayer(name) {
    if (siteOpen && view.dataset.site === name) showSite(true);
    else openSite(name);
  }
  function showHome() {
    if (siteOpen) showSite(true);
    else openSite('home');
  }
  $('#music-home').onclick = showHome;
  // Choose the initial screen before the tab starts its first transition.
  $('[data-view=services]').addEventListener('click', () => {
    const startup = webTabs[$('#startup-service').value];
    if (!siteOpen && startup) startup.click();
    else showHome();
  }, { capture: true, once: true });
  $('#music-continue').onclick = () => openSite(view.dataset.site || 'home');
  $('#music-login').onclick = () => openSite(signedIn ? 'account' : 'login');
  for (const link of $$('.music-links [data-destination]'))
    link.onclick = () => {
      history.length = 0;
      input.value = '';
      search('', 0, link.dataset.destination);
    };
  $('#music-retry').onclick = () => $('#music-home').click();
  function showCatalog() {
    if (view.hasAttribute('data-collapsed')) collapsePicker(false);
    if (view.dataset.site) return showSite(false);
    const reload = state !== 'idle' && (source === 'likes' || (isLibrary() && state === 'login'));
    likedTracks.clear();
    ratedTracks.clear();
    for (const id of rows.keys()) showLike(id);
    showSite(false);
    if (reload) search('', 0, source);
    if (source !== 'likes') send('musicFavorites', true);
  }
  $('#music-return').onclick = showCatalog;
  $('#music-close').onclick = () => {
    showCatalog();
    send('musicSite', 'close');
    siteOpen = false;
  };
  $('#music-reload').onclick = () => openSite('reload');
  new ResizeObserver(() => { if (!site.hidden) layoutSite(); }).observe(frame);
  new MutationObserver(() => {
    if (!view.classList.contains('active')) view.removeAttribute('data-switching');
    if (!site.hidden) layoutSite();
    watchList();
  }).observe(view, { attributeFilter: ['class'] });

  function showDatabase() {
    const count = database?.count;
    const ago = Math.max(0, Math.floor((Date.now() - database?.updated) / 60000));
    const lang = bilingual('ru', 'en');
    const amount = count == null ? '—' : `${count.toLocaleString(lang)} ` +
      bilingual(({one:'трек', few:'трека', many:'треков'})[new Intl.PluralRules('ru').select(count)],
        count === 1 ? 'track' : 'tracks');
    $('#originals-count').textContent = bilingual('База замен: ', 'Replacement database: ') + amount;
    $('#originals-updated').textContent = refresh.disabled ? bilingual('Обновляем…', 'Refreshing…')
      : database?.failed ? bilingual('Не удалось обновить базу', 'Could not refresh the database')
      : !database?.updated ? '' : bilingual('Обновлено: ', 'Updated: ') + (!ago
        ? bilingual('только что', 'just now') : new Intl.RelativeTimeFormat(lang, { style: 'short' })
          .format(ago < 60 ? -ago : -Math.floor(ago / 60), ago < 60 ? 'minute' : 'hour'));
  }
  function loadDatabase(force) {
    refresh.disabled = true;
    showDatabase();
    send('musicOriginals', force);
  }
  $('#music-originals').onclick = () => {
    catalog.hidden = true;
    originals.hidden = false;
    watchList();
    loadDatabase(false);
    updatedTimer = setInterval(showDatabase, 60000);
  };
  $('#originals-back').onclick = () => {
    clearInterval(updatedTimer);
    originals.hidden = true;
    catalog.hidden = false;
    if (reloadCatalog) {
      reloadCatalog = false;
      if (entity >= 2000000000 && source === 'album' && !originals.querySelector('[data-original=albums][aria-checked=true]'))
        $('#music-chart').click();
      else search(query, page, source, undefined, entity, {top:rowOffset, only:filter.getAttribute('aria-pressed') === 'true'});
    } else watchList();
  };
  for (const button of switches) button.onclick = () => {
    button.setAttribute('aria-checked', button.getAttribute('aria-checked') !== 'true');
    pulse(button);
    if (['albums','info'].includes(button.dataset.original)) reloadCatalog = true;
    send('originalOptions', Object.fromEntries(switches.map(b => [b.dataset.original, b.getAttribute('aria-checked') === 'true'])));
  };
  refresh.onclick = () => loadDatabase(true);
  function showMatches(entries = rows) {
    const show = badges.getAttribute('aria-checked') === 'true';
    for (const [id, { row, track }] of entries) {
      const badge = row.querySelector('.music-badge');
      badge.hidden = !show || !matches?.has(id);
      if (badge.hidden) continue;
      const mode = id === playback.id ? playback.originalState : 0;
      const selected = id === playback.id ? playback.selected : selectedVersions.has(id);
      if (!track.standalone) badge.setAttribute('aria-pressed', !!selected);
      badge.toggleAttribute('data-playing', mode === 2);
      const hint = mode === 2 ? (playback.playing ? bilingual('Звучит оригинал', 'Playing the original')
          : bilingual('Оригинал на паузе', 'Original paused'))
        : mode === 1 ? bilingual('Загружаем оригинал…', 'Loading original…')
        : mode === -1 ? bilingual('Ошибка загрузки', 'Could not load original')
        : mode === -2 ? bilingual('Играет отрывок', 'Track preview')
        : track.standalone ? bilingual('Только оригинал', 'Original only')
        : versionName(selected);
      const action = mode === -2 ? bilingual('Замена недоступна', 'Switch unavailable')
        : track.standalone ? bilingual('Открыть настройки', 'Open settings')
        : selected ? bilingual('Включить цензуру', 'Use censored version')
        : bilingual('Убрать цензуру', 'Use uncensored version');
      badge.setAttribute('aria-label', `F_ckCensor\n${hint}\n${action}`);
    }
  }
  badges.onclick = () => {
    const enabled = badges.getAttribute('aria-checked') !== 'true';
    badges.setAttribute('aria-checked', enabled);
    pulse(badges);
    showMatches();
    send('musicBadges', enabled);
  };
  function searchHint() {
    const hint = input.clientWidth < 230 ? bilingual('Поиск', 'Search') : input.getAttribute('aria-label');
    if (input.placeholder !== hint) input.placeholder = hint;
  }
  new ResizeObserver(searchHint).observe(input);
  function showFavorites() {
    const active = playback.favorites && playback.playing;
    heart.hidden = source !== 'likes';
    heart.disabled = state !== 'ready' || !results?.tracks?.length || !!playback.pending;
    heart.toggleAttribute('data-current', !!playback.favorites);
    heart.setAttribute('aria-pressed', !!active);
    heart.setAttribute('aria-label', active ? bilingual('Приостановить «Мои лайки»', 'Pause My Favorites')
      : bilingual('Слушать «Мои лайки»', 'Play My Favorites'));
    heart.lastElementChild.firstElementChild.setAttribute('href', active ? '#pause' : '#play');
  }
  function labels() {
    foldLabel();
    serviceLabel();
    if (!spotifyHelp.hidden) loginHelpLabel();
    showMatches();
    for (const id of rows.keys()) showLike(id);
    searchHint();
    $('#music-title').textContent = ({
      chart: bilingual('Чарт Яндекс Музыки', 'Yandex Music chart'),
      search: bilingual('Треки', 'Tracks'),
      likes: bilingual('Мои лайки', 'My Favorites'),
      playlists: bilingual('Плейлисты', 'Playlists'),
      albums: bilingual('Альбомы', 'Albums'),
      detail: detailTitle,
      album: bilingual('Альбом', 'Album'),
      artist: bilingual('Исполнитель', 'Artist'),
      artistTracks: detailTitle,
      queue: bilingual('Очередь', 'Queue'),
    })[source];
    showWave();
    for (const link of $$('.music-links [data-destination]'))
      link.setAttribute('aria-pressed', link.dataset.destination === source);
    showFavorites();
    listen.hidden = state !== 'ready' || !results?.tracks?.length ||
      !['detail','album','artist','artistTracks'].includes(source);
    const detail = !['likes','chart','albums','playlists'].includes(source);
    $('#music-chart').hidden = !detail;
    catalog.toggleAttribute('data-detail', detail);
    const empty = isLibrary() ? bilingual('В этом разделе Яндекс Музыки пока пусто.', 'This section of Yandex Music is empty.')
      : source === 'queue' ? bilingual('Включите трек из списка, чтобы создать очередь.', 'Play a track from a list to start a queue.')
      : bilingual('Ничего не найдено. Попробуйте другой запрос.', 'No tracks found. Try another search.');
    status.firstElementChild.textContent = ({
      loading: isLibrary() ? bilingual('Загружаем коллекцию Яндекс Музыки…', 'Loading your Yandex Music library…')
        : bilingual('Загружаем треки…', 'Loading tracks…'),
      login: bilingual('Войдите в Яндекс Музыку, чтобы увидеть свою коллекцию.', 'Sign in to Yandex Music to see your library.'),
      empty,
      failed: isLibrary() ? bilingual('Не удалось загрузить коллекцию Яндекс Музыки.', 'Could not load your Yandex Music library.')
        : bilingual('Не удалось получить треки.', 'Could not load tracks.'),
    })[state] ?? '';
    const found = state === 'ready';
    $('.music-pages').hidden = $('#music-results').hidden = !found;
    status.hidden = !status.firstElementChild.textContent;
    $('#music-refresh').hidden = !['failed','login'].includes(state);
    $('#music-refresh').textContent = state === 'login' ? bilingual('Войти', 'Sign in') : bilingual('Повторить', 'Retry');
    showDatabase();
    filter.hidden = isGrid() || !results?.tracks?.length;
    filterLabel();
    moreLabel();
    filter.dataset.hint = bilingual(
      'Показать только треки, для которых в F_ckCensor есть запись.',
      'Show only tracks with a recording in F_ckCensor.',
    );
    if (!found) return;
    if (results.profile) profileLabels();
    updateCount();
    back.disabled = page === 0;
    next.disabled = (isGrid() ? !results.more : (page + 1) * results.perPage >= results.total) || page >= 999;
    back.hidden = next.hidden = source === 'likes' || (back.disabled && next.disabled);
    for (const { row } of rows.values()) {
      row.querySelector('.music-external').setAttribute('aria-label', bilingual('Открыть в браузере', 'Open in browser'));
    }
  }

  function filterLabel() {
    filter.disabled = !matches?.size;
    filter.textContent = 'F_ckCensor' + (state !== 'ready' ? '' : matches === null
      ? bilingual(' · недоступно', ' · offline') : ` · ${matches?.size ?? '…'}`);
  }
  function moreLabel() {
    more.hidden = source !== 'likes' || !results?.more;
    more.disabled = loadingMore;
    more.textContent = moreError ? bilingual('Повторить загрузку', 'Retry loading')
      : loadingMore ? bilingual('Загружаем…', 'Loading…') : bilingual('Загрузить ещё', 'Load more');
  }
  function loadMore(force = false) {
    if (more.hidden || loadingMore || !site.hidden || catalog.hidden || !view.classList.contains('active')) return;
    if (force !== true && (moreError || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 420)) return;
    if (restartLikes) return search('');
    loadingMore = true;
    moreError = false;
    moreLabel();
    send('musicMore', serial);
  }
  more.onclick = () => loadMore(true);
  function updateCount() {
    $('#music-count').hidden = !!playback.failed || (!!results.profile && filter.getAttribute('aria-pressed') !== 'true');
    if (source === 'likes') {
      const count = results.tracks.length;
      $('#music-count').textContent = filter.getAttribute('aria-pressed') === 'true'
        ? `${matches.size} ${bilingual('из', 'of')} ${count}`
        : (results.more ? bilingual('Загружено: ', 'Loaded: ') : bilingual('Треков: ', 'Tracks: ')) + count;
      return;
    }
    if (isLibrary() && filter.getAttribute('aria-pressed') !== 'true') {
      $('#music-count').textContent = bilingual(`Страница ${page + 1}`, `Page ${page + 1}`);
      return;
    }
    const first = page * results.perPage + 1;
    const last = first + results.tracks.length - 1;
    $('#music-count').textContent = filter.getAttribute('aria-pressed') === 'true'
      ? bilingual(`На странице: ${matches.size} из ${results.tracks.length}`, `On this page: ${matches.size} of ${results.tracks.length}`)
      : `${first}–${last} ${bilingual('из', 'of')} ${results.total}`;
  }

  // Keep the same track visible when the toolbar joins the scrolling page.
  let scroller = list, rowOffset = 0;
  function rememberPosition() {
    copy.hidden = true;
    loadMore();
    if (scroller.scrollHeight <= scroller.clientHeight) return;
    rowOffset = scroller.scrollTop - (scroller === list ? 0 : list.offsetTop);
  }
  function restorePosition(top = 0) {
    scroller = getComputedStyle(pageScroll).overflowY === 'auto' ? pageScroll : list;
    scroller.scrollTop = top + (scroller === list || !top ? 0 : list.offsetTop);
    rowOffset = top;
  }
  new ResizeObserver(() => {
    if (!catalog.offsetHeight || state !== 'ready') return;
    if ((getComputedStyle(pageScroll).overflowY === 'auto') !== (scroller === pageScroll))
      restorePosition(Math.max(0, rowOffset));
    loadMore();
  }).observe(catalog);
  function visit(section, id, title, card) {
    history.push({query, page, source, entity, detailTitle, top: rowOffset, only: filter.getAttribute('aria-pressed') === 'true'});
    if (history.length > 40) history.shift();
    detailTitle = title;
    input.value = '';
    search('', 0, section, card, id);
  }
  function search(text, number = 0, section = text.trim() ? 'search' : 'likes', card, id, previous) {
    visual.close();
    copy.hidden = true;
    restore = previous;
    entity = id;
    query = text.trim();
    source = section;
    page = number;
    loadingMore = moreError = restartLikes = false;
    items.classList.toggle('favorites', source === 'likes');
    matches = results = undefined;
    rows.clear();
    items.replaceChildren();
    if (listen.parentElement !== heading) heading.append(listen);
    albumLike = albumLiked = undefined;
    profile.classList.toggle('artist', source === 'artist');
    list.classList.toggle('album-page', source === 'album');
    profile.querySelector('.music-summary')?.remove();
    popular.hidden = true;
    related.replaceChildren();
    covers = [];
    items.classList.toggle('cards', isGrid());
    if (isLibrary()) input.value = '';
    filter.setAttribute('aria-pressed', 'false');
    state = 'loading';
    watchList();
    labels();
    send('musicSearch', { serial: ++serial, query, page, source, card, entity });
  }
  $('#music-search').onsubmit = event => {
    event.preventDefault();
    if (source !== 'search' && input.value.trim()) {
      const text = input.value;
      history.length = 0;
      history.push({query, page, source, entity, detailTitle, top: rowOffset});
      search(text);
    } else search(input.value);
  };
  input.oninput = () => { if (!input.value && query) search(''); };
  $('#music-chart').onclick = () => {
    const previous = history.pop();
    input.value = previous?.query || '';
    detailTitle = previous?.detailTitle;
    search(input.value, previous?.page, previous?.source, undefined, previous?.entity, previous);
  };
  $('#music-refresh').onclick = () => state === 'login' ? openSite('login') : search(query, page, source, undefined, entity);
  listen.onclick = () => items.querySelector('.music-row:not([hidden]) .music-track')?.click();
  $('#artist-tracks').onclick = () => visit('artistTracks', entity, results.profile.header.name);
  heart.onclick = () => {
    const filtered = filter.getAttribute('aria-pressed') === 'true';
    const index = results.tracks.findIndex(track => !filtered || matches?.has(track.id));
    if (index < 0) return;
    siteOpen = true;
    send('musicPlay', {serial, index, filtered, favorites: true});
  };
  back.onclick = () => search(query, page - 1, source, undefined, entity);
  next.onclick = () => search(query, page + 1, source, undefined, entity);
  function applyFilter(only) {
    filter.setAttribute('aria-pressed', only);
    for (const { row, track } of rows.values()) row.hidden = only && !matches.has(track.id);
    updateCount();
    requestAnimationFrame(loadMore);
  }
  filter.onclick = () => {
    applyFilter(filter.getAttribute('aria-pressed') !== 'true');
    restorePosition();
  };
  function link(text, kind, id, fromDock = false) {
    if (!id || (!fromDock && source === kind && entity === id)) return document.createTextNode(text);
    const button = document.createElement('button');
    button.className = 'music-link';
    const label = document.createElement('bdi');
    label.textContent = text;
    button.append(label);
    button.onclick = () => {
      if (!lyrics.hidden) $('#lyrics-back').click();
      if (!originals.hidden) $('#originals-back').click();
      if (source === kind && entity === id) scroller.scrollTo({top: 0, behavior: reduceMotion.matches ? 'instant' : 'smooth'});
      else visit(kind, id, text);
    };
    return button;
  }
  function credits(container, artists, fromDock = false) {
    artists.forEach(({name, id}, i) => {
      if (i) container.append(', ');
      container.append(link(name, 'artist', id, fromDock));
    });
  }
  function portrait() {
    const image = new Image();
    image.alt = '';
    image.src = 'cover-empty.svg';
    image.draggable = false;
    covers.push(image);
    return image;
  }
  function showAlbumLike() {
    if (!albumLike) return;
    albumLike.setAttribute('aria-pressed', !!albumLiked);
    albumLike.setAttribute('aria-label', albumLiked ? bilingual('Убрать альбом из коллекции', 'Remove album from collection')
      : bilingual('Добавить альбом в коллекцию', 'Add album to collection'));
    albumLike.querySelector('span').textContent = (results.profile.likes ?? 0).toLocaleString(bilingual('ru', 'en'));
  }
  function requestAlbumLike(liked) {
    if (!signedIn) return notice(bilingual('Войдите в Яндекс Музыку', 'Sign in to Yandex Music'));
    albumLike.disabled = true;
    albumLike.setAttribute('aria-busy', 'true');
    send('musicLike', {serial, album: true, liked});
  }
  function renderProfile(info, canLikeAlbum) {
    const summary = document.createElement('div');
    summary.className = 'music-summary';
    const description = document.createElement('div');
    const title = document.createElement('h2');
    title.textContent = info.header.name;
    description.append(title);
    if (info.artists.length) {
      const by = document.createElement('div');
      credits(by, info.artists);
      description.append(by);
    }
    description.append(document.createElement('p'));
    if (canLikeAlbum) {
      const actions = $('#album-actions').content.firstElementChild.cloneNode(true);
      actions.prepend(listen);
      description.append(actions);
      albumLike = actions.querySelector('#album-like');
      albumLike.onclick = () => requestAlbumLike(albumLiked == null ? null : !albumLiked);
      if (signedIn) requestAlbumLike(null);
    } else description.append(listen);
    summary.append(portrait(), description);
    profile.prepend(summary);
    if (source !== 'artist') return;
    popular.hidden = false;
    for (const [kind, tiles] of [['album', info.albums], ['artist', info.similar]]) {
      if (!tiles.length) continue;
      const group = document.createElement('div');
      group.className = `music-gallery ${kind}`;
      const heading = document.createElement('h3');
      heading.dataset.group = kind;
      group.append(heading);
      for (const tile of tiles) {
        const button = document.createElement('button');
        button.className = 'music-card music-row';
        const label = document.createElement('strong');
        label.textContent = tile.name;
        button.append(portrait(), label);
        if (tile.year) button.append(String(tile.year));
        button.onclick = () => visit(kind, tile.id, tile.name);
        group.append(button);
      }
      related.append(group);
    }
  }
  function profileLabels() {
    const info = results.profile;
    const total = results.tracks.reduce((sum, t) => sum + t.durationMs, 0);
    profile.querySelector('p').textContent = [
      info.header.year, bilingual(`Треков: ${info.tracks}`, `Tracks: ${info.tracks}`),
      source === 'album' && timecode(total / 1000),
      !albumLike && info.likes && `♡ ${info.likes.toLocaleString(bilingual('ru', 'en'))}`,
    ].filter(Boolean).join(' · ');
    showAlbumLike();
    if (source !== 'artist') return;
    popular.firstElementChild.textContent = bilingual('Популярные треки', 'Popular tracks');
    for (const title of related.querySelectorAll('h3'))
      title.textContent = title.dataset.group === 'album' ? bilingual('Альбомы и синглы', 'Albums and singles')
        : bilingual('Похожие исполнители', 'Similar artists');
  }
  document.addEventListener('pointerdown', event => { if (!copy.contains(event.target)) copy.hidden = true; });
  view.addEventListener('keydown', event => { if (event.key === 'Escape') copy.hidden = true; });
  list.addEventListener('scroll', rememberPosition);
  pageScroll.addEventListener('scroll', rememberPosition);
  window.addEventListener('resize', () => { copy.hidden = true; });
  function copyMenu(event, index) {
    event.preventDefault();
    hideHint();
    const box = catalog.getBoundingClientRect();
    const target = event.currentTarget.getBoundingClientRect();
    copy.textContent = bilingual('Скопировать ссылку', 'Copy link');
    copy.hidden = false;
    copy.style.left = `${Math.max(4, target.right - box.left - copy.offsetWidth)}px`;
    copy.style.top = `${Math.min(target.bottom - box.top, box.height - copy.offsetHeight - 6)}px`;
    copy.onclick = () => {
      send('musicCopy', {serial, index});
      copy.hidden = true;
    };
    copy.focus({preventScroll:true});
  }
  function glint(event) {
    if (event.button || reduceMotion.matches || event.target.closest('button')) return;
    const row = event.currentTarget, rect = row.getBoundingClientRect();
    const light = document.createElement('i');
    light.className = 'row-glint';
    light.style.left = `${event.clientX - rect.left}px`;
    row.append(light);
    uiAnimate(light, [{opacity:0, scale:'.3'}, {opacity:1, offset:.22}, {opacity:0, scale:'1.4'}],
      {duration:560, easing:'ease-out'}).onfinish = () => light.remove();
  }
  language.addEventListener('change', labels);
  labels();

  function receive(data) {
    if (['musicWheel', 'musicWheelCover', 'musicBands'].includes(data.type)) {
      visual.receive(data);
      return;
    }
    if (data.type === 'musicFavoriteIds') {
      for (const id of data.ids) {
        if (ratedTracks.has(id)) continue;
        likedTracks.add(id);
        showLike(id);
      }
      return;
    }
    if (data.type === 'musicAccount') {
      if (signedIn !== data.signedIn) visual.invalidate();
      signedIn = data.signedIn;
      if (albumLike && signedIn && albumLiked == null && !albumLike.disabled) requestAlbumLike(null);
      if (!signedIn) {
        albumLiked = undefined;
        showAlbumLike();
        likedTracks.clear();
        ratedTracks.clear();
        for (const id of rows.keys()) showLike(id);
      }
      showDock();
      return;
    }
    if (data.type === 'musicLike') {
      pendingLikes.delete(data.id);
      if (data.confirmed) markLike(data.id, data.liked);
      else {
        showLike(data.id);
        notice(data.login ? bilingual('Войдите в Яндекс Музыку', 'Sign in to Yandex Music')
          : bilingual('Не удалось изменить лайк', 'Could not change like'));
      }
      return;
    }
    if (data.type === 'musicClock') {
      if (song.key === data.key && !positionSlider.dragging && performance.now() >= seekUntil) {
        clock = data.duration ? {...data, at: performance.now()} : null;
        timeline.toggleAttribute('data-long', data.duration >= 3600);
        syncSliders();
      }
      return;
    }
    if (data.type === 'musicDock') {
      const image = $('.dock-song img');
      if (song.cover !== data.song?.cover) image.src = 'cover-empty.svg';
      if (song.key !== data.song?.key) {
        clock = null;
        clearTimeout(seekTimer);
        clearTimeout(volumeTimer);
        volumeTimer = null;
        pendingGain = undefined;
        seekUntil = volumeUntil = 0;
        if (!positionSlider.dragging) seekKey = null;
      }
      if (source === 'queue' && song.shuffle !== data.song?.shuffle) search('', 0, 'queue');
      song = data.song || {};
      if (song.trackId && song.like) markLike(song.trackId, song.like === 2);
      showDock();
      return;
    }
    if (data.type === 'musicDockCover') {
      if (song.cover === data.cover) $('.dock-song img').src = data.image;
      return;
    }
    if (data.type === 'musicVersion') {
      if (data.selected) selectedVersions.add(data.id);
      else selectedVersions.delete(data.id);
      showMatches();
      notice(data.selected ? bilingual('Выбрано: без цензуры', 'Selected: uncensored')
        : bilingual('Выбрано: с цензурой', 'Selected: censored'));
      return;
    }
    if (data.type === 'musicNotice' || data.type === 'musicCopy') {
      notice(data.type === 'musicCopy' ? (data.copied ? bilingual('Ссылка скопирована', 'Link copied')
          : bilingual('Не удалось скопировать ссылку', 'Could not copy link'))
        : data.login || (data.subscription && !signedIn) ? bilingual('Войдите в Яндекс Музыку', 'Sign in to Yandex Music')
        : data.subscription ? bilingual('Для волны по треку нужна подписка', 'A subscription is required for a track-based Vibe')
        : bilingual('Действие недоступно для этого трека', 'Unavailable for this track'));
      return;
    }
    if (data.type === 'musicWave') {
      waveState = data;
      showWave();
      return;
    }
    if (data.type === 'musicOriginals') {
      database = data;
      refresh.disabled = false;
      badges.setAttribute('aria-checked', data.showOriginalMatches);
      for (const button of switches) button.setAttribute('aria-checked', !!data.originals?.[button.dataset.original]);
      showMatches();
      showDatabase();
      return;
    }
    if (data.type === 'musicLyrics') {
      if (data.id !== playback.id || lyrics.hidden) return;
      lines.textContent = data.text?.replace(/^\s*(?:\[\d+:\d+(?:[.:]\d+)?\])+/gm, '').trim() ||
        bilingual('Не удалось загрузить текст песни.', 'Could not load lyrics.');
      lines.parentElement.scrollTop = 0;
      return;
    }
    if (data.type === 'musicTrack') {
      if (!lyrics.hidden && playback.id !== data.id) $('#lyrics-back').click();
      if (data.id === playback.id && data.originalState < 0 && data.originalState !== playback.originalState && data.selected)
        notice(data.originalState === -2 ? bilingual('Для отрывка замена недоступна', 'Unavailable for previews')
          : bilingual('Оригинал недоступен · Версия Яндекса', 'Original unavailable · Yandex version'));
      playback = data;
      showPlayback();
      return;
    }
    if (data.type === 'musicSiteOpening') {
      setSite(data.service);
      return;
    }
    if (data.type === 'musicSiteClosed') {
      siteOpen = false;
      spotifyHelp.hidden = true;
      return;
    }
    if (data.type === 'musicLoginHelp') {
      if (view.dataset.site !== 'spotify' || !siteOpen) return;
      spotifyHelp.dataset.problem = data.problem;
      spotifyHelp.dataset.status = data.status;
      spotifyHelp.dataset.alternate = data.alternate;
      spotifyHelp.querySelector('a').hidden = data.problem !== 'external';
      const hideActions = ['external', 'certificate'].includes(data.problem) || data.status === 429;
      $('#spotify-login-restart').hidden = hideActions || data.problem === 'profile';
      spotifyProfile.hidden = hideActions || !data.canSwitch;
      loginHelpLabel();
      spotifyHelp.hidden = false;
      frame.firstElementChild.hidden = frame.lastElementChild.hidden = true;
      return;
    }
    if (data.type === 'musicSite') {
      spotifyHelp.hidden = true;
      if (data.failed) visual.invalidate();
      siteOpen = !data.failed;
      $('#music-host').textContent = data.host;
      $('#music-continue').hidden = data.failed || data.host === 'soundcloud.com' || data.host === 'open.spotify.com' || (!view.dataset.site &&
        (data.host === 'music.yandex.ru' || data.host === 'music.yandex.com'));
      frame.firstElementChild.hidden = true;
      frame.lastElementChild.hidden = !data.failed;
      return;
    }
    if (data.serial !== serial) return;
    if (data.type === 'musicAlbumLike') {
      if (!albumLike || data.id !== results.profile.header.id) return;
      albumLike.disabled = false;
      albumLike.removeAttribute('aria-busy');
      if (signedIn && data.confirmed) {
        if (albumLiked != null && albumLiked !== data.liked)
          results.profile.likes = Math.max(0, (results.profile.likes ?? 0) + (data.liked ? 1 : -1));
        albumLiked = data.liked;
        showAlbumLike();
      } else if (signedIn) {
        notice(data.login ? bilingual('Войдите в Яндекс Музыку', 'Sign in to Yandex Music')
          : bilingual('Не удалось обновить лайк альбома', 'Could not update album like'));
      }
    } else if (data.type === 'musicCards') {
      results = data;
      state = 'ready';
      data.titles.forEach((title, index) => {
        const button = document.createElement('button');
        button.className = 'music-card music-row';
        const image = new Image();
        image.src = 'cover-empty.svg';
        image.alt = '';
        const label = document.createElement('strong');
        label.textContent = title;
        button.append(image, label);
        button.onclick = () => data.albumIds ? visit('album', Number(data.albumIds[index]), title)
          : visit('detail', undefined, title, index);
        items.append(button);
      });
      labels();
      showPlayback();
      watchList();
      restorePosition(restore?.top);
    } else if (data.type === 'musicCardCover') {
      items.children[data.index].querySelector('img').src = data.image;
    } else if (data.type === 'musicProfileCover') {
      covers[data.index].src = data.image;
    } else if (data.type === 'musicPage' || data.type === 'musicMore') {
      const append = data.type === 'musicMore', added = new Map();
      if (append) loadingMore = false;
      if (append && data.failed) {
        moreError = true;
        restartLikes = data.restart;
        moreLabel();
        return;
      }
      const offset = append ? results.tracks.length : 0;
      if (data.showOriginalMatches !== undefined) badges.setAttribute('aria-checked', data.showOriginalMatches);
      if (append) {
        results.tracks.push(...data.tracks);
        matches = data.matches && new Set(data.matches);
        selectedVersions = new Set(data.selected);
      } else results = data.page;
      if (results) results.more = data.more;
      state = data.status ?? (!results ? 'failed' : results.tracks.length || results.profile ? 'ready' : 'empty');
      if (results?.profile) renderProfile(results.profile, data.canLikeAlbum);
      (append ? data.tracks : results?.tracks)?.forEach((track, local) => {
        const i = offset + local;
        const row = $('#music-row').content.firstElementChild.cloneNode(true);
        row.querySelector('strong').append(link(track.title, 'album', track.albumId));
        credits(row.querySelector('.music-text span'), track.artists || [{name:track.artist}]);
        row.querySelector('.music-album').append(link(track.album, 'album', track.albumId));
        row.onpointerdown = glint;
        row.querySelector('.music-duration').textContent = track.durationMs > 0 ? timecode(track.durationMs / 1000) : '–';
        row.querySelector('.music-track').setAttribute('aria-label', `${track.title} — ${track.artist}`);
        row.querySelector('.music-track').onclick = () => {
          siteOpen = true;
          send('musicPlay', { serial, index: i, filtered: filter.getAttribute('aria-pressed') === 'true' });
        };
        row.querySelector('.music-external').onclick = () => send('musicOpen', i);
        row.querySelector('.music-external').style.visibility = track.standalone ? 'hidden' : '';
        const like = row.querySelector('.track-like');
        like.hidden = track.standalone;
        if (source !== 'queue' && !ratedTracks.has(track.id)) {
          if (track.liked === true) likedTracks.add(track.id);
          else if (track.liked === false) likedTracks.delete(track.id);
        }
        like.onclick = () => likeTrack(track.id, i);
        const badge = row.querySelector('.music-badge');
        badge.onclick = () => {
          if (track.standalone) return $('#music-originals').click();
          pulse(badge);
          changeVersion(track.id);
        };
        badge.oncontextmenu = event => {
          event.preventDefault();
          $('#music-originals').click();
        };
        row.querySelector('.music-external').oncontextmenu = event => copyMenu(event, i);
        rows.set(track.id, { row, track });
        if (append) {
          added.set(track.id, { row, track });
          row.hidden = filter.getAttribute('aria-pressed') === 'true' && !matches?.has(track.id);
          row.querySelector('.music-external').setAttribute('aria-label', bilingual('Открыть в браузере', 'Open in browser'));
          showLike(track.id);
        }
        items.append(row);
      });
      if (append) {
        moreLabel();
        filterLabel();
        showPlayback(added);
        requestAnimationFrame(loadMore);
        return;
      }
      labels();
      showPlayback();
      watchList();
      restorePosition(restore?.top);
    } else if (data.type === 'musicMatches') {
      matches = data.matches && new Set(data.matches);
      selectedVersions = new Set(data.selected);
      showMatches();
      if (restore?.only && matches?.size) {
        applyFilter(true);
        restorePosition(restore.top);
        restore = undefined;
      }
      if (filter.getAttribute('aria-pressed') === 'true') applyFilter(!!matches?.size);
      labels();
    } else if (data.type === 'musicCover') {
      for (const id of data.ids) {
        const image = rows.get(id).row.querySelector('img');
        image.onerror = () => { image.onerror = null; image.src = 'cover-empty.svg'; };
        image.src = data.image;
      }
    }
  }
  return { receive, isLiked: id => likedTracks.has(id) };
}
