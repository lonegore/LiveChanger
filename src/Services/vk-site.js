// Installed only in the top-level VK document, alongside the audio bridge.
const connectVkSite = getAudio => {
  const style = new CSSStyleSheet();
  style.replaceSync(`
    #ads_left, #left_ads, #ads_wrapper, #apps_ads_wrap, ._ads_block_data_w,
    .post_marked_as_ads, ._ads_promoted_post, div[data-ad], section[class^="ImageBanner-"],
    [data-testid="left_menu_ads"], [data-testid="ads_left"], iframe[src^="https://ad.mail.ru/"] {
      display: none !important;
    }

    html:root, body { scrollbar-width: auto !important; scrollbar-color: auto !important; }
    html:root::-webkit-scrollbar, body::-webkit-scrollbar {
      width: 14px !important; height: 14px !important; background: transparent !important;
    }
    html:root::-webkit-scrollbar:vertical, body::-webkit-scrollbar:vertical {
      background:
        radial-gradient(circle farthest-side at left bottom, transparent calc(100% - var(--lc-rim-aa)),
          var(--lc-rim, #323138) calc(100% + var(--lc-rim-aa))) top right / var(--lc-rim-size) var(--lc-rim-size) no-repeat,
        radial-gradient(circle farthest-side at left top, transparent calc(100% - var(--lc-rim-aa)),
          var(--lc-rim, #323138) calc(100% + var(--lc-rim-aa))) bottom right / var(--lc-rim-size) var(--lc-rim-size) no-repeat !important;
    }
    html:root::-webkit-scrollbar-button, body::-webkit-scrollbar-button {
      display: none !important; width: 0 !important; height: 0 !important;
    }
    html:root::-webkit-scrollbar-track, body::-webkit-scrollbar-track {
      background: transparent !important; margin: 12px !important;
    }
    html:root::-webkit-scrollbar-thumb, body::-webkit-scrollbar-thumb {
      border: 4px solid transparent !important; border-radius: 12px !important;
      background: rgba(144,144,148,.55) padding-box !important; min-height: 36px;
    }
    html:root::-webkit-scrollbar-thumb:hover, body::-webkit-scrollbar-thumb:hover {
      background-color: rgba(144,144,148,.88) !important;
    }
    [data-lc-covered-player] { clip-path: inset(100%) !important; }
  `);
  document.adoptedStyleSheets.push(style);

  // VK ID sometimes lands on the feed. Wait for the signed-in navigation
  // rather than redirecting a login form. Allow subsequent manual navigation.
  const opened = 'livechanger.openedMusic';
  let retry;
  function landing() {
    clearTimeout(retry);
    let attempts = 0;
    function check() {
      if (getAudio()) return;
      if (!document.querySelector(
        '#l_aud, #l_audio, a[href="/music"], #side_bar a[href^="/audio"], [data-testid="leftmenu_item_music"]'
      )) {
        if (++attempts < 30) retry = setTimeout(check, 350);
        return;
      }
      window.navigation?.removeEventListener('currententrychange', landing);
      try {
        if (sessionStorage.getItem(opened)) return;
        sessionStorage.setItem(opened, '1');
      } catch { return; }
      if (!/^\/(?:music|audio)(?:[/-]|\d|$)/.test(location.pathname)) location.replace('/music');
    }
    retry = setTimeout(check, 0);
  }
  document.addEventListener('DOMContentLoaded', landing, { once: true });
  window.navigation?.addEventListener('currententrychange', landing);

  // VK mounts and replaces its player after the page loads. Its queue and
  // volume survive even when the controls aren't mounted in the hidden tab.
  function player() {
    try { return typeof getAudioPlayer === 'function' ? getAudioPlayer() : null; }
    catch { return null; }
  }
  // The playback queue is already in shuffle order. Never edit the source
  // playlist or library, and never pass a full VK audio tuple to the host.
  const audioId = track => Array.isArray(track) && /^\d+$/.test(track[0]) && /^-?\d+$/.test(track[1])
    ? `${track[1]}_${track[0]}` : null;
  // VK's queue contains HTML character references, unlike Media Session.
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  function label(value) {
    if (typeof value !== 'string') return '';
    return value.replace(/&(amp|lt|gt|quot|apos|nbsp|#(?:\d+|[xX][\da-fA-F]+));/g, (original, entity) => {
      if (entity[0] !== '#') return entities[entity];
      const code = Number(entity.slice(1).replace(/^x/i, '0x'));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : original;
    }).trim().slice(0, 240);
  }
  let queueRead;
  window.liveChangerQueue = (read, cancel, edit) => {
    if (!read) {
      queueRead = null;
      return true;
    }
    const site = player();
    const queue = site?.getPlaylistQueue?.();
    const current = site?.getCurrentAudio?.();
    const key = audioId(current);
    if (!key || !Array.isArray(queue?.list)) return null;
    const list = queue.list;
    const index = queue.indexOfAudio?.(current) ?? list.findIndex(item => audioId(item) === key);
    if (index < 0 || audioId(list[index]) !== key) return null;
    const request = queueRead ??= { queue, key };
    if (request.queue !== queue || request.key !== key) return false;
    if (request.loading) return null;
    const start = index + 1;
    const items = list.slice(start, start + 50);
    if (!request.loaded && typeof queue.getAudios === 'function' &&
        items.some(item => !item?.[3])) {
      request.loaded = request.loading = true;
      Promise.resolve(queue.getAudios(start, start + items.length)).catch(() => {})
        .finally(() => { request.loading = false; });
      return null;
    }
    const rows = [];
    for (const item of items) {
      const identity = audioId(item), title = label(item?.[3]);
      if (!identity || !title) break;
      rows.push({ identity, title, artist: label(item[4]),
        play: identity !== key && typeof site.operate === 'function', remove: typeof queue.remove === 'function' });
    }
    if (items.length && !rows.length) return false;
    if (!edit) return rows;
    const row = rows[edit.index];
    if (!row || row.identity !== edit.expected?.identity || row.title !== edit.expected.title ||
        row.artist !== edit.expected.artist || request.edited) return false;
    request.edited = true;
    if (edit.action === 'play' && row.play) {
      return site.operate(row.identity) === false ? false : [];
    }
    if (edit.action !== 'remove' || !row.remove || queue.remove(start + edit.index) !== true) return false;
    site.saveStateCurrentPlaylist?.();
    return window.liveChangerQueue(true);
  };
  const selectors = {
    shuffle: '[data-testid="ToggleShuffled"], .audio_page_player_shuffle',
    repeat: '[data-testid="AudioPlayerBlock_RepeatSwitcher"], .audio_page_player_repeat',
    mute: 'button[aria-label="Mute" i], button[aria-label="Unmute" i], ' +
      'button[aria-label="Включить звук"], button[aria-label="Выключить звук"]'
  };
  const playerBar = '[class*="AudioPlayerBlock"], [class*="AudioPlayerBar"], .audio_page_player';
  // VK can leave the in-page player painted just below its pinned copy.
  // Keep the original in the layout: removing it changes the pin threshold.
  const marker = '[data-testid="AudioPlayerBlock_ProgressBar"], [data-testid="audio-player-controls-state-button"], ' +
    '[data-testid="audioplayervolumeslider-bar-slider"], .audio_page_player';
  const modes = `${selectors.shuffle}, ${selectors.repeat}, [aria-label*="shuffle" i], [aria-label*="перемеш"]`;
  const parts = `${marker}, ${modes}`;
  let anchors = [], cards = [], covered, pinned, pending, changed = false;
  function scheduleBars() {
    if (!pending) pending = requestAnimationFrame(checkBars);
  }
  function barFor(anchor) {
    let node = anchor;
    while (node && node !== document.body && !node.querySelector(modes)) node = node.parentElement;
    if (!node || node === document.body) return;
    // Include a card's padding and border, but never the page or a list.
    while (node.parentElement && node.parentElement !== document.body) {
      const parent = node.parentElement;
      if (parent.offsetHeight > 96 || parent.offsetHeight < node.offsetHeight ||
          parent.offsetWidth > node.offsetWidth + 64 || getComputedStyle(node).position === 'fixed') break;
      node = parent;
    }
    return node;
  }
  // At scrollTop 0 VK can show both a fixed bar directly below the 48px
  // header and the rounded card 16px lower. Some versions omit the test
  // IDs from the clone or also mount a compact player in the header.
  function topDuplicate() {
    if (scrollY > 96 || !/^\/(?:music|audio)/.test(location.pathname)) return;
    const stack = document.elementsFromPoint(innerWidth * .58, 80);
    // Both clipped and pointer-events:none copies are absent from hit tests.
    // Check neighbouring cards as well, keeping the hit-tested bar in front.
    const candidates = new Set(stack);
    if (covered?.isConnected) candidates.add(covered);
    for (const el of stack) {
      if (el.previousElementSibling) candidates.add(el.previousElementSibling);
      if (el.nextElementSibling) candidates.add(el.nextElementSibling);
    }
    const rows = [];
    for (const node of candidates) {
      const box = node.getBoundingClientRect();
      if (box.width < 320 || box.height < 44 || box.height > 76 || box.top < 24 || box.top > 76 ||
          !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      rows.push({ node, box });
    }
    const label = el => el.textContent.replace(/\d+:\d\d|\s/g, '');
    for (const [index, front] of rows.entries()) {
      if (!stack.includes(front.node)) break;
      const a = front.box;
      // Prefer the outer card (including its border) over its content.
      for (const { node, box } of rows.slice(index + 1).reverse()) {
        if (node.contains(front.node) || front.node.contains(node) ||
            Math.abs(a.left - box.left) > 12 || Math.abs(a.right - box.right) > 12 ||
            Math.abs(a.height - box.height) > 10 || Math.abs(a.top - box.top) > 24) continue;
        const title = label(front.node);
        if ((title && title === label(node)) || (front.node.querySelector(parts) && node.querySelector(parts))) {
          pinned = front.node;
          return node;
        }
      }
    }
  }
  function checkBars() {
    pending = 0;
    if (changed) findBars();
    pinned = null;
    let behind = topDuplicate();
    const bars = cards.filter(node => node.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
    if (!behind && bars.length === 2 && !bars[0].contains(bars[1]) && !bars[1].contains(bars[0])) {
      const [a, b] = bars.map(node => node.getBoundingClientRect());
      const top = Math.max(a.top, b.top, 0), bottom = Math.min(a.bottom, b.bottom, innerHeight);
      if (a.width >= 320 && a.height >= 36 && a.height <= 96 && Math.abs(a.height - b.height) <= 12 &&
          Math.abs(a.left - b.left) <= 12 && Math.abs(a.right - b.right) <= 12 && bottom > top) {
        const stack = document.elementsFromPoint(a.left + a.width / 2, (top + bottom) / 2);
        const front = stack.find(el => bars.includes(el));
        if (front) behind = bars.find(node => node !== front);
      }
    }
    if (behind === covered) return;
    covered?.removeAttribute('data-lc-covered-player');
    covered = behind;
    covered?.setAttribute('data-lc-covered-player', '');
  }
  const barSizes = new ResizeObserver(scheduleBars);
  const barState = new MutationObserver(scheduleBars);
  function findBars() {
    changed = false;
    anchors = Array.from(document.querySelectorAll(marker));
    cards = anchors.length > 1 ? [...new Set(anchors.map(barFor).filter(Boolean))] : [];
    barSizes.disconnect();
    barState.disconnect();
    if (cards.length > 1) {
      for (const node of cards) {
        barSizes.observe(node);
        barState.observe(node, { attributeFilter: ['class', 'style', 'hidden'] });
      }
    }
  }
  window.addEventListener('scroll', () => {
    if (covered || cards.length > 1 || scrollY <= 96) scheduleBars();
  }, { capture: true, passive: true });
  window.addEventListener('scrollend', scheduleBars);
  window.addEventListener('resize', scheduleBars);
  window.addEventListener('load', scheduleBars);
  window.navigation?.addEventListener('currententrychange', scheduleBars);
  new MutationObserver(records => {
    if (changed) return;
    if ((pinned && !pinned.isConnected) || (covered && !covered.isConnected) ||
      anchors.some(node => !node.isConnected) || records.some(record =>
      Array.from(record.addedNodes).some(el => el.nodeType === 1 && (el.matches(parts) || el.querySelector(parts)))
    )) {
      changed = true;
      scheduleBars();
    }
  }).observe(document, { childList: true, subtree: true });

  function control(name) {
    const bar = document.querySelector(playerBar);
    const node = name === 'mute' ? bar?.querySelector(selectors.mute) :
      document.querySelector(selectors[name]) ?? Array.from(bar?.querySelectorAll('button[aria-label]') ?? [])
        .find(button => (name === 'shuffle' ? /shuffle|перемеш/i : /repeat|повтор/i).test(button.ariaLabel));
    return node?.closest('[disabled], [aria-disabled="true"]') ? null : node;
  }
  function buttonMode(name, click) {
    const node = control(name);
    if (!node) return 0;
    if (click) (node.closest('button, [role="button"]') ?? node).click();
    const state = node.dataset.teststate;
    if (name === 'repeat' && ['audio', 'track', 'one'].includes(state)) return 3;
    if (name === 'repeat' && state) return ['none', 'off', '0'].includes(state) ? 1 : 2;
    const active = node.dataset.testactive ?? node.getAttribute('aria-pressed');
    return (active == null ? node.classList.contains('active') : active === 'true') ? 2 : 1;
  }

  function shuffle(site, click) {
    const queue = site?.getPlaylistQueue?.();
    if (!queue || (typeof site.toggleShuffle !== 'function' && typeof queue.shuffle !== 'function'))
      return buttonMode('shuffle', click);
    if (click) {
      if (typeof site.toggleShuffle === 'function') site.toggleShuffle(!queue.shuffled);
      else queue.shuffle(!queue.shuffled);
    }
    return queue.shuffled ? 2 : 1;
  }
  function repeat(site, click) {
    if (typeof site?.isRepeatCurrentAudio !== 'function' || typeof site.isRepeatAll !== 'function')
      return buttonMode('repeat', click);
    const mode = site.isRepeatCurrentAudio() ? 3 : site.isRepeatAll() ? 2 : 1;
    if (typeof site.setRepeatState === 'function') {
      if (click) site.setRepeatState(['', 'queue', 'audio', 'none'][mode]);
    } else if (typeof site.toggleRepeatCurrentAudio === 'function' && typeof site.toggleRepeatAll === 'function') {
      if (click) {
        if (mode !== 3) site.toggleRepeatAll();
        if (mode !== 1) site.toggleRepeatCurrentAudio();
      }
    } else return buttonMode('repeat', click);
    return mode;
  }

  // Some versions expose gain (slider cubed), others the slider fraction.
  // Calibrate against VK's own slider, never by writing a probe volume.
  const volumeSelector = '[data-testid="audioplayervolumeslider-bar-slider"], ' +
    '[class*="AudioPlayerVolume"] [role="slider"], [role="slider"][aria-label*="volume" i], ' +
    '[role="slider"][aria-label*="ромкост"]';
  function sliderLevel(slider) {
    if (!slider?.hasAttribute('aria-valuenow')) return null;
    const value = Number(slider.getAttribute('aria-valuenow'));
    const max = Number(slider.getAttribute('aria-valuemax')) || 100;
    return value >= 0 && value <= max ? value / max : null;
  }
  let cubic = true, audible, lastWrite = -Infinity;
  function siteVolume(site, command, amount) {
    if (typeof site?.getVolume !== 'function' || typeof site.setVolume !== 'function') return null;
    const raw = site.getVolume();
    const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
    if (!Number.isFinite(value) || value < 0 || value > 1) return null;
    const muted = typeof site.isMuted === 'function' ? site.isMuted() : site.isMuted === true;
    if (value > 0) audible = value;
    if (performance.now() - lastWrite > 500) {
      const position = sliderLevel(document.querySelector(volumeSelector));
      if (position > .01 && position < .99 && value > 0) {
        if (Math.abs(position - value) < .006) cubic = false;
        else if (Math.abs(position - Math.cbrt(value)) < .006) cubic = true;
      }
    }
    if (!command) {
      const percent = (cubic ? Math.cbrt(value) : value) * 100;
      return { volume: percent < 1 ? Math.round(percent * 10) / 10 : Math.round(percent),
        mute: muted || !value ? 2 : 1 };
    }
    lastWrite = performance.now();
    if (command === 'mute' && typeof site.toggleMute === 'function') site.toggleMute();
    else {
      const fraction = amount / 100;
      const target = command === 'mute' ? (muted || !value ? audible : 0)
        : cubic ? fraction ** 3 : fraction;
      if (target == null) return null;
      site.setVolume(target);
      if (muted && target > 0 && typeof site.isMuted === 'function' && site.isMuted()) site.toggleMute?.();
    }
    return 'clicked';
  }

  // When the page only exposes a slider, operate the site's bar rather
  // than changing the level of a single track behind its back.
  function volumeBar() {
    return document.querySelector('[data-testid="audioplayervolumeslider-bar"]') ??
      document.querySelector(volumeSelector);
  }
  function setBarVolume(bar, amount) {
    const rect = bar.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    const point = { bubbles: true, cancelable: true, clientX: rect.left + rect.width * amount / 100,
      clientY: rect.top + rect.height / 2, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    for (const phase of ['down', 'up']) {
      point.buttons = phase === 'down' ? 1 : 0;
      if (bar.dispatchEvent(new PointerEvent('pointer' + phase, point)))
        bar.dispatchEvent(new MouseEvent('mouse' + phase, point));
    }
    return true;
  }
  // VK can silence the media element on pause without changing the user's volume.
  let last, paused, owner, barVolume;
  function level(audio) {
    const position = sliderLevel(document.querySelector(volumeSelector));
    if (position != null && (volumeBar()?.offsetHeight || control('mute'))) {
      if (position > 0) barVolume = position * 100;
      const muted = !position || /^(unmute|включить звук)$/i.test(control('mute')?.ariaLabel);
      return { volume: Math.round(position * 100), mute: muted ? 2 : 1 };
    }
    const raw = { volume: audio.volume * 100, mute: audio.muted ? 2 : 1 };
    if (owner !== audio) {
      owner = audio;
      last = paused = null;
    }
    if (!audio.paused) {
      paused = null;
      return last = raw;
    }
    if (paused) return paused;
    if (raw.volume && !audio.muted) return last = raw;
    if (last?.mute === 2) return last;
    if (position > 0) return { volume: position * 100, mute: 1 };
    return last ?? raw;
  }
  function read(getter, site) {
    // A queue can be temporarily unavailable while VK replaces a playlist.
    // Keep the remaining controls usable during the transition.
    try { return getter(site); }
    catch { return getter(null); }
  }
  // Match the name VK publishes to Windows, including alternate versions.
  const credit = artists => Array.isArray(artists) ? artists.map(a => a?.name).filter(Boolean).join(', ') : '';
  const clean = value => label(value).replace(/<[^>]*>?/g, '').trim();
  let lastMediaKey, mediaRevision = 0;
  function currentSong(site) {
    const track = site?.getCurrentAudio?.();
    const meta = navigator.mediaSession?.metadata;
    const cover = window.AudioUtils?.AUDIO_ITEM_INDEX_COVER_URL ?? 14;
    const tuple = Array.isArray(track);
    const id = tuple ? audioId(track) : track?.fullId ?? `${track?.ownerId ?? track?.owner_id}_${track?.id}`;
    const name = tuple ? track[3] : track?.title;
    const song = {};
    if (name) {
      // Match the credits VK sends to Windows, including featured artists.
      const subtitle = tuple ? track[16] : track.subTitle;
      const main = credit(tuple ? track[17] : track.mainArtists);
      const feat = credit(tuple ? track[18] : track.featArtists);
      song.title = clean(subtitle ? `${name} (${subtitle})` : name);
      song.artist = clean(main ? main + (feat ? ` feat. ${feat}` : '') : tuple ? track[4] : track.performer);
    } else if (meta?.title) {
      song.title = meta.title.trim();
      song.artist = meta.artist.trim();
    } else {
      const bar = document.querySelector('[data-testid="AudioPlayerBlock_PlaybackBody"], .audio_page_player');
      song.title = label(bar?.querySelector('[data-testid="AudioPlayerBlock_AudioTitle"], .audio_page_player_title')?.textContent);
      if (!song.title) return;
      song.artist = label(bar.querySelector('[data-testid="AudioPlayerBlock_Authors"], .audio_page_player_artist')?.textContent);
    }
    const duration = Number(tuple ? track[5] : track?.duration);
    if (duration > 0 && duration <= 86400) song.clock = [0, duration, 0];
    // Windows can retain the previous thumbnail when VK supplies no cover.
    if (tuple && track.length > cover && (track[cover] == null || typeof track[cover] === 'string')) {
      song.hasArtwork = !!track[cover]?.replace(/[,\s]/g, '');
      if (song.hasArtwork) song.cover = track[cover].split(',').filter(Boolean).at(-1)?.trim();
    } else if (meta?.title === song.title && meta.artist === song.artist) {
      song.hasArtwork = !!meta.artwork.length;
      song.cover = meta.artwork.at(-1)?.src;
    }
    if (/^-?\d+_\d+$/.test(id)) song.identity = id;
    else {
      // Some player variants expose only Media Session. Give each change a
      // local revision so a delayed click can't act on the following song.
      const key = JSON.stringify([song.title, song.artist, meta?.artwork[0]?.src]);
      if (key !== lastMediaKey) {
        lastMediaKey = key;
        mediaRevision++;
      }
      song.identity = `media:${mediaRevision}`;
    }
    return song;
  }

  const buttonSelector = 'button, [role="button"]';
  const inactive = '[disabled], [aria-disabled="true"], [hidden], [data-lc-covered-player]';
  const buttonLabel = button => (button.ariaLabel || button.title || button.dataset.tooltip ||
    button.querySelector('title')?.textContent || '').replace(/\s+/g, ' ').trim();
  function symbol(button) {
    const icon = button.querySelector('svg');
    return [icon?.getAttribute('class'), icon?.querySelector('use')?.getAttribute('href'),
      icon?.querySelector('use')?.getAttribute('xlink:href')].join(' ');
  }
  function owningState(button) {
    if (!button) return 0;
    const name = buttonLabel(button);
    if (/^(remove|delete|убрать|удалить)/i.test(name)) return 2;
    if (/^(add|добавить)/i.test(name)) return 1;
    const active = button.dataset.testactive ?? button.getAttribute('aria-pressed');
    if (active === 'true' || active === 'false') return active === 'true' ? 2 : 1;
    const type = symbol(button);
    if (/(?:done|check|remove|delete)/i.test(type)) return 2;
    if (/(?:add|plus)/i.test(type)) return 1;
    return 0;
  }
  // VK sometimes omits the action test IDs. Scope all label/icon fallbacks
  // to the playback bar, never a library row or an unrelated Add button.
  const playbackBody = '[data-testid="AudioPlayerBlock_PlaybackBody"], [data-testid="audioplayerplaybackbody"], ' +
    '[data-testid="AudioPlayerBlock_LayoutGroups"], ' +
    '[class*="AudioPlayerPlaybackBody"], [class*="AudioPlayerBlock__root"], .audio_page_player';
  const barAnchor = `${marker}, ${selectors.shuffle}, [class*="vkuiIcon--shuffle"], ${volumeSelector}`;
  const actionIds = '[data-testid="AudioPlayerBlock_Action_ToggleOwning"], [data-testid="AudioPlayerBlock_Action_PlayMix"]';
  function trackButtons() {
    const actions = {};
    for (const node of document.querySelectorAll(actionIds)) {
      const button = node.closest(buttonSelector) ?? node.querySelector(buttonSelector) ?? node;
      if (button.closest(inactive)) continue;
      if (node.dataset.testid.endsWith('PlayMix')) actions.mix ??= button;
      else actions.like ??= button;
    }
    if (actions.mix && actions.like) return actions;
    // The pinned copy can be the only interactive player and have no IDs.
    const bars = new Set();
    if (pinned?.isConnected && pinned.querySelector(parts)) bars.add(pinned);
    for (const bar of document.querySelectorAll(playbackBody)) {
      if (!bar.closest(inactive)) bars.add(bar);
    }
    if (!bars.size) {
      for (const anchor of document.querySelectorAll(barAnchor)) {
        // A compact layout may have only VKUI classes. Require a second
        // transport control before treating its common parent as a player.
        let bar = anchor.parentElement;
        for (let depth = 0; bar && bar !== document.body && depth < 10; depth++, bar = bar.parentElement) {
          if (bar.querySelector('[class*="vkuiIcon--repeat"], [data-testid="AudioPlayerBlock_RepeatSwitcher"]') &&
              bar.querySelector('[role="slider"], [class*="vkuiIcon--play_next"], [class*="vkuiIcon--skip_next"]')) {
            bars.add(bar);
            break;
          }
        }
      }
    }
    for (const bar of bars) {
      if (bar.closest(inactive) || bar.querySelector('[role="listitem"], .audio_row')) continue;
      for (const button of bar.querySelectorAll(buttonSelector)) {
        if (button.closest(inactive)) continue;
        const name = buttonLabel(button);
        const icon = symbol(button);
        if (/^(?:track mix|mix by track|микс по треку)$/i.test(name) || /music[_-]?note[_-]?wave/i.test(icon))
          actions.mix ??= button;
        else if (/^(?:add to my music|remove from my music|добавить в мою музыку|(?:убрать|удалить) из моей музыки)$/i.test(name) ||
            (!name && /(?:--|#)(?:add|plus|check|done)(?:_outline)?(?:_\d+)?(?:\s|$)/i.test(icon)))
          actions.like ??= button;
      }
      if (actions.mix && actions.like) break;
    }
    return actions;
  }
  let pendingAction;
  function trackAction(site, command, target, title, artist, identity) {
    const song = currentSong(site);
    if (!identity || song?.identity !== identity || song.title !== title || song.artist !== artist) return 'changed';
    const button = trackButtons()[command];
    if (!button) return 'unavailable';
    if (command === 'like') {
      const state = owningState(button);
      if (!state || typeof target !== 'boolean') return 'unavailable';
      if ((state === 2) === target) return 'clicked';
    }
    // The site can take a moment to update the plus or replace the queue.
    const now = performance.now();
    if (pendingAction?.identity === identity && pendingAction.command === command &&
        pendingAction.target === target && now - pendingAction.at < 1200) return 'clicked';
    pendingAction = { identity, command, target, at: now };
    button.click();
    return 'clicked';
  }
  window.liveChangerDock = (command, key, amount, title, artist, identity) => {
    const audio = getAudio();
    const site = player();
    if (!command || ['play', 'pause', 'previous', 'next', 'seek'].includes(command)) {
      const song = read(currentSong, site);
      const toggle = document.querySelector('[data-testid="audio-player-controls-state-button"], .audio_page_player_play');
      const enabled = toggle && !toggle.closest(inactive);
      const playing = audio ? !audio.paused : typeof site?.isPlaying === 'function' ? site.isPlaying() :
        !!toggle && /pause|пауз/i.test(buttonLabel(toggle));
      const method = command === 'previous' ? 'prev' : command;
      if (command) {
        if (key !== 'vk' || title !== (song?.title ?? '') || artist !== (song?.artist ?? '') ||
            (identity && identity !== song?.identity)) return 'changed';
        if (command === 'seek') {
          if (!audio?.seekable.length || !Number.isFinite(amount) || !(amount >= 0 && amount <= audio.duration))
            return 'unavailable';
          audio.currentTime = amount;
        } else if (command === 'play' || command === 'pause') {
          if (playing === (command === 'play')) return 'clicked';
          if (song && typeof site?.[method] === 'function') site[method]();
          else if (enabled) toggle.click();
          else return 'unavailable';
        } else if (typeof site?.[method] === 'function') site[method]();
        else return 'unavailable';
        return 'clicked';
      }
      const volume = read(siteVolume, site) ?? (audio && level(audio));
      if (!volume && !song && !enabled) return null;
      const buttons = song?.identity ? trackButtons() : {};
      const clock = window.liveChangerRate();
      return { key: 'vk', title: '', artist: '', playing, ...song, ...volume,
        clock: clock?.length ? clock : song?.clock,
        toggle: !!enabled || (!!song && typeof site?.[playing ? 'pause' : 'play'] === 'function'),
        previous: !!song && typeof site?.prev === 'function', next: !!song && typeof site?.next === 'function',
        seek: !!audio?.seekable.length, shuffle: read(shuffle, site), repeat: read(repeat, site),
        like: owningState(buttons.like), mix: !!buttons.mix };
    }
    if (key !== 'vk') return null;
    if (command === 'like' || command === 'mix')
      return trackAction(site, command, amount, title, artist, identity);
    if (command === 'shuffle' || command === 'repeat') {
      const mode = command === 'shuffle' ? shuffle : repeat;
      return mode(site, true) ? 'clicked' : null;
    }
    if (command !== 'mute' && !(command === 'volume' && Number.isFinite(amount) && amount >= 0 && amount <= 100))
      return null;
    if (siteVolume(site, command, amount)) return 'clicked';
    if (command === 'mute') {
      const button = control('mute');
      if (button) { button.click(); return 'clicked'; }
    }
    if (!audio) return null;
    const current = level(audio);
    const bar = volumeBar();
    const target = command === 'volume' ? amount : current.mute === 2 ? barVolume : 0;
    if (bar && target != null && setBarVolume(bar, target)) return 'clicked';
    if (command === 'mute') {
      if (current.volume > 0 && audio.volume === 0) audio.volume = current.volume / 100;
      audio.muted = current.mute !== 2;
    } else {
      audio.volume = amount / 100;
      if (amount > 0) audio.muted = false;
    }
    last = { volume: audio.volume * 100, mute: audio.muted ? 2 : 1 };
    paused = audio.paused ? last : null;
    return 'clicked';
  };
};
