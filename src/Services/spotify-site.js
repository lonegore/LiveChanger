// Spotify keeps its media pipeline. Only use standard media controls, never a Web Audio source.
(() => {
  'use strict';
  const find = (root, selector) => root?.querySelector(selector);
  const test = (root, id) => find(root, `[data-testid="${id}"]`);
  const all = (root, selector) => [...(root?.querySelectorAll(selector) || [])];
  const clean = text => (text || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  const text = node => clean(node?.textContent);
  const label = node => clean(node?.getAttribute('aria-label'));
  const enabled = node => !!node && !node.disabled && node.getAttribute('aria-disabled') !== 'true';
  const checked = node => node?.getAttribute('aria-checked') ?? node?.getAttribute('aria-pressed') ?? node?.getAttribute('data-active');
  const button = (root, pattern) => all(root, 'button[aria-label]').find(node => pattern.test(label(node)));
  const bar = () => test(document, 'now-playing-bar');
  const guest = () => !!(test(document, 'login-button') || test(document, 'signup-bar'));
  const adPlaying = player => !!player?.dataset.testadtype && player.dataset.testadtype !== 'ad-type-none';
  let local, target = 0;
  const activeMedia = new Set();
  const originals = new Map();
  function restore(element) {
    const saved = originals.get(element);
    if (!saved) return;
    originals.delete(element);
    try {
      element.defaultPlaybackRate = saved.base;
      element.playbackRate = saved.rate;
      element.preservesPitch = saved.pitch;
    } catch { /* The site may already have discarded this element. */ }
  }
  function applyTempo(element) {
    if (!element || element.ended) return false;
    if (!originals.has(element)) originals.set(element, {
      rate: element.playbackRate, base: element.defaultPlaybackRate, pitch: element.preservesPitch
    });
    try {
      if (element.preservesPitch) element.preservesPitch = false;
      // Reloading a media resource resets playbackRate to defaultPlaybackRate.
      if (element.defaultPlaybackRate !== target) element.defaultPlaybackRate = target;
      if (element.playbackRate !== target) element.playbackRate = target;
      if (element.playbackRate === target && element.preservesPitch === false) return true;
    } catch { /* Some players reject speed changes. */ }
    restore(element);
    return false;
  }
  const audible = element => element && !element.paused && !element.ended && !element.muted;
  function activate(element) {
    if (!audible(element) || element.duration < 5 ||
        !(element instanceof HTMLAudioElement || element.mediaKeys)) return;
    activeMedia.add(element);
    // The next player can start before the outgoing one has finished.
    if (element !== local && !audible(local)) {
      restore(local);
      local = element;
    }
    if (target && !adPlaying(bar())) applyTempo(element);
  }
  function mediaChanged({target: element, type}) {
    if (type === 'pause' || type === 'ended' || type === 'emptied' || element.muted) {
      if (audible(element)) return;
      activeMedia.delete(element);
      if (local === element) local = [...activeMedia].find(audible) || element;
      if (local !== element || element.ended) restore(element);
    } else if (type === 'ratechange') {
      if (target && originals.has(element) && !adPlaying(bar())) applyTempo(element);
    } else activate(element);
  }
  // Detached Audio elements don't send events to the document. Listen through
  // rebuffering and seeks, even when play() isn't called again.
  const watched = new WeakSet();
  function watch(element) {
    if (watched.has(element)) return;
    watched.add(element);
    for (const event of ['play', 'playing', 'loadedmetadata', 'ratechange', 'seeked', 'volumechange', 'pause', 'ended', 'emptied'])
      element.addEventListener(event, mediaChanged);
  }
  const playMedia = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    watch(this);
    return playMedia.apply(this, args);
  };
  document.addEventListener('playing', event => {
    if (!(event.target instanceof HTMLMediaElement) || watched.has(event.target)) return;
    watch(event.target);
    activate(event.target);
  }, true);
  window.liveChangerRate = percent => {
    if (percent !== undefined) target = percent >= 75 && percent <= 125 ? percent / 100 : 0;
    if (!target || adPlaying(bar())) {
      for (const element of originals.keys()) restore(element);
      return target ? [] : null;
    }
    if (!audible(local)) {
      for (const element of all(document, 'audio,video')) {
        watch(element);
        activate(element);
      }
    }
    if (local?.ended) return [];
    for (const element of activeMedia) if (element !== local && audible(element)) applyTempo(element);
    if (!applyTempo(local)) return null;
    return Number.isFinite(local.duration) && local.duration > 0
      ? [local.currentTime, local.duration, local.paused || local.readyState < 3 ? 0 : local.playbackRate] : [];
  };
  const click = node => {
    if (!enabled(node)) return 'unavailable';
    node.click();
    return 'clicked';
  };

  document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = `
      @media (max-width: 860px) {
        html, body, #main, [data-testid=root], [data-testid=now-playing-bar] { min-width: 0 !important }
        [data-testid=root] > div:has(> [data-testid=global-nav-bar]) {
          grid-template-columns: 64px minmax(0, 1fr) 32px !important;
        }
        [data-testid=root] > div > div:has(> nav) {
          width: 64px !important; min-width: 0 !important; overflow: hidden; border-radius: 8px;
        }
        [data-testid=root] > div > div:has(> nav):is(:hover, :focus-within) {
          width: min(310px, 60vw) !important; z-index: 20; position: relative; background: #121212;
        }
        [data-testid=root] > div > div:has([data-testid=queue-panel], [data-testid=now-playing-view]) {
          justify-self: end; position: relative; z-index: 15;
        }
        [data-testid=global-nav-bar] a[href*="/download"], [data-testid=global-nav-bar] [data-testid=signup-button] {
          display: none !important;
        }
      }`;
    document.head.append(style);
  }, { once: true });

  function artwork(url) {
    const match = /^https:\/\/(?:i\.scdn\.co|image-cdn-[a-z0-9-]+\.spotifycdn\.com)\/image\/([a-f0-9]{40})(?:[?#].*)?$/.exec(url);
    if (!match) return null;
    // Album projections (WebP and JPEG) share the final 24 digits. Keep a
    // stable JPEG identity; the queue requests its 64px variant in CoverCatalog.
    return 'https://i.scdn.co/image/' + match[1].replace(/^ab67616d[a-f0-9]{8}/, 'ab67616d0000b273');
  }
  function rowArtwork(root) {
    // Encore can supply a placeholder src while the real thumbnail is still lazy.
    for (const image of all(root, 'img, source, [data-src], [style*="/image/"]')) {
      const cover = artwork(image.currentSrc) || artwork(image.src) || artwork(image.getAttribute('data-src'));
      if (cover) return cover;
      const candidates = [image.srcset, image.getAttribute('data-srcset'), image.getAttribute('style')];
      for (const value of candidates) {
        if (!value) continue;
        for (const part of value.split(/[\s,'"()]+/)) {
          const found = artwork(part);
          if (found) return found;
        }
      }
    }
    return null;
  }
  function track(root, metadata) {
    const links = all(root, 'a[href*="/track/"], a[href*="/episode/"]');
    const link = test(root, 'context-item-link') || links.find(node => text(node)) || links[0] ||
      find(root, 'a[href*="highlight=spotify"],a[href^="spotify:track:"]');
    // The title often links to the album with ?highlight=spotify:track:… .
    const uri = link?.getAttribute('href') || link?.pathname || '';
    const ref = uri.replace(/%3A/gi, ':').match(/(?:\/|(?:^|[?&]highlight=)spotify:)(track|episode)[/:]([a-zA-Z0-9]{22})(?=[/?&#]|$)/) ||
      (root?.getAttribute('data-uri') || link?.getAttribute('data-uri') || '').match(/^spotify:(track|episode):([a-zA-Z0-9]{22})$/);
    const identity = ref ? `/${ref[1]}/${ref[2]}` : '';
    const title = text(link) || clean(metadata?.title);
    const artists = all(root, 'a[href*="/artist/"], a[href*="/show/"]').map(text).filter(Boolean);
    const matches = title && title === clean(metadata?.title);
    const artist = clean([...new Set(artists)].join(', ')) || text(test(root, 'context-item-info-artist')) ||
      (matches ? clean(metadata.artist) : '');
    const cover = (matches && artist === clean(metadata.artist) && artwork(metadata.artwork?.[0]?.src)) ||
      rowArtwork(root);
    return { title, artist, identity, cover };
  }
  function currentSong(widget) {
    const song = track(widget, navigator.mediaSession?.metadata);
    if (!song.identity && song.title && song.artist && song.cover && !find(widget, 'a[href*="/episode/"], a[href*="/show/"]'))
      song.identity = 'now:' + song.cover;
    return song;
  }
  function seconds(node) {
    const time = text(node).replace(/^[−-]/, '');
    return /^\d{1,3}:\d\d(?::\d\d)?$/.test(time) ? time.split(':').reduce((s, part) => s * 60 + Number(part), 0) : 0;
  }
  const range = (root, id) => find(test(root, id), 'input[type=range]');
  function change(input, ratio) {
    if (!enabled(input) || !(+input.max > 0) || !(ratio >= 0 && ratio <= 1)) return 'unavailable';
    // Restoring Spotify's 0.1 step immediately rounds e.g. 27% back to 30%.
    input.step = 'any';
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ratio * +input.max);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return 'clicked';
  }
  function playing(toggle) {
    if (!enabled(toggle)) return false;
    const name = label(toggle);
    if (/^(pause|пауза|приостановить)/i.test(name)) return true;
    if (/^(play|включить|воспроизвести|продолжить)/i.test(name)) return false;
    return navigator.mediaSession?.playbackState === 'playing';
  }
  window.liveChangerPlaying = pause => {
    const toggle = test(bar(), 'control-button-playpause');
    if (!playing(toggle)) return false;
    if (pause) toggle.click();
    return true;
  };

  const save = /^(?:(?:add|save) to (?:your )?liked songs|(?:добавить|сохранить) в (?:плейлист )?[«"]?любимые треки[»"]?)$/i;
  const unsave = /^(?:remove from (?:your )?liked songs|(?:удалить|убрать) из (?:плейлиста )?[«"]?любим(?:ых треков|ые треки)[»"]?)$/i;
  const remove = /^(?:remove from queue|удалить из очереди|убрать из очереди)$/i;
  const radio = /^(?:(?:go to |start )?(?:song|track) radio|(?:перейти к |к |включить |запустить )?радио по (?:треку|песне)|zum song-radio)$/i;
  function heart(root) {
    return button(root, /liked songs|любим(?:ые треки|ых треков)/i) || test(root, 'add-button') ||
      test(root, 'like-button') || test(root, 'control-button-heart') || test(root, 'add-to-library-button');
  }
  function liked(node) {
    if (!enabled(node)) return 0;
    const state = checked(node);
    return state === 'true' || unsave.test(label(node)) ? 2 : state === 'false' || save.test(label(node)) ? 1 : 0;
  }

  // WebView2 polls these actions while the hidden desktop layout mounts the menu.
  let menu, station, menuLike;
  const sameSong = (a, b) => a && a.identity === b.identity && a.title === b.title && a.artist === b.artist;
  const matchesItem = (node, pattern) => pattern.test(text(node)) || pattern.test(label(node)) || pattern.test(text(find(node, 'span')));
  const items = () => all(document, '[role=menuitem]');
  function closeMenu() {
    if (menu && items().length) {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      document.body.click();
    }
    menu = null;
  }
  function choose(root, identity, pattern) {
    if (!menu) {
      if (items().length) return 'unavailable';
      const more = test(root, 'more-button') || button(root, /^(more options|ещё|другие действия)/i);
      const link = test(root, 'context-item-link') || find(root, 'a[href*="/track/"],a[href*="highlight=spotify"]');
      if (!enabled(more) && !link) return 'unavailable';
      menu = { identity, pattern };
      if (enabled(more)) more.click();
      else link.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
      return 'waiting';
    }
    if (identity !== menu.identity || pattern !== menu.pattern) return 'changed';
    const list = items();
    if (!list.length) return 'waiting';
    if (pattern === 'inspect') {
      // Read the available action without changing the library.
      menuLike.state = list.some(node => matchesItem(node, unsave)) ? 2 : list.some(node => matchesItem(node, save)) ? 1 : 0;
      return 'read';
    }
    const item = list.find(node => matchesItem(node, pattern));
    if (!item) return 'unavailable';
    return click(item.closest('button') || find(item, 'button') || item);
  }
  function setLike(root, identity, target, allowMenu) {
    const node = heart(root), state = liked(node);
    if (typeof target !== 'boolean') return 'unavailable';
    if (state && (state === 2) === target) return 'clicked';
    const action = target ? save : unsave;
    // A checked plus can open a playlist picker. Only click an explicit like action.
    if (action.test(label(node))) return click(node);
    return allowMenu ? choose(root, identity, action) : 'unavailable';
  }
  window.liveChangerFinishStation = () => {
    closeMenu();
    station = null;
  };
  function songRadio(root, song) {
    if (!station) {
      const path = location.pathname;
      const result = choose(root, song.identity, radio);
      if (result !== 'clicked') return result;
      station = { path, seed: song.identity };
      return 'waiting';
    }
    if (station.seed !== song.identity) return 'changed';
    const actions = test(document, 'action-bar');
    if (!actions || !/\/(?:playlist\/[a-zA-Z0-9]{22}|radio\/track\/[a-zA-Z0-9]{22})/.test(location.pathname) ||
        location.pathname === station.path) return 'waiting';
    const play = test(actions, 'play-button');
    if (!enabled(play) || !/radio|радио/i.test(label(play) + text(find(document, 'main h1')) +
        text(test(document, 'entityTitle')) + text(test(document, 'entity-subtitle')))) return 'waiting';
    return playing(play) ? 'clicked' : click(play);
  }

  let matchedClock;
  function playbackClock(song, position, duration, active, ad) {
    // A background tab can leave the accessible slider several seconds behind.
    // Once matched, follow the media element through pauses and seeks.
    const rate = active ? (target && local?.playbackRate) || 1 : 0;
    const valid = !ad && local && !local.ended && Number.isFinite(local.currentTime) &&
      Number.isFinite(local.duration) && local.duration > 0;
    if (!valid || matchedClock?.element !== local || !sameSong(matchedClock, song) ||
        duration && Math.abs(local.duration - duration) >= 1.5) matchedClock = null;
    if (valid && !matchedClock && duration && Math.abs(local.duration - duration) < 1.5 &&
        (!local.paused || !active) && Math.abs(local.currentTime - position) < 2)
      matchedClock = { ...song, element: local };
    if (matchedClock && local.currentTime >= 0 && local.currentTime <= local.duration)
      return [local.currentTime, local.duration, !active || local.paused || local.readyState < 3 ? 0 : local.playbackRate];
    return [position, duration, rate];
  }

  window.liveChangerDock = (action, key, amount, title, artist, identity, allowMenu = false) => {
    const player = bar();
    if (!player) return action ? 'unavailable' : null;
    const widget = test(player, 'now-playing-widget') || player;
    const song = currentSong(widget);
    const loginRequired = guest();
    const ad = adPlaying(player);
    const toggle = test(player, 'control-button-playpause');
    const previous = test(player, 'control-button-skip-back'), next = test(player, 'control-button-skip-forward');
    const repeat = test(player, 'control-button-repeat');
    const shuffle = test(player, 'control-button-shuffle') || test(player, 'shuffle-button') ||
      test(player, 'control-button-smart-shuffle') || button(player, /shuffle|перемеш|случайн|вразброс|zufällig|zufallswiedergabe/i) ||
      find(player, '[data-testid*="shuffle" i]')?.closest('button') ||
      previous?.previousElementSibling?.closest('button[role=checkbox],button[aria-pressed],button[aria-checked]');
    const mute = test(player, 'volume-bar-toggle-mute-button'), volume = range(player, 'volume-bar');
    const seek = range(player, 'playback-progressbar');
    const elapsed = seconds(test(player, 'playback-position')), durationLabel = test(player, 'playback-duration');
    const displayed = seconds(durationLabel) + (/^[−-]/.test(text(durationLabel)) ? elapsed : 0);
    // The accessible slider can expose milliseconds while the label only shows whole seconds.
    const maximum = +seek?.max / 1000;
    const duration = maximum >= 1 && displayed && Math.abs(maximum - displayed) < 1.5 ? maximum : displayed;
    const position = seek && +seek.max > 0 ? +seek.value / +seek.max * duration : Math.min(elapsed, duration);
    const active = playing(toggle);
    const canSeek = !ad && enabled(seek) && +seek.max > 0 && duration > 0;
    const canRate = !ad && !loginRequired && !!song.identity && !song.identity.startsWith('/episode/');
    if (action) {
      if (key !== 'spotify' || (title !== undefined && (title !== song.title || artist !== song.artist ||
          identity !== song.identity))) return 'changed';
      if (action === 'volume') return change(volume, amount / 100);
      if (action === 'mute') return click(mute);
      if (loginRequired) return 'login';
      if (action === 'play' || action === 'pause')
        return !enabled(toggle) ? 'unavailable' : active === (action === 'play') ? 'clicked' : click(toggle);
      if (ad) return 'unavailable';
      if (action === 'seek' && canSeek) return change(seek, amount / duration);
      if (action === 'inspectLike' && canRate && identity) {
        if (!sameSong(menuLike, song)) menuLike = { ...song, state: 0 };
        return choose(widget, identity, 'inspect');
      }
      if (action === 'like' && canRate && identity) {
        const result = setLike(widget, identity, amount, allowMenu);
        if (result === 'clicked') menuLike = null;
        return result;
      }
      if (action === 'mix' && canRate && identity) return songRadio(widget, song);
      return click({ previous, next, shuffle, repeat, toggle }[action]);
    }
    const repeating = checked(repeat);
    const like = canRate ? liked(heart(widget)) : 0;
    if (!canRate || like || !sameSong(menuLike, song)) menuLike = null;
    const clock = target && window.liveChangerRate();
    const one = repeating === 'mixed' || /disable repeat|повторять один трек|повтор одного трека/i.test(label(repeat)) ||
      !!find(repeat, '[data-testid=repeat-one-icon], [aria-label*="Repeat one"]');
    return {
      key: 'spotify', ...song, loginRequired, needsTrack: loginRequired || !song.title,
      siteLyricsOpen: !lyrics?.opened && !!test(document, 'lyrics-line'),
      speedRejected: !!target && active && !ad && clock === null,
      toggle: !loginRequired && enabled(toggle), playing: active, seek: canSeek,
      previous: !ad && enabled(previous), next: !ad && enabled(next),
      clock: playbackClock(song, position, duration, active, ad),
      volume: enabled(volume) && +volume.max > 0 ? Math.round(+volume.value / +volume.max * 100) : null,
      mute: !enabled(mute) ? 0 : +volume?.value === 0 || /unmute|включить звук/i.test(label(mute)) ? 2 : 1,
      shuffle: ad || !enabled(shuffle) ? 0 : checked(shuffle) === 'true' || checked(shuffle) === 'mixed' ||
        /disable (?:smart )?shuffle|не перемеш|отключить|выключить|включить умное перемеш/i.test(label(shuffle)) ? 2 : 1,
      repeat: ad || !enabled(repeat) ? 0 : one ? 3 : repeating === 'true' ? 2 : 1,
      like: like || menuLike?.state || 0, needsLike: canRate && !like && !menuLike, mix: canRate
    };
  };

  const lyricButton = () => test(bar(), 'lyrics-button') || test(bar(), 'control-button-lyrics') ||
    button(bar(), /lyrics|^(?:(?:показать|скрыть) )?текст(?: песни| трека)?$|songtext/i) ||
    find(bar(), 'button[title="Текст"], button[title="Lyrics"], button[value=lyrics]');
  const lyricPanel = () => find(document, '[data-testid=lyrics-view], [data-testid=lyrics-page], [data-testid=lyrics-content], .lyrics-lyricsContent-lyricsContent, .Root__lyrics-cinema [style*="--lyrics-color-active"], .Root__lyrics-cinema:has([data-testid=lyrics-line])');
  const lyricRows = () => all(lyricPanel() || find(document, 'main'),
    '[data-testid=lyrics-line], [data-testid=fullscreen-lyric], .lyrics-lyricsContent-lyric, [data-lyrics-line]');
  const lyricText = row => (row.firstElementChild?.matches('div') ? row.firstElementChild : row).textContent.trim();
  function activeLyric(nodes) {
    const active = nodes.findIndex(row => row.matches('[aria-current=true], [aria-current=step], [data-active=true], [data-state=active], .lyrics-lyricsContent-active'));
    if (active >= 0) return active;
    // Spotify's cinema view marks the current line with a CSS scroll timeline.
    // Its class names change between releases. Inspect each distinct style once.
    const seen = new Set();
    for (const [i, node] of nodes.entries()) {
      const key = node.className + '|' + node.style.cssText;
      if (seen.has(key)) continue;
      seen.add(key);
      const style = getComputedStyle(node);
      if (style.viewTimelineName?.includes('--scroll-to-viewport-button-anim')) return i;
    }
    return -1;
  }
  let lyrics;
  function closeLyrics() {
    const control = lyricButton();
    if (lyrics?.opened && enabled(control) && (checked(control) === 'true' || lyricPanel() || /\/lyrics\/?$/.test(location.pathname)))
      control.click();
    lyrics = null;
  }
  function matchesLyrics(expected) {
    const player = bar();
    if (!player || guest() || adPlaying(player)) return false;
    const song = currentSong(test(player, 'now-playing-widget') || player);
    return sameSong(song, expected);
  }
  window.liveChangerLyrics = (serial, expected) => {
    if (!serial || !expected) {
      if (!serial || lyrics?.serial === serial) closeLyrics();
      return;
    }
    if (!matchesLyrics(expected)) return { status: 'missing' };
    if (lyrics?.serial !== serial) {
      const control = lyricButton();
      const visible = lyricPanel() || checked(control) === 'true' || /\/lyrics\/?$/.test(location.pathname);
      if (!visible && !enabled(control)) return { status: 'missing' };
      lyrics = { serial, expected, opened: !visible || !!lyrics?.opened };
      if (!visible) { control.click(); return null; }
    }
    const nodes = lyricRows();
    if (!nodes.length || nodes.length > 2000) return null;
    const active = activeLyric(nodes);
    if (active < 0 && !lyrics.rows) return null;
    if (lyrics.first !== nodes[0] || lyrics.rows?.length !== nodes.length) {
      const rows = nodes.map(lyricText);
      if (rows.some(row => row.length > 2000) || rows.join('').length > 100000) return { status: 'missing' };
      lyrics.first = nodes[0];
      lyrics.rows = rows;
      lyrics.active = active;
      return { rows, active };
    }
    if (active === lyrics.active || active < 0) return { status: 'following' };
    lyrics.active = active;
    return { active };
  };
  window.liveChangerSeekLyric = (serial, index) => {
    if (lyrics?.serial !== serial || !matchesLyrics(lyrics.expected)) return false;
    const row = lyricRows()[index];
    if (!row || lyricText(row) !== lyrics.rows?.[index]) return false;
    return click(find(row, 'button') || row) === 'clicked';
  };

  function queuePanel() {
    const panel = find(document, '[data-testid=queue-panel], [data-testid=queue-view], [data-testid=queue-page], aside[aria-label="Queue"], aside[aria-label="Очередь"], [role=complementary][aria-label="Очередь"], [role=complementary][aria-label="Queue"]');
    // The web sidebar can have no test id or accessible name of its own.
    // Its separate grids have accessible labels, even when the titles are links.
    const groups = all(panel || document, '[aria-rowcount]').filter(group =>
      panel || nowPlaying.test(label(group)) || /^(?:далее|дальше|на очереди|следующ|next (?:up|in queue|from)|als nächstes)/i.test(label(group)));
    if (groups.length) return groups;
    return panel ? [panel] : null;
  }
  const queueButton = () => test(bar(), 'queue-button') || test(bar(), 'control-button-queue') ||
    button(bar(), /queue|очеред|warteschlange/i) || find(bar(), 'button[title="Очередь"], button[title="Queue"], button[value=queue]');
  let openedQueue = false, editSent, emptyReads = 0, artworkReads = 0;
  const queueRow = '[data-testid=queue-track], [data-testid=queue-item], [data-testid=tracklist-row], [data-encore-id=listRow], [role=listitem], [role=row], [aria-posinset], li';
  const nowPlaying = /^(?:сейчас играет|сейчас воспроизводится|now playing|aktuelle wiedergabe)$/i;
  function queueSong(root) {
    const song = track(root);
    // In the sidebar Spotify often renders plain Encore titles instead of track links.
    const title = find(root, '[data-encore-id=listRowTitle], [id^="listrow-title-"], [data-testid=track-name]');
    const subtitle = find(root, '[data-encore-id=listRowSubtitle], [id^="listrow-subtitle-"], [data-testid=track-artist]');
    song.title ||= text(title);
    song.artist ||= text(subtitle).replace(/^(?:клип|музыкальный клип|music video|video|трек|song)\s*[·•]\s*/i, '');
    if (!song.identity && song.title && song.artist) song.identity = 'row:' + (song.cover || song.title);
    return song;
  }
  function matchesQueueSong(song, expected) {
    if (!expected.identity.startsWith('row:')) return song.identity === expected.identity;
    return song.title === expected.title && song.artist === expected.artist &&
      (!expected.cover || !song.cover || song.cover === expected.cover);
  }
  function rowsOf(panels) {
    const current = currentSong(test(bar(), 'now-playing-widget') || bar());
    const result = [];
    const roots = new Set();
    for (const node of panels.flatMap(panel => all(panel, queueRow))) {
      const root = node.closest('[aria-posinset]') || find(node, '[data-encore-id=listRow]') || node;
      roots.add(root);
    }
    let first = true;
    for (const root of roots) {
      const group = root.closest('[aria-rowcount]');
      const skipCurrent = first && !group;
      first = false;
      if (nowPlaying.test(label(group)) || root.closest('[data-testid=queue-panel-now-playing], [aria-current=true]')) continue;
      const song = queueSong(root);
      if (!song.identity || !song.title || (skipCurrent && matchesQueueSong(current, song))) continue;
      const play = test(root, 'play-button') || button(root, /^(?:play|включить|воспроизвести)(?: |$)/i);
      const rowControl = root.matches('[data-encore-id=listRow]') ? root : find(root, '[data-encore-id=listRow], :scope > [role=button]');
      const removeButton = test(root, 'remove-from-queue') || button(root, remove);
      result.push({ root, play, rowControl, removeButton, row: {
        ...song, like: liked(heart(root)), play: enabled(play || rowControl),
        remove: enabled(removeButton) || enabled(test(root, 'more-button')) || !!find(root, 'button[aria-haspopup=menu]')
      } });
      if (result.length === 200) break;
    }
    return result;
  }
  window.liveChangerQueue = (read, stop, edit) => {
    const panel = queuePanel();
    if (!read) {
      editSent = null;
      emptyReads = 0;
      artworkReads = 0;
      closeMenu();
      if (openedQueue && !panel && !stop) return false;
      if (openedQueue && panel) click(queueButton());
      openedQueue = false;
      return true;
    }
    if (guest()) return false;
    if (!panel) {
      if (!openedQueue) {
        const open = queueButton();
        if (!enabled(open) || checked(open) === 'true' || items().length) return false;
        openedQueue = true;
        open.click();
      }
      return null;
    }
    const entries = rowsOf(panel);
    if (!editSent) {
      const count = panel.reduce((n, group) =>
        n + (nowPlaying.test(label(group)) ? 0 : Math.max(0, +group.getAttribute('aria-rowcount') || 0)), 0);
      if (entries.length < Math.min(200, count) || panel.some(group => group.getAttribute('aria-busy') === 'true' || find(group, '[aria-busy=true]'))) {
        if (++emptyReads < 24) return null;
        if (!entries.length) return false;
      } else if (!entries.length && ++emptyReads < 10) return null;
      // Encore can mount the entire image element after the title. Leave
      // time in the host's read budget even when some tracks have no art.
      if (artworkReads < 7 && (edit ? edit.expected?.cover && !entries[edit.index]?.row.cover :
        entries.some(e => !e.row.cover))) {
        artworkReads++;
        return null;
      }
    }
    const rows = entries.map(entry => entry.row);
    if (!edit) return rows;
    const entry = entries[edit.index], expected = edit.expected;
    const same = entry && entry.row.identity === expected?.identity && entry.row.title === expected.title &&
      entry.row.artist === expected.artist;
    if (editSent) {
      if (edit.action === 'remove') return !same || rows.length < editSent.length ? rows : null;
      if (edit.action === 'play') return matchesQueueSong(currentSong(test(bar(), 'now-playing-widget') || bar()), expected) ? rows : null;
      return same && entry.row.like === (edit.liked ? 2 : 1) ? rows : null;
    }
    if (!same) return false;
    let result;
    if (edit.action === 'like') result = setLike(entry.root, expected.identity, edit.liked, true);
    else if (edit.action === 'play' && entry.row.play) {
      if (entry.play) result = click(entry.play);
      else {
        entry.rowControl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));
        result = 'clicked';
      }
    }
    else if (edit.action === 'remove' && entry.row.remove)
      result = enabled(entry.removeButton) ? click(entry.removeButton) : choose(entry.root, expected.identity, remove);
    if (result === 'waiting') return null;
    if (result !== 'clicked') return false;
    editSent = { length: rows.length };
    return null;
  };
})();
