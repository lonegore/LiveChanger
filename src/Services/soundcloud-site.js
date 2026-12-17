function connectSoundCloudSite(getAudio) {
  const find = selector => document.querySelector(selector);
  document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = `
      html { color-scheme: dark; scrollbar-width: thin; scrollbar-color: #67676b transparent; }
      .banner.m-get_heard, .banner.m-go_plus, .adContainer, .sidebarModule.m-ad { display: none !important; }
      @media (max-width: 1039px) {
        body, #app, .l-container, .l-fullwidth, .header, .playControls { min-width: 0 !important; }
        .l-container, .header__inner, .playControls__wrapper { width: 100% !important; box-sizing: border-box; }
        .header__inner, .playControls__wrapper { padding-inline: 10px !important; }
        .header__left, .header__right { width: auto !important; flex: none !important; }
        .header__middle, .playControls__timeline { min-width: 0 !important; flex: 1 !important; }
        .header__logo, .header__navWrapper, .header__navMenu, .header__navMenu li { width: auto !important; }
        .header__logoLink-wordmark { display: none !important; }
        .header__logoLink-iconOnly { display: block !important; }
        .header__navMenuItem { width: auto !important; padding-inline: 7px !important; margin: 0 !important; }
        .playControls__soundBadge { width: 28% !important; min-width: 0 !important; }
        .playControls__castControl, .header .uploadButton { display: none !important; }
      }
      @media (max-width: 850px) {
        .header .signupButton, .l-sidebar-right { display: none !important; }
        .l-fluid-fixed .l-main, .l-listen-main, .l-about-main, .l-main-content { margin-right: 0 !important; padding-right: 0 !important; }
        .fullListenHero__foreground { padding-right: 260px !important; }
        .fullListenHero__foreground .fullHero__artwork { width: 204px !important; height: 204px !important; }
        .fullListenHero__foreground .fullHero__info { display: none !important; }
        .fullListenHero__foreground .fullHero__playerArea { right: 260px !important; }
        .playControls__elements > * { margin-inline: 3px !important; }
        .playbackSoundBadge__actions { flex-shrink: 0; }
      }
      @media (max-width: 685px) {
        .header__logo { display: none !important; }
        .header__search { padding-inline: 6px !important; }
        .playControls__soundBadge { width: 23% !important; }
        .fullListenHero__foreground { padding-right: 184px !important; }
        .fullListenHero__foreground .fullHero__artwork { width: 132px !important; height: 132px !important; }
        .fullListenHero__foreground .fullHero__playerArea { right: 32px !important; }
      }
    `;
    document.head.append(style);
  }, { once: true });

  // Only translate navigation and player controls, never user content.
  const labels = new Map(Object.entries({
    Home: 'Главная', Feed: 'Лента', Library: 'Медиатека', Search: 'Поиск',
    'Search for artists, bands, tracks, podcasts': 'Поиск артистов, групп, треков и подкастов',
    'Create a SoundCloud account': 'Создать аккаунт SoundCloud',
    'Sign in': 'Войти', 'Create account': 'Регистрация', Upload: 'Загрузить',
    'Settings and more': 'Настройки и другое', Play: 'Слушать', Pause: 'Пауза',
    Next: 'Далее', Previous: 'Назад', Shuffle: 'Перемешать', Repeat: 'Повтор',
    Volume: 'Громкость', Mute: 'Выключить звук', Unmute: 'Включить звук',
    'Next up': 'Очередь', 'Repeat one': 'Повтор трека', 'Repeat all': 'Повтор очереди',
    'Skip to previous': 'Предыдущий трек', 'Skip to next': 'Следующий трек',
    'Pause current': 'Приостановить', 'Play current': 'Воспроизвести', 'Repeat track': 'Повторить трек',
    Like: 'Нравится', Unlike: 'Убрать лайк', Follow: 'Подписаться', Following: 'Вы подписаны',
    'Discover Tracks and Playlists': 'Подборки треков и плейлистов',
  }));
  const original = new Map([...labels].map(([en, ru]) => [ru, en]));
  let russian = false, header, player;
  const updates = new MutationObserver(records => {
    if (records.some(({ target }) => !target.closest('.playControls__timeline, .headerSearch__options'))) translate();
  });
  function translate() {
    const dictionary = russian ? labels : original;
    for (const control of document.querySelectorAll(
      '.header__navMenuItem, .header .loginButton, .header .signupButton, .header .uploadButton, ' +
      '.header__moreButton, .headerSearch input, .headerSearch__submit, .playControls button, ' +
      '.header .sc-button-label, .header .sc-visuallyhidden, .uploadButton__title, ' +
      '.playControls button .sc-button-label, .playControls button .sc-visuallyhidden, .playControls .repeatControl > div, ' +
      '.playControls .volume__label, .discoverPage__title')) {
      for (const attr of ['title', 'aria-label', 'placeholder']) {
        const value = dictionary.get(control.getAttribute(attr));
        if (value) control.setAttribute(attr, value);
      }
      for (const node of control.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE) continue;
        const value = dictionary.get(node.data.trim());
        if (value) node.data = value;
      }
    }
  }
  function watchControls() {
    updates.disconnect();
    header = find('.header__inner');
    player = find('.playControls__elements');
    translate();
    if (russian) for (const element of [header, player]) {
      if (element) updates.observe(element, { childList: true, subtree: true,
        attributes: true, attributeFilter: ['title', 'aria-label', 'placeholder'] });
    }
  }
  let mounting;
  window.liveChangerLanguage = language => {
    clearInterval(mounting);
    russian = language === 'ru';
    watchControls();
    // The placeholder header can be replaced during hydration.
    if (russian) {
      let attempts = 0;
      mounting = setInterval(() => {
        if (header !== find('.header__inner') || player !== find('.playControls__elements')) watchControls();
        if (++attempts >= 20) clearInterval(mounting);
      }, 250);
    }
  };

  // Use the site's own volume curve and persistence. Its slider collapses
  // when the pointer leaves the player, including on the LiveChanger tab.
  function setVolume(volume, slider, percent) {
    const bar = volume.querySelector('.volume__sliderBackground');
    if (!bar || !slider || !Number.isFinite(percent)) return false;
    const added = ['expanded', 'hover'].filter(name => !volume.classList.contains(name));
    volume.classList.add(...added);
    try {
      const { top, height } = bar.getBoundingClientRect();
      if (!height) return false;
      const clientY = Math.round(top + 4 + height * (1 - Math.min(100, Math.max(0, percent)) / 100));
      for (const type of ['mousedown', 'mouseup']) {
        slider.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window,
          clientY, buttons: type === 'mousedown' ? 1 : 0 }));
      }
      return true;
    } finally { volume.classList.remove(...added); }
  }
  // SoundCloud appends segments to MediaSource on the page's own timers.
  // Look at the range containing the playhead, not a later range left by a seek.
  function needsBuffer(audio) {
    if (!audio || audio.paused || audio.ended || audio.error || !Number.isFinite(audio.duration)) return false;
    const at = audio.currentTime, ranges = audio.buffered;
    for (let i = 0; i < ranges.length; ++i) {
      if (ranges.start(i) > at + .05 || ranges.end(i) < at) continue;
      const end = ranges.end(i);
      return end < audio.duration - .1 && end - at < 4 * audio.playbackRate;
    }
    return at < audio.duration - .1;
  }
  const guest = () => !!find('.header .loginButton');
  function likeState(button) {
    if (!button || button.disabled) return 0;
    return button.classList.contains('sc-button-selected') || button.getAttribute('aria-pressed') === 'true' ||
      /^(Unlike|Liked|Убрать лайк)$/i.test(button.getAttribute('aria-label') || button.title) ? 2 : 1;
  }
  const badge = () => find('.playbackSoundBadge__titleLink');
  function stationSeed(title) {
    const link = badge();
    return title && link?.title === title && /^\/[\w-]+\/[\w-]+$/.test(link.pathname) && link.pathname.length <= 600
      ? link.pathname : null;
  }

  // SoundCloud's "Go to station" opens a playlist, but doesn't start it.
  // Advance one step per host poll, with no pending clicks after cancellation.
  let stationRequest;
  window.liveChangerFinishStation = () => {
    const more = stationRequest?.more;
    stationRequest = null;
    if (more?.isConnected && more.classList.contains('sc-button-selected')) more.click();
  };
  function startStation(seed) {
    const current = stationRequest;
    if (!current) {
      if (find('.moreActions')) return 'unavailable';
      stationRequest = { seed };
      if (location.pathname !== seed) badge().click();
      return 'waiting';
    }
    if (current.seed !== seed) return 'changed';
    if (current.played) return 'clicked';
    if (!current.more) {
      if (location.pathname !== seed) return 'waiting';
      const more = find('.listenEngagement__actions .sc-button-more');
      if (!more || more.disabled) return 'waiting';
      if (find('.moreActions')) return 'unavailable';
      current.more = more;
      more.click();
      return 'waiting';
    }
    if (!current.opening) {
      if (location.pathname !== seed || !current.more.isConnected) return 'changed';
      const station = find('.moreActions .sc-button-startstation');
      if (!station || !current.more.classList.contains('sc-button-selected')) return 'waiting';
      if (station.disabled) return 'unavailable';
      current.opening = true;
      station.click();
      return 'waiting';
    }
    const list = location.pathname.match(/^\/discover\/sets\/(track-stations:\d+)$/)?.[1];
    if (!list) return 'waiting';
    const belongs = link => new URLSearchParams(link.search).get('in_system_playlist') === list;
    const tracks = [...document.querySelectorAll('.trackItem__trackTitle')].filter(belongs);
    if (!tracks.length) return 'waiting';
    if (tracks[0].pathname !== seed) return 'changed';
    // The first item is the seed; don't restart the song the user just heard.
    for (const track of tracks) {
      if (track.pathname === seed) continue;
      const play = track.closest('.trackItem.m-playable')?.querySelector('.trackItem__play .playButton');
      if (!play || play.classList.contains('disabled')) continue;
      current.played = true;
      play.click();
      return 'clicked';
    }
    return 'waiting';
  }

  function queueItem(item) {
    const link = item.querySelector('.queueItemView__title a');
    const image = item.querySelector('.queueItemView__artworkImage [style]')?.style.backgroundImage;
    const play = item.querySelector('.queueItemView__playButton .sc-button-play');
    const remove = item.querySelector('.queueItemView__remove');
    const like = item.querySelector('.queueItemView__like');
    return { play, remove, like, row: {
      title: link?.textContent.trim().slice(0, 240), artist: item.querySelector('.queueItemView__username')?.textContent.trim().slice(0, 240) || '',
      identity: link?.pathname, cover: image?.match(/^url\(["']?(https:[^"')]+)["']?\)$/)?.[1],
      like: likeState(like), play: !!play, remove: !!remove && !remove.disabled,
    } };
  }
  let request;
  window.liveChangerQueue = (read, cancel, edit) => {
    const panel = find('.playControls__queue .queue');
    if (!read) {
      if (request?.opened === panel && panel?.classList.contains('m-visible')) panel.querySelector('.queue__hide')?.click();
      request = null;
      return true;
    }
    if (!panel) return null;
    if (!request) {
      request = { track: badge()?.pathname };
      if (!panel.classList.contains('m-visible')) {
        request.opened = panel;
        find('.playbackSoundBadge__showQueue')?.click();
        return null;
      }
    }
    if (request.playing) return { rows: [] };
    if (request.track !== badge()?.pathname) return false;
    if (!panel.classList.contains('m-visible')) return null;
    // The site virtualizes the queue. DOM order can differ from playback order after a removal.
    const items = [...panel.querySelectorAll('.queueItemView')].sort((a, b) =>
      a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    const active = items.findIndex(item => item.classList.contains('m-active'));
    const toggle = panel.querySelector('.queueFallback__toggle input[type=checkbox]');
    if (active < 0 && (items.length || !toggle)) return null;
    if (active >= 0 && request.track && items[active].querySelector('.queueItemView__title a')?.pathname !== request.track) return null;
    const upcoming = items.slice(active + 1, active + 51).map(queueItem);
    const rows = upcoming.map(item => item.row);
    if (rows.some(row => !row.title)) return null;
    const station = !rows.length && toggle ? toggle.checked : null;
    const snapshot = { rows, station };
    if (!edit) return snapshot;
    const { index, expected, action, liked, enabled } = edit;
    if (action === 'station') {
      if (station == null || typeof enabled !== 'boolean') return false;
      if (station === enabled) return snapshot;
      if (!request.clicked) {
        request.clicked = true;
        toggle.click();
      }
      return null;
    }
    const target = upcoming[index];
    const matches = target && target.row.identity === expected?.identity && target.row.title === expected.title &&
      target.row.artist === expected.artist;
    if (request.clicked && action === 'remove') return !matches || rows.length < request.count ? snapshot : null;
    if (!matches) return false;
    if (action === 'like') {
      if (guest() || !target.row.like || typeof liked !== 'boolean') return false;
      if ((target.row.like === 2) === liked) return snapshot;
    }
    if (request.clicked) return null;
    if (!['like','remove','play'].includes(action) || !target.row[action]) return false;
    request.clicked = true;
    request.count = rows.length;
    request.playing = action === 'play';
    target[action].click();
    return null;
  };
  window.liveChangerDock = (action, key, amount, title, artist, identity) => {
    const audio = getAudio();
    const metadata = navigator.mediaSession?.metadata;
    const previous = find('.playControls .skipControl__previous, .playControls__prev button, button.playControls__prev');
    const next = find('.playControls .skipControl__next, .playControls__next button, button.playControls__next');
    let toggle = find('.playControls .playControl, .playControls__play button, button.playControls__play');
    const available = button => !!button && !button.disabled && !button.classList.contains('disabled');
    // On reload SoundCloud restores its bottom bar before it creates Audio or Media Session.
    const restored = !audio && !metadata?.title;
    const link = restored && badge();
    const single = restored && !link && !available(toggle) && /^\/[\w-]+\/[\w-]+$/.test(location.pathname)
      && find('.fullListenHero .soundTitle__playButtonHero .playButton');
    if (single) toggle = single;
    const name = metadata?.title || link?.title || (single && find('.soundTitle__title')?.textContent.trim()) || '';
    const performer = metadata?.artist || (link && find('.playbackSoundBadge__lightLink')?.title) ||
      (single && find('.soundTitle__username')?.innerText.trim()) || '';
    const playing = audio ? !audio.paused : !!toggle?.classList.contains('playing');
    const seed = stationSeed(name);
    const volume = find('.playControls .volume');
    const slider = volume?.querySelector('.volume__sliderWrapper');
    const shuffle = find('.playControls .shuffleControl');
    const repeat = find('.playControls .repeatControl');
    const like = find('.playbackSoundBadge__like');
    if (action) {
      if (key !== 'soundcloud') return 'changed';
      if (title !== undefined && (title !== name || artist !== performer)) return 'changed';
      if (action === 'continueGuest') {
        if (audio || playing || !guest() || identity !== seed) return 'changed';
        const close = find('.auth-modal:not(.invisible) > button.modal__closeButton');
        if (!close) return 'waiting';
        close.click();
        return 'clicked';
      }
      if (action === 'mix') return identity && identity === stationSeed(title) ? startStation(identity) : 'changed';
      if (action === 'like') {
        if (guest() || !likeState(like) || badge()?.title !== title) return 'unavailable';
        if ((likeState(like) === 2) !== amount) like.click();
        return 'clicked';
      }
      if (action === 'play' || action === 'pause') {
        if (identity && identity !== seed) return 'changed';
        if (playing === (action === 'play')) return 'clicked';
        if (!audio && !name) return 'unavailable';
        if (!audio && action === 'play' && available(toggle)) {
          if (find('.auth-modal:not(.invisible)')) return 'login';
          // SoundCloud also listens for the initial press to initialize audio.
          for (const type of ['mousedown', 'mouseup'])
            toggle.dispatchEvent(new MouseEvent(type, { bubbles: true, view: window, buttons: type === 'mousedown' ? 1 : 0 }));
        }
        action = 'toggle';
      }
      if (action === 'volume') return volume && setVolume(volume, slider, amount) ? 'clicked' : 'unavailable';
      if (action === 'seek') {
        if (!audio || !Number.isFinite(audio.duration) || !Number.isFinite(amount) ||
            amount < 0 || amount > audio.duration) return 'unavailable';
        audio.currentTime = amount;
        return 'clicked';
      }
      const button = action === 'mute' ? volume?.querySelector('.volume__button') :
        action === 'shuffle' ? shuffle : action === 'repeat' ? repeat : action === 'previous' ? previous :
        action === 'next' ? next : action === 'toggle' ? toggle : null;
      if (!available(button)) return 'unavailable';
      button.click();
      return 'clicked';
    }
    if (russian && (header !== find('.header__inner') || player !== find('.playControls__elements'))) watchControls();
    const level = Number.parseFloat(slider?.getAttribute('aria-valuenow'));
    const timeline = link && find('.playbackTimeline__progressWrapper');
    const clock = timeline ? [Number(timeline.ariaValueNow), Number(timeline.ariaValueMax), 0] : window.liveChangerRate();
    const artwork = restored && find(single ? '.fullHero__artwork [style]' : '.playbackSoundBadge__avatar [style]');
    const cover = metadata?.artwork?.[0]?.src || (artwork && artwork.style.backgroundImage
      .match(/^url\(["']?(https:[^"')]+)["']?\)$/)?.[1]?.replace(/-t\d+x\d+\.jpg$/, '-t500x500.jpg'));
    return {
      key: 'soundcloud', title: name, artist: performer,
      needsTrack: !!toggle && !available(toggle) && !name && restored,
      identity: seed, mix: !!seed && !stationRequest,
      like: metadata?.title && badge()?.title === metadata.title ? likeState(like) : 0, loginRequired: guest(),
      cover: cover || null, clock,
      previous: available(previous), next: available(next), toggle: available(toggle),
      playing, seek: !!audio?.seekable.length, needsBuffer: needsBuffer(audio),
      volume: Number.isFinite(level) ? Math.round(level * 100) : null,
      mute: volume?.classList.contains('muted') ? 2 : 1,
      shuffle: !shuffle ? 0 : shuffle.classList.contains('m-shuffling') ? 2 : 1,
      repeat: !repeat ? 0 : repeat.classList.contains('m-one') ? 3 : repeat.classList.contains('m-all') ? 2 : 1,
    };
  };
}
