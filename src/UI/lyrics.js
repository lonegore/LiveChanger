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

function connectLyrics(send) {
  const button = $('#lyrics-button'), pane = $('#lyrics'), stack = $('.lyric-lines');
  const message = pane.querySelector('p');
  const labels = {
    preview: ['Для текста песни открой полную версию в Яндекс Музыке.', 'Play the full track in Yandex Music to see lyrics.'],
    missing: ['Синхронный текст недоступен', 'Synced lyrics unavailable'],
    reading: ['Загружаем текст…', 'Loading lyrics…'],
    waiting: ['Выбери трек в Яндекс Музыке', 'Choose a track in Yandex Music'],
  };
  let enabled = false, media, id = 0, pending = false, lines = [], index = -2, status = '', mirroring = false;
  let retry, retried = false;
  let scrollPosition, resumeTimer, selectedRow;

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
    if (!enabled || !lines.length || mirroring || !player.classList.contains('active')) return;
    if (seekSlider.dragging && scrollPosition != null) resume();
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
    // Music may clear the active flag between two lines. Keep the last
    // position rather than snapping back to the start of the song.
    if (mirroring && next < 0 && index >= 0) return;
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
      stack.children[i].toggleAttribute('data-near', true);
    }
    stack.children[index]?.setAttribute('aria-current', 'true');
    if (selectedRow === index) resume();
    else center(initialized);
  }
  function label() {
    const text = status ? bilingual(...labels[status]) : '';
    if (message.textContent !== text) message.textContent = text;
  }
  function sync() {
    if (!enabled || !media) return;
    // Keep Music's lyrics panel across tab changes. A failed request can
    // be retried on return, but an active reader must not be torn down.
    if (!player.classList.contains('active')) {
      if (status === 'missing' || status === 'preview') id = 0;
      return;
    }
    const next = media.lyricsKey || 0;
    if (id !== next || (!next && !status)) {
      clearTimeout(retry);
      retried = false;
      if (pending && !next) send('syncLyrics', -1);
      id = next;
      resume(false);
      index = -2;
      mirroring = false;
      lines = [];
      stack.replaceChildren();
      pending = !!id;
      status = pending ? 'reading' : 'waiting';
      if (pending) send('syncLyrics', id);
    }
    label();
  }
  function toggle() {
    enabled = !enabled;
    if (!enabled) {
      resume(false);
      clearTimeout(retry);
      send('syncLyrics', 0);
      pending = false;
      id = 0;
      status = '';
    }
    button.setAttribute('aria-pressed', enabled);
    pane.inert = !enabled;
    changeLayout(() => player.toggleAttribute('data-lyrics', enabled));
    sync();
  }
  button.onclick = toggle;
  let visible = player.classList.contains('active');
  new MutationObserver(() => {
    const active = player.classList.contains('active');
    if (active === visible) return;
    visible = active;
    if (!active) resume(false);
    if (pending) send('lyricsVisible', active);
    sync();
  }).observe(player, { attributes: true, attributeFilter: ['class'] });
  return {
    follow,
    update(value) {
      media = value;
      pane.toggleAttribute('data-seekable', mirroring ? media.canClickLyrics : media.canSeek);
      button.hidden = !media.embedded;
      if (button.hidden && enabled) toggle();
      else sync();
    },
    receive(data) {
      if (!pending || data.id !== id) return;
      // When Music already has the text in memory there may be no LRC
      // download. Follow its active line while lyrics are enabled.
      mirroring = Number.isInteger(data.active);
      if (mirroring && !data.rows) {
        highlight(data.active);
        return;
      }
      pending = mirroring;
      resume(false);
      pane.toggleAttribute('data-seekable', mirroring ? media.canClickLyrics : media.canSeek);
      index = -2;
      lines = mirroring ? data.rows.map(text => ({text})) : timedLyrics(data.text || '');
      status = lines.length ? '' : data.status === 'preview' ? 'preview' : 'missing';
      // A quick skip back can leave the site's lyrics control disabled for
      // the entire first request. Give it one retry without changing tabs.
      if (status === 'missing' && data.status !== 'unavailable' && !retried) {
        retried = true;
        retry = setTimeout(() => {
          if (!enabled || !id || id !== media.lyricsKey || !player.classList.contains('active')) return;
          pending = true;
          send('syncLyrics', id);
        }, 2500);
      }
      label();
      stack.replaceChildren(...lines.map((line, row) => {
        const node = document.createElement('p');
        node.dataset.row = row;
        node.textContent = line.text || '•••';
        return node;
      }));
      if (mirroring) highlight(data.active);
      else wakeFrame();
    },
  };
}
