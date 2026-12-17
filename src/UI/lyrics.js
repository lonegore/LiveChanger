// Untimed text must not be spread over the duration of a song. Keep explicit
// gaps (including instrumental breaks) and repeated chorus timestamps.
function timedLyrics(source) {
  const offset = Number(source.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1] || 0);
  const lines = [];
  for (const row of source.split(/\r?\n/)) {
    const stamps = [...row.matchAll(/\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    const last = stamps.at(-1);
    const text = row.slice(last.index + last[0].length).trim();
    for (const [, min, sec, fraction] of stamps) {
      const time = min * 60 + Number(sec) + Number(`0.${fraction || 0}`) - offset / 1000;
      lines.push({ time, text });
    }
  }
  return lines.some(line => line.text) ? lines.sort((a, b) => a.time - b.time) : [];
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
  };
  let preferred = appearance.lyricsEnabled === true;
  let soundCloud = appearance.soundCloudLyrics === true;
  let vk = appearance.vkLyrics === true;
  let autoLayout = appearance.lyricsAutoLayout !== false;
  layoutSwitch.setAttribute('aria-checked', autoLayout);
  let enabled = false, media, id = 0, pending = false, lines = [], index = -2, status = '', mirroring = false;
  let retry, retried = false, unavailable = false, layoutTimer, settleAt = 0;
  let scrollPosition, resumeTimer, selectedRow;
  let siteRow = -1, preview, confirmTimer;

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
    resumeTimer = setTimeout(resume, 3000);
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
    const time = Math.max(0, lines[row].time + .01);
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
  new ResizeObserver(() => resume(false)).observe(stack);
  function follow(heard) {
    if (!enabled || !lines.length || !player.classList.contains('active')) return;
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
    if (index >= -1 && (index < 0 || lines[index].time <= heard) &&
        (index + 1 === lines.length || heard < lines[index + 1].time)) return;
    let start = 0, end = lines.length;
    while (start < end) {
      const mid = (start + end) >> 1;
      if (lines[mid].time <= heard) start = mid + 1;
      else end = mid;
    }
    highlight(start - 1);
  }
  function highlight(next) {
    if (index === next) return;
    // Only the first position is instant. Seeks in either direction retarget
    // the current transition, even when skipping many lines.
    const initialized = index !== -2;
    stack.children[index]?.removeAttribute('aria-current');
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
      if (!unavailable && (status === 'missing' || status === 'preview')) id = 0;
      return;
    }
    const next = media.lyricsKey || 0;
    if (id !== next || (!next && !status)) {
      clearTimeout(retry);
      clearTimeout(layoutTimer);
      settleAt = id || status ? performance.now() + 850 : 0;
      retried = unavailable = false;
      if (pending && !next) send('syncLyrics', -1);
      id = next;
      clearPreview();
      resume(false);
      index = -2;
      mirroring = false;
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
    // A non-embedded source (including startup before Music is detected)
    // suspends the reader without changing the listener's choice.
    const wanted = media?.service === 'soundcloud' ? soundCloud : media?.service === 'vk' ? vk : preferred;
    const active = wanted && !button.hidden;
    if (enabled && !active) {
      clearPreview();
      resume(false);
      clearTimeout(retry);
      send('syncLyrics', wanted ? -1 : 0);
      pending = false;
      id = 0;
      status = '';
      label();
      showColumn(false, true);
    }
    if (enabled !== active) button.setAttribute('aria-pressed', active);
    enabled = active;
    sync();
  }
  button.onclick = () => {
    if (media?.service === 'soundcloud') soundCloud = !soundCloud;
    else if (media?.service === 'vk') vk = !vk;
    else preferred = !preferred;
    applyPreference();
    saveAppearance();
  };
  button.oncontextmenu = event => {
    event.preventDefault();
    hideHint();
    const rect = button.getBoundingClientRect();
    options.showPopover();
    const left = rect.left + (rect.width - options.offsetWidth) / 2;
    options.style.left = `${Math.max(10, Math.min(left, innerWidth - options.offsetWidth - 10))}px`;
    options.style.top = `${rect.top > options.offsetHeight + 18
      ? rect.top - options.offsetHeight - 8 : rect.bottom + 8}px`;
    layoutSwitch.focus({ preventScroll: true });
  };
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
  }).observe(player, { attributes: true, attributeFilter: ['class'] });
  return {
    follow,
    get preferred() { return preferred; },
    get soundCloud() { return soundCloud; },
    get vk() { return vk; },
    get autoLayout() { return autoLayout; },
    update(value) {
      media = value;
      pane.toggleAttribute('data-seekable', mirroring ? media.canClickLyrics : media.canSeek);
      button.hidden = !media.embedded;
      button.toggleAttribute('data-lrclib', media.service === 'soundcloud' || media.service === 'vk');
      if (button.hidden && options.matches(':popover-open')) options.hidePopover();
      applyPreference();
    },
    receive(data) {
      if (!pending || data.id !== id) return;
      // When Music already has the text in memory there may be no LRC
      // download. Follow its active line while lyrics are enabled.
      mirroring = Number.isInteger(data.active);
      if (mirroring && !data.rows) {
        // A missing highlight between lines must not send the text back to the intro.
        if ((data.active < 0 && !confirmTimer && !preview) || data.active >= lines.length) return;
        siteRow = data.active;
        if (!preview && siteRow >= 0) {
          clearPreview();
          highlight(siteRow);
        }
        return;
      }
      clearPreview();
      pending = mirroring;
      resume(false);
      pane.toggleAttribute('data-seekable', mirroring ? media.canClickLyrics : media.canSeek);
      index = -2;
      lines = mirroring ? data.rows.map(text => ({text})) : timedLyrics(data.text || '');
      unavailable = data.status === 'unavailable';
      status = lines.length ? '' : data.status === 'preview' ? 'preview' : 'missing';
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
      stack.replaceChildren(...lines.map((line, row) => {
        const node = document.createElement('p');
        node.dataset.row = row;
        node.textContent = line.text || '•••';
        return node;
      }));
      if (mirroring) {
        siteRow = data.active < lines.length ? data.active : -1;
        highlight(siteRow);
      }
      else wakeFrame();
    },
  };
}
