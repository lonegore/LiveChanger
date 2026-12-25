// Only the top-level Music player. The site keeps transport and gain.
(() => {
  const vk = location.origin === 'https://vk.ru' || location.origin === 'https://vk.com';
  const detached = vk || location.origin === 'https://soundcloud.com';
  if (window !== top || (!detached && !['https://music.yandex.ru', 'https://music.yandex.com'].includes(location.origin))) return;

  // Only the four corners need blending. A shadow around the viewport
  // snaps to whole pixels and leaves a dark seam at fractional DPI.
  document.addEventListener('DOMContentLoaded', () => {
    const corners = [];
    for (const x of ['left', 'right']) for (const y of ['top', 'bottom']) {
      const corner = document.createElement('div');
      corner.setAttribute('aria-hidden', 'true');
      corner.style.cssText = `position:fixed;${x}:0;${y}:0;` +
        `pointer-events:none;z-index:2147483647;color:${vk ? '#323138' : '#0c0c0c'}`;
      // The fixed viewport excludes a native scrollbar. Its gutter paints
      // the right corners in VK; keep these aligned when it disappears.
      if (vk && x === 'right') corner.style.right = 'calc(100% - 100vw)';
      const center = `${x === 'left' ? 'right' : 'left'} ${y === 'top' ? 'bottom' : 'top'}`;
      corner.style.background = `radial-gradient(circle farthest-side at ${center}, ` +
        'transparent calc(100% - var(--aa)), currentColor calc(100% + var(--aa)))';
      corners.push(corner);
    }
    let scale;
    function round() {
      if (scale === devicePixelRatio) return;
      scale = devicePixelRatio;
      // Snap the 13px radius to a whole device pixel on all four sides.
      const size = `${Math.round(13 * scale) / scale}px`;
      if (vk) {
        document.documentElement.style.setProperty('--lc-rim-size', size);
        document.documentElement.style.setProperty('--lc-rim-aa', `${.5 / scale}px`);
      }
      for (const corner of corners) {
        corner.style.width = corner.style.height = size;
        corner.style.setProperty('--aa', `${.5 / scale}px`);
      }
    }
    round();
    window.addEventListener('resize', round);
    // Yandex meets the dark shadow directly. Tinting its antialiasing
    // exposes a dotted arc where the native window clips the gradient.
    if (vk) window.liveChangerRim = color => {
      document.documentElement.style.setProperty('--lc-rim', color);
      const animate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
      for (const corner of corners) {
        corner.style.color = color;
        corner.style.transition = animate ? 'color 1.25s cubic-bezier(.42,0,.2,1)' : 'none';
      }
    };
    document.body.append(...corners);
  }, { once: true });

  const players = new Set();
  let rate = 0, current, ended = 0, playbackSerial = 0, replacement;
  let siteAudio, connectAudio;
  function applyRate(audio) {
    // The site can restore a stretched rate on source changes. The slider
    // only controls playback while direct processing is running.
    if (audio.defaultPlaybackRate !== 1) audio.defaultPlaybackRate = 1;
    if (rate && audio.preservesPitch) audio.preservesPitch = false;
    const target = rate || 1;
    if (audio.playbackRate !== target) audio.playbackRate = target;
  }
  function apply(player) {
    const audio = player.ref.deref();
    if (!audio) return players.delete(player);
    applyRate(audio);
    if (replacement?.main === audio) applyRate(replacement.audio);
  }

  const modules = new WeakMap();
  function loadProcessors(ctx) {
    if (!modules.has(ctx)) {
      const task = ctx.audioWorklet.addModule('/.livechanger/audio.js', {credentials: 'omit'});
      modules.set(ctx, task);
      task.catch(() => modules.delete(ctx));
    }
    return modules.get(ctx);
  }
  let settings, failed = false;
  function fade(node, value, duration = .032) {
    const now = node.context.currentTime;
    node.gain.cancelAndHoldAtTime(now);
    node.gain.linearRampToValueAtTime(value, now + duration);
  }
  // Music has a gain floor just above mute. Keep its slider at 1% and
  // attenuate the shared output after the original/FC mix and the effects.
  const quietKey = 'livechanger.quietVolume';
  let quiet = 1;
  try {
    const saved = detached ? 1 : Number(localStorage.getItem(quietKey));
    if (saved >= .1 && saved < 1) quiet = saved;
  } catch { /* Storage is optional for the current page. */ }
  function setQuiet(value) {
    if (quiet === value) return;
    quiet = value;
    for (const player of players) {
      const output = player.route.deref()?.output;
      if (output && output.context.state !== 'closed') fade(output, value, .018);
    }
    try {
      if (value === 1) localStorage.removeItem(quietKey);
      else localStorage.setItem(quietKey, String(value));
    } catch { /* Keep the live setting even without persistence. */ }
  }
  function routeEffects(route) {
    const enabled = !!settings;
    if (route.processing === enabled) return;
    route.processing = enabled;
    fade(route.wet, enabled ? 1 : 0);
    fade(route.dry, enabled ? 0 : 1);
  }
  async function configure(player) {
    const route = player.route.deref();
    if (!route) return;
    if (route.fx) {
      route.fx.port.postMessage(settings);
      if (route.ready) routeEffects(route);
      return;
    }
    if (!settings || settings.bypassed || route.loading || player.ref.deref()?.paused ||
        ![settings.bass, settings.equalizer, settings.reverb, settings.atmosphere].some(s => s.enabled)) return;
    route.loading = true;
    const { input, output, dry } = route, ctx = input.context;
    const fallback = () => {
      route.fx?.disconnect();
      if (route.fx) input.disconnect(route.fx);
      route.fx = null;
      route.peaks = [0, 0];
      dry.gain.cancelScheduledValues(0);
      dry.gain.value = 1;
      failed = true;
    };
    try {
      await loadProcessors(ctx);
      if (!settings || ctx.state === 'closed') return;
      const fx = new AudioWorkletNode(ctx, 'live-effects', {
        outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit',
        processorOptions: { ...window.liveChangerModel, settings },
      });
      route.fx = fx;
      const wet = route.wet = ctx.createGain();
      route.processing = false;
      wet.gain.value = 0;
      fx.onprocessorerror = fallback;
      fx.port.onmessage = e => {
        route.peaks = e.data;
        if (!route.ready) {
          route.ready = true;
          routeEffects(route);
        }
      };
      route.ready = false;
      input.connect(fx).connect(wet).connect(output);
    } catch { fallback(); }
    finally { route.loading = false; }
  }
  window.liveChangerEffects = value => {
    failed = false;
    settings = value;
    if (siteAudio && settings && !settings.bypassed && !connectAudio()) failed = true;
    for (const player of players) configure(player);
  };
  window.liveChangerLevels = () => failed ? [-1, -1] : current?.route.deref()?.peaks ?? [0, 0];

  // Tap the final stereo mix, including the site's own volume, mute and
  // normalization. A media element alone can still be at full volume here.
  const host = window.chrome?.webview;
  const outputs = new WeakMap();
  let activeOutput, onPlayerStart, outputId = 0, serial = 0;
  // A muted WebView may never raise IsDocumentPlayingAudioChanged.
  function reportPlayback(audio) {
    if (!outputId && !audio.paused && audio.duration >= 5) host?.postMessage('playing');
  }
  window.liveChangerPlaying = pause => {
    const audio = detached ? siteAudio : current?.ref.deref();
    if (!audio || audio.paused || audio.ended || !(audio.duration >= 5)) return false;
    if (pause) audio.pause();
    return true;
  };
  if (host && window.AudioNode && AudioContext.prototype.setSinkId) {
    const connect = AudioNode.prototype.connect, disconnect = AudioNode.prototype.disconnect;
    window.AudioContext = new Proxy(AudioContext, {
      construct(target, [options], ctor) {
        return Reflect.construct(target, [{ ...options, sampleRate: 48000,
          ...(outputId && !detached ? { sinkId: { type: 'none' } } : {}) }], ctor);
      }
    });
    AudioNode.prototype.connect = function (destination, ...args) {
      const ctx = this.context;
      if (destination !== ctx.destination || !(ctx instanceof AudioContext))
        return connect.call(this, destination, ...args);
      let out = outputs.get(ctx);
      if (!out) {
        const bus = ctx.createGain(), monitor = ctx.createGain();
        connect.call(bus, monitor);
        connect.call(monitor, destination);
        monitor.gain.value = outputId && (!detached || ctx.sinkId?.type === 'none') ? 0 : 1;
        out = { ctx, bus, monitor };
        outputs.set(ctx, out);
      }
      connect.call(this, out.bus, ...args);
      return destination;
    };
    AudioNode.prototype.disconnect = function (...args) {
      if (args[0] === this.context.destination && outputs.has(this.context))
        args[0] = outputs.get(this.context).bus;
      return disconnect.apply(this, args);
    };
    host.addEventListener('sharedbufferreceived', e => {
      const buffer = e.getBuffer(), out = activeOutput;
      if (!out?.node || e.additionalData !== out.key) {
        host.releaseBuffer(buffer);
        return;
      }
      try { out.node.port.postMessage(buffer, [buffer]); }
      catch { failOutput(out.key); }
    });
    function failOutput(key) {
      if (activeOutput?.key === key) host.postMessage(key + ':error');
    }
    function detach(out) {
      if (!out) return;
      out.key = null;
      if (out.node) {
        out.node.port.postMessage(null);
        out.bus.disconnect(out.node);
        out.node.disconnect();
        out.node = null;
      }
    }
    async function route(out) {
      if (out === activeOutput || !outputId) return;
      detach(activeOutput);
      activeOutput = out;
      const { ctx, bus, monitor } = out;
      const key = out.key = outputId + ':' + (++serial);
      try {
        await loadProcessors(ctx);
        if (out.key !== key) return;
        if (ctx.state === 'running' && monitor.gain.value > 0) {
          fade(monitor, 0, .012);
          await new Promise(resolve => setTimeout(resolve, 16));
          if (out.key !== key) return;
        }
        monitor.gain.cancelScheduledValues(0);
        monitor.gain.value = 0;
        if (ctx.sinkId?.type !== 'none') await ctx.setSinkId({ type: 'none' });
        if (out.key !== key) return;
        const node = out.node = new AudioWorkletNode(ctx, 'live-output', {
          channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [1]
        });
        node.onprocessorerror = () => failOutput(key);
        node.port.onmessage = () => { if (out.key === key) host.postMessage(key + ':ready'); };
        bus.connect(node);
        connect.call(node, ctx.destination);
        host.postMessage(key + ':buffer');
      } catch { failOutput(key); }
    }
    function restore(out) {
      if (!out || out.ctx.state === 'closed') return;
      const { ctx, monitor } = out;
      ctx.setSinkId('').then(() => {
        if (outputId || ctx.state === 'closed') return;
        if (ctx.state === 'running') fade(monitor, 1, .012);
        else { monitor.gain.cancelScheduledValues(0); monitor.gain.value = 1; }
      }).catch(() => {});
    }
    window.liveChangerOutput = (id, reconnect = false) => {
      if (reconnect && id !== outputId) return false;
      if (!reconnect && outputId === id) return true;
      if (reconnect && activeOutput?.ctx.state === 'suspended' && window.liveChangerPlaying())
        activeOutput.ctx.resume().catch(() => {});
      detach(activeOutput);
      activeOutput = null;
      outputId = id;
      if (!id) {
        const contexts = new Set([...players].map(p => p.route.deref()?.output.context));
        for (const ctx of contexts) restore(outputs.get(ctx));
        return true;
      }
      if (detached) {
        if (!siteAudio) return true; // navigation: wait for the next playing event
        if (!connectAudio()) return false;
      }
      const owner = current ?? [...players].find(p => p.route.deref());
      if (!owner) return true; // new document: wait for the first play
      return selectOutput(owner);
    };
    function selectOutput(player) {
      const out = outputs.get(player.route.deref()?.output.context);
      if (!out || out.ctx.sampleRate !== 48000) return false;
      if (outputId) route(out);
      return true;
    }
    onPlayerStart = () => {
      if (outputId && !selectOutput(current)) host.postMessage(outputId + ':0:error');
    };
  }

  // Music creates detached audio elements, including a second player for
  // trailers. Give each element one route to the site's existing graph.
  const create = AudioContext.prototype.createMediaElementSource;
  const sitePlayers = new WeakMap();
  AudioContext.prototype.createMediaElementSource = function (element) {
    const node = create.apply(this, arguments);
    if (element instanceof HTMLAudioElement) {
      const source = this.createGain(), input = this.createGain(), dry = this.createGain();
      const output = this.createGain();
      output.gain.value = quiet;
      node.connect(source).connect(input).connect(dry).connect(output);
      const route = { source, input, dry, output, reference: node };
      node.connect = (...args) => route.output.connect(...args);
      node.disconnect = (...args) => route.output.disconnect(...args);
      const player = { ref: new WeakRef(element), route: new WeakRef(route) };
      for (const previous of players) if (!previous.ref.deref()) players.delete(previous);
      players.add(player);
      if (detached) {
        sitePlayers.set(element, player);
        observeAudio(element);
        return node;
      }
      element.addEventListener('play', () => {
        if (solo && solo.audio !== element) stopSolo();
        if (replacement && replacement.main !== element) stopReplacement();
        current = player;
        onPlayerStart?.();
        apply(player);
        configure(player);
        startPrepared(player);
      });
      element.addEventListener('playing', () => {
        playbackSerial++;
        if (current === player) reportPlayback(element);
        startPrepared(player);
      });
      element.addEventListener('ended', () => {
        if (player === current && player.track) ended = player.track;
      });
      for (const event of ['loadedmetadata', 'playing', 'ratechange']) {
        element.addEventListener(event, () => apply(player));
      }
      if (!element.paused) current = player;
      apply(player);
    }
    return node;
  };

  window.liveChangerRate = percent => {
    if (percent !== undefined) {
      rate = percent >= 75 && percent <= 125 ? percent / 100 : 0;
      if (siteAudio) applyRate(siteAudio);
      for (const player of players) apply(player);
    }
    if (detached) {
      if (!siteAudio) return null;
      if (!siteAudio.paused) applyRate(siteAudio);
      return clock(siteAudio);
    }
    if (!players.size) return null;
    let audio = current?.ref.deref();
    if (!audio || audio.paused) {
      for (const player of players) {
        const other = player.ref.deref();
        if (other && !other.paused) {
          current = player;
          audio = other;
          break;
        }
      }
    }
    // preservesPitch changes alone don't raise ratechange.
    if (audio && percent === undefined && !audio.paused) apply(current);
    return clock(audio);
  };
  function clock(audio) {
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return [];
    return [audio.currentTime, audio.duration, audio.paused || audio.readyState < 3 ? 0 : audio.playbackRate];
  }

  // VK and SoundCloud can play detached Audio without a Web Audio graph.
  // Leave the element with the site until processing is actually requested.
  const observed = new WeakSet();
  function observeAudio(audio) {
    if (observed.has(audio)) return;
    observed.add(audio);
    function activate() {
      // Short notification sounds must not take over a playing track.
      if (siteAudio && audio !== siteAudio && !siteAudio.paused && audio.duration < 5) return;
      siteAudio = audio;
      current = sitePlayers.get(audio);
      applyRate(audio);
      if (outputId || (settings && !settings.bypassed)) {
        if (!connectAudio()) {
          failed = true;
          if (outputId) host.postMessage(outputId + ':0:error');
          return;
        }
        onPlayerStart?.();
        configure(current);
      }
    }
    const prepare = () => {
      if (outputId && !audio.paused && audio.readyState >= 1) activate();
    };
    audio.addEventListener('play', prepare);
    audio.addEventListener('loadedmetadata', prepare);
    audio.addEventListener('playing', () => {
      activate();
      if (audio === siteAudio) reportPlayback(audio);
    });
    audio.addEventListener('ratechange', () => { if (audio === siteAudio) applyRate(audio); });
  }
  if (detached) {
    let context;
    connectAudio = () => {
      if (!siteAudio) return false;
      current = sitePlayers.get(siteAudio);
      if (!current) {
        try {
          // A MediaElementSource permanently silences non-CORS remote media.
          // Keep HTML playback and speed control for those streams.
          const url = new URL(siteAudio.currentSrc || siteAudio.src);
          if (!siteAudio.crossOrigin && url.origin !== location.origin && url.protocol !== 'data:') return false;
          context ??= new AudioContext(outputId ? { sinkId: { type: 'none' } } : {});
          if (context.state !== 'running') context.resume().catch(() => {
            if (outputId) host.postMessage(outputId + ':0:error');
          });
          context.createMediaElementSource(siteAudio).connect(context.destination);
          current = sitePlayers.get(siteAudio);
        } catch { return false; }
      }
      return !!current;
    };
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      if (this instanceof HTMLAudioElement) observeAudio(this);
      return play.apply(this, args);
    };
    document.addEventListener('play', e => {
      if (e.target instanceof HTMLAudioElement) observeAudio(e.target);
    }, true);
    if (vk) connectVkSite(() => siteAudio);
    else connectSoundCloudSite(() => siteAudio);
    return;
  }

  // A passive tap with no output. Only three band levels leave this view.
  let meter, tap, idle;
  const bins = new Uint8Array(512);
  function releaseMeter() {
    if (tap) {
      try { tap.disconnect(meter); } catch { /* The site may have disconnected it first. */ }
    }
    meter = tap = null;
  }
  window.liveChangerBands = () => {
    const node = current?.route.deref()?.output;
    if (!node || current.ref.deref()?.paused !== false) return null;
    if (tap !== node) {
      releaseMeter();
      meter = node.context.createAnalyser();
      meter.fftSize = 1024;
      meter.smoothingTimeConstant = .5;
      meter.maxDecibels = -8;
      node.connect(meter);
      tap = node;
    }
    clearTimeout(idle);
    idle = setTimeout(releaseMeter, 1000);
    meter.getByteFrequencyData(bins);
    function band(lo, hi) {
      const unit = meter.fftSize / node.context.sampleRate;
      let peak = 0;
      for (let i = Math.ceil(lo * unit); i < Math.min(bins.length, hi * unit); i++) peak = Math.max(peak, bins[i]);
      return peak;
    }
    return [band(35, 240), band(240, 2400), band(2400, 13000)];
  };

  // Only the player bar identifies the currently loaded track. The modal
  // also contains unrelated recommendations and the album has its own Play.
  const play = 'button:is([aria-label="Воспроизведение"],[aria-label="Play"],[aria-label="Playback"])';
  const pause = 'button:is([aria-label="Пауза"],[aria-label="Pause"])';
  const trackId = path => Number(path?.match(/\/track\/(\d+)\/?$/)?.[1]) || 0;
  // Keep the loaded player, speed and output device when Music supports
  // in-page navigation. The old modal can outlive the change of URL.
  const heading = () => document.querySelector('header[class*=TrackModal_header] :is(h1,h2,h3)');
  let oldHeading, oldText, routedPath;
  // The home page has several versions of the Wave player. Never use a
  // generic Play button here: the recommendations below it have dozens.
  const waveButtons = [
    'button[class*=VibePlayerControls_playButton]', 'button[class*=VibePlayerBar_button_play]',
    'button[class*=VibePlayerBar_playButton]', 'button[class*=VibeBlock_playButton]', '[class*=VibeBlock_playButton] button',
    '[class*=MainPage_vibe] button[class*=VibeButton_button]',
    '[class*=VibePlayerControls_root] button', '[data-test-id="VIBE_PLAYERBAR"] button',
  ].join(',');
  function waveControl() {
    for (const button of document.querySelectorAll(waveButtons)) {
      if (!button.getClientRects().length || button.closest('[aria-hidden=true]')) continue;
      const label = button.getAttribute('aria-label') || button.title;
      const icon = button.querySelector('use')?.href?.baseVal.split('#').pop() || '';
      if (/^pause(?:_|$)/.test(icon) || /пауз|^pause\b/i.test(label)) return { button, active: true };
      if (/^play(?:_|$)/.test(icon) || /воспроизвести|воспроизведение|слушать|включить мою волну|играть|^(playback|play|listen)\b/i.test(label))
        return { button, active: false };
    }
  }
  let wave;
  window.liveChangerWave = (action, start, audible, choice) => {
    if (action === 'open') {
      wave = null;
      if (location.pathname === '/') return true;
      if (!window.next?.router?.replace) return false;
      // The Wave bar can briefly adopt the previous song's Pause state
      // while the home page is mounting.
      if (window.liveChangerRate()?.[2] > 0)
        wave = { previous: true, serial: playbackSerial, ready: performance.now() + 120, clicks: 0 };
      window.next.router.replace('/');
      return true;
    }
    if (location.pathname !== '/') return 'loading';
    const dialogs = document.querySelectorAll('[role=dialog], [class*=Modal_root]');
    if ([...dialogs].some(node => node.getClientRects().length && /войдите в аккаунт|log in|sign in/i.test(node.innerText)))
      return 'login';
    const control = waveControl();
    const rate = window.liveChangerRate()?.[2];
    const audio = rate == null ? !!audible : rate > 0;
    if (choice) {
      if (wave?.chosen) {
        if (audio && (!wave.previous || wave.serial !== playbackSerial)) return 'playing';
        if (!audio) wave.previous = false;
        // Guest recommendations may show only the persistent sign-in banner,
        // without the login dialog used by the main Wave button.
        if (performance.now() > wave.ready) {
          const banner = document.querySelector('[class*=VibePageFreemiumBlock_root]');
          if (visible(banner) && /войти и слушать|log in|sign in/i.test(banner.innerText)) return 'login';
        }
        return 'starting';
      }
      const item = window.liveChangerWheel?.(choice);
      if (!item) return 'missing';
      wave ??= { ready: performance.now() + 150 };
      if (performance.now() < wave.ready || !enabled(item)) return 'waiting';
      if (item.matches(pause) && audio) return 'playing';
      wave = { chosen: true, previous: audio, serial: playbackSerial, ready: performance.now() + 2000 };
      item.click();
      return 'clicked';
    }
    if (wave && !audio) wave.previous = false;
    const fresh = !wave?.previous || wave.serial !== playbackSerial;
    if (start && audio && fresh && (control?.active || (!control && wave?.clicks))) return 'playing';
    if (!control) return wave?.clicks ? 'starting' : 'missing';
    const { button, active } = control;
    if (active === start) {
      if (wave) wave.button = null;
      return active ? 'starting' : 'paused';
    }
    const now = performance.now();
    // Let the site attach its handlers. Retry a lost first click only
    // while the same idle Play control is still present, never on Pause.
    wave ??= { ready: now + 120, clicks: 0 };
    if (action === 'click' && now >= wave.ready && !button.disabled &&
        button.getAttribute('aria-disabled') !== 'true' && button.getAttribute('aria-busy') !== 'true' &&
        (!wave.clicks || (start && wave.clicks === 1 && button === wave.button && !audio && !wave.previous))) {
      wave.button = button;
      wave.previous = audio;
      wave.serial = playbackSerial;
      wave.ready = now + 1600;
      wave.clicks++;
      button.click();
      return 'clicked';
    }
    return wave.clicks ? 'starting' : 'waiting';
  };
  window.liveChangerRoute = path => {
    const router = window.next?.router;
    if (!players.size || !router?.replace || !trackId(path)) return false;
    if (path === routedPath && location.pathname === path && heading()) return true;
    routedPath = path;
    oldHeading = path === location.pathname ? null : heading();
    oldText = oldHeading?.textContent;
    ended = 0;
    router.replace(path);
    return true;
  };
  const vibeBar = 'section[class*=VibePlayerBar_root],[data-test-id=VIBE_PLAYERBAR]';
  const playerBar = () => (location.pathname === '/' && document.querySelector(vibeBar))
    || document.querySelector('section[class*=PlayerBar]');
  // My Vibe renders plain text instead of a track link and puts lyrics in
  // the player's "…" menu. Never operate on a track card or its menu.
  const lyricControl = '[data-test-id="PLAYERBAR_DESKTOP_SYNC_LYRICS_BUTTON"],' +
    'button[aria-label*="текстомузык" i],button[aria-label*="lyrics" i],button[class*=syncLyricsButton]';
  const lyricMenu = '[data-test-id="VIBE_CONTEXT_MENU_SYNC_LYRICS_ITEM"]';
  const lyricsMenuItem = () => document.querySelector(lyricMenu) || [...document.querySelectorAll('[role=menuitem]')]
    .find(node => visible(node) && /^(показать текст песни|show lyrics)$/i.test(node.innerText.trim()));
  const fullscreen = '[class*=FullscreenPlayerDesktop_root],[data-test-id=FULLSCREEN_PLAYER_MODAL]';
  const closeFullscreen = 'button[class*=FullscreenPlayerDesktop_closeButton],[data-test-id=FULLSCREEN_PLAYER_CLOSE_BUTTON]';
  const collapsePlayer = panel => panel?.querySelector(closeFullscreen) ||
    [...panel?.querySelectorAll('header button') || []].find(b => iconName(b) === 'arrowDown');
  const vibeMenu = bar => bar?.querySelector('[data-test-id=VIBE_CONTEXT_MENU_BUTTON]') ||
    (bar?.matches(vibeBar) && bar.querySelector('button[aria-label="Контекстное меню"],button[aria-label="Context menu" i]'));
  const scroller = '[class*=SyncLyricsScroller_root]';
  const menuEntries = '[role=menuitem], [data-test-id=VIBE_CONTEXT_MENU], ' +
    '[data-test-id^=VIBE_CONTEXT_MENU_]:not([data-test-id=VIBE_CONTEXT_MENU_BUTTON])';
  const menuVisible = () => [...document.querySelectorAll(menuEntries)].some(visible);
  const normalizeTitle = value => value?.trim().toLowerCase().replace(/\s+/g, ' ');
  const lyricTitle = bar => normalizeTitle(navigator.mediaSession?.metadata?.title ||
    bar?.querySelector('a[href*="/track/"]')?.textContent ||
    bar?.querySelector('[data-test-id=VIBE_PLAYERBAR_TRACK_NAME]')?.innerText);
  const lyricRoot = () => [...document.querySelectorAll(scroller)].find(visible);
  let lyrics, openedPanel, lastRows, snapshotTimer, dismissingMenu, closingItem;
  function dismissPlayerMenu(menu) {
    // The popup can still be painted during its exit transition. Only
    // track an item from the menu we opened, never a user's own menu.
    readMenuModes();
    const item = [...document.querySelectorAll(menuEntries)].find(visible);
    if (item) closingItem = new WeakRef(item);
    menu.click();
  }
  function closePlayerMenu(owner) {
    const menu = owner?.menu;
    if (!menu) return;
    owner.menu = null;
    if (!menu.isConnected) return;
    if (menuVisible()) {
      dismissPlayerMenu(menu);
      return;
    }
    if (performance.now() - owner.menuAt > 300) {
      if (menu.ariaExpanded === 'true') menu.click();
      return;
    }
    // The tab can change in between the click and Music mounting the popup.
    // Cancel dismissal on user input so we can't close a manually opened menu.
    const observer = new MutationObserver(() => {
      if (!menuVisible()) return;
      stop();
      if (menu.isConnected) dismissPlayerMenu(menu);
    });
    const timer = setTimeout(stop, 300);
    function stop() {
      observer.disconnect();
      clearTimeout(timer);
      document.removeEventListener('pointerdown', stop, true);
      dismissingMenu = false;
    }
    dismissingMenu = true;
    document.addEventListener('pointerdown', stop, true);
    observer.observe(document.body, { childList: true, subtree: true });
  }
  const closeLyricsMenu = () => closePlayerMenu(lyrics);
  window.liveChangerCloseLyricsMenu = closeLyricsMenu;
  // The reader borrows fullscreen offscreen. Return to the underlying page
  // before revealing Services, even if the current song still has lyrics.
  let closingPanel;
  function restoreSitePlayer(waitForMount) {
    if (!openedPanel || openedPanel.wasFull || queueView) return true;
    const panel = document.querySelector(fullscreen);
    if (!panel && !openedPanel.panel && waitForMount) return false;
    if (!panel || (openedPanel.panel && openedPanel.panel.deref() !== panel) ||
        activeQueue(panel) || queueControl(panel)?.ariaPressed === 'true') {
      openedPanel = null;
      return true;
    }
    const close = collapsePlayer(panel);
    if (!enabled(close)) return !waitForMount;
    closingPanel = new WeakRef(panel);
    openedPanel = null;
    if (lyrics) {
      lyrics.nodes = null;
      lyrics.retryAt = 0;
    }
    close.click();
    return true;
  }
  // WebView2 can retain the last offscreen surface even after a resize.
  // Wait for paint opportunities in this document, not the outer UI.
  let frameRequest, readyFrame;
  window.liveChangerPrepareFrame = (id, width, height) => {
    if (frameRequest === id) return readyFrame === id;
    frameRequest = id;
    finishModes();
    closeLyricsMenu();
    const deadline = performance.now() + 650;
    let frames = 0, inspected = false;
    function check() {
      if (id !== frameRequest || performance.now() > deadline) return;
      if (!inspected && !document.hidden) {
        inspected = restoreSitePlayer(performance.now() < deadline - 400);
      }
      const item = closingItem?.deref();
      const panel = closingPanel?.deref();
      // aria-hidden can flip at the start of the exit animation.
      if (!inspected || document.hidden || dismissingMenu || (item?.isConnected && item.getClientRects().length) ||
          (panel?.isConnected && panel.getClientRects().length) ||
          Math.abs(innerWidth * devicePixelRatio - width) > 2 ||
          Math.abs(innerHeight * devicePixelRatio - height) > 2) frames = 0;
      else if (++frames >= 3) {
        closingItem = undefined;
        closingPanel = undefined;
        readyFrame = id;
        return;
      }
      requestAnimationFrame(check);
    }
    requestAnimationFrame(check);
    return false;
  };
  function restoreLyrics() {
    clearTimeout(snapshotTimer);
    closeLyricsMenu();
    lyrics = null;
    if (!openedPanel) return;
    const { wasFull, panel } = openedPanel;
    openedPanel = null;
    if (panel && !panel.deref()?.isConnected) return;
    const close = !wasFull && collapsePlayer(document.querySelector(fullscreen));
    if (close) close.click();
    else {
      const active = [...document.querySelectorAll(lyricControl)].find(item =>
        item.ariaPressed === 'true' || item.className.includes('syncLyricsButton_active'));
      active?.click();
    }
  }
  function lyricRows(root) {
    const rows = [...root.querySelectorAll('[class*=SyncLyricsScroller_line]')];
    return rows.length ? rows : [...root.querySelectorAll('[data-test-id="SYNC_LYRICS_LINE"]')];
  }
  function rememberRows(root, title, nodes = lyricRows(root)) {
    // Music can publish the next title before replacing the previous
    // scroller. Ignore the changing countdown and footer outside the lines.
    if (!nodes.length || nodes.length > 2000) return false;
    const content = nodes.map(node => node.textContent).join('\n');
    if (!content || (lastRows && lastRows.title !== title &&
        lastRows.root.deref() === root && lastRows.content === content)) return false;
    lastRows = { title, root: new WeakRef(root), content };
    return true;
  }
  function readLines(root) {
    // Reopening an already loaded song need not produce another download.
    // Only copy its lines once, then return changes of highlight.
    const active = root.querySelector('[class*=SyncLyricsScroller_line_active]') ||
      root.querySelector('[aria-current=true]')?.closest('[class*=SyncLyricsScroller_line],[data-test-id=SYNC_LYRICS_LINE]');
    if (!lyrics.nodes || !lyrics.nodes[0].isConnected || (active && !lyrics.nodes.includes(active)) ||
        lyrics.nodes[0].textContent !== lyrics.first || root.childElementCount !== lyrics.count) {
      const nodes = lyricRows(root);
      if (!rememberRows(root, lyrics.title, nodes)) return null;
      lyrics.nodes = nodes;
      lyrics.first = nodes[0].textContent;
      lyrics.count = root.childElementCount;
      lyrics.active = nodes.indexOf(active);
      return { active: lyrics.active, rows: nodes.map(node => node.textContent.trim().slice(0, 1000)) };
    }
    const index = lyrics.nodes.indexOf(active);
    if (index === lyrics.active) return { status: 'following' };
    lyrics.active = index;
    return { active: index };
  }
  window.liveChangerSeekLyric = (serial, index, attempt) => {
    if (lyrics?.serial !== serial || lyricTitle(playerBar()) !== lyrics.title) return false;
    const root = lyricRoot(), node = lyrics.nodes?.[index];
    if (!node || !root?.contains(node) || root !== lastRows?.root.deref() ||
        lyrics.nodes.map(line => line.textContent).join('\n') !== lastRows.content) return false;
    // Music only enables its line clicks in the manually scrolled view.
    // Wait for that view to mount rather than guessing time from line number.
    if (root.className.includes('root_withVisibleScrolledLyrics')) {
      node.click();
      return true;
    }
    if (!attempt) root.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, deltaY: index < lyrics.active ? -24 : 24,
    }));
    return null;
  };
  window.liveChangerLyrics = (serial, request, timed) => {
    if (request && modeRequest) return null;
    if (!request) {
      if (!serial) restoreLyrics();
      else if (lyrics?.serial === serial) {
        closeLyricsMenu();
        if (timed && !lyrics.nodes) {
          // A fast LRC response can finish the reader before the site has
          // painted any rows. Remember their owner without ongoing polling.
          const title = lyrics.title;
          const snapshot = () => {
            const panel = document.querySelector(fullscreen);
            if (openedPanel && panel && !openedPanel.panel) openedPanel.panel = new WeakRef(panel);
            const root = document.querySelector(scroller);
            return root && lyricTitle(playerBar()) === title && rememberRows(root, title);
          };
          if (!snapshot()) snapshotTimer = setTimeout(snapshot, 500);
        }
        lyrics = null;
      }
      return;
    }
    const bar = playerBar();
    const title = lyricTitle(bar);
    const duration = window.liveChangerRate()?.[1] || request.duration;
    if (!duration || title !== normalizeTitle(request.title)) return null;
    if (lyrics?.serial !== serial) {
      // The fullscreen player stays mounted as Music advances the queue.
      // Reset only the row cache; toggling the panel here races the next song.
      clearTimeout(snapshotTimer);
      closeLyricsMenu();
      lyrics = { serial, title, retryAt: 0, started: performance.now() };
    }
    const panel = document.querySelector(fullscreen);
    if (openedPanel && panel && !openedPanel.panel) openedPanel.panel = new WeakRef(panel);
    const root = lyricRoot();
    if (root) {
      closeLyricsMenu();
      lyrics.retryAt = 0;
      const lines = readLines(root);
      if (lines) return lines;
      return performance.now() - lyrics.started > 1800 ? { status: 'missing' } : null;
    }
    if (duration <= 31) return request.duration > 31 ? null : { status: 'preview' };
    if (performance.now() < lyrics.retryAt) return null;
    const controls = [...(panel || bar)?.querySelectorAll(lyricControl) || []].filter(enabled);
    if (controls.some(item => item.ariaPressed === 'true' || item.className.includes('syncLyricsButton_active')))
      return { status: 'open' };
    const menuItem = lyrics.menu && lyricsMenuItem();
    const button = menuItem || controls.find(visible) || controls[0];
    if (enabled(button)) {
      if (!openedPanel?.panel?.deref()?.isConnected)
        openedPanel = { wasFull: !!panel, panel: panel && new WeakRef(panel) };
      lyrics.menu = null;
      lyrics.retryAt = performance.now() + 1800;
      button.click();
      return { status: 'open' };
    } else if (lyrics.menu) {
      const elapsed = performance.now() - lyrics.menuAt;
      if (elapsed > 1100 || (elapsed > 400 && menuVisible())) {
        const populated = menuVisible();
        closeLyricsMenu();
        return { status: populated ? 'unavailable' : 'missing' };
      }
    } else if (panel) {
      // The Vibe "…" button belongs to the page behind the fullscreen
      // player. Never open its menu over a song without a lyrics control.
      if (performance.now() - lyrics.started > 1500) return { status: 'missing' };
    } else {
      const menu = vibeMenu(bar);
      if (!dismissingMenu && enabled(menu) && menu.ariaExpanded !== 'true' && !menuVisible()) {
        lyrics.menu = menu;
        lyrics.menuAt = performance.now();
        menu.click();
      }
    }
    return null;
  };
  // The fullscreen queue and lyrics share one slot in Music. Borrow it only
  // while the website is offscreen, and restore the listener's previous view.
  const afterPlaying = '[data-test-id=PLAY_QUEUE_AFTER_PLAYING_BLOCK],[class*=PlayQueueAfterPlayingBlock_root]';
  // Both panels can remain mounted for 800 ms during a mode change.
  // A fading-out list is neither a fresh queue nor a reason to toggle again.
  function activeQueue(panel) {
    const block = panel?.querySelector(afterPlaying);
    return block?.closest('[class*=additionalContent_exit]') ? null : block;
  }
  // The public desktop site omits test IDs. Scope the label/icon fallback
  // to the player so a playlist's own actions are never clicked.
  function queueControl(scope) {
    return scope?.querySelector('[data-test-id=FULLSCREEN_PLAYER_QUEUE_BUTTON],[data-test-id=PLAYERBAR_DESKTOP_PLAY_QUEUE_BUTTON],' +
      'button[class*=playQueueButton],button[aria-label="Очередь воспроизведения"],button[aria-label="Playback queue" i]') ||
      [...scope?.querySelectorAll('button') || []].find(button => iconName(button) === 'playQueue');
  }
  const queueMenu = '[data-test-id=VIBE_CONTEXT_MENU_PLAY_QUEUE_ITEM]';
  const coverKey = src => src?.match(/^(?:https:)?\/\/(?:avatars\.(?:mds\.)?yandex\.net|music-avatars\.music\.yandex\.net)\/get-music-content\/([\w./-]+)\/[^/?#]+(?:[?#].*)?$/)?.[1];
  // In a hidden WebView the lazy source can change before currentSrc does.
  const imageKey = img => coverKey(img.dataset?.src) || coverKey(img.dataset?.srcset?.trim().split(/[\s,]/, 1)[0]) ||
    coverKey(img.src) || coverKey(img.srcset?.trim().split(/[\s,]/, 1)[0]) || coverKey(img.currentSrc);
  function imageCover(row, panel = false) {
    for (const img of row.querySelectorAll('img,source')) {
      if (panel && img.closest('[class*=Queue],[data-test-id*=QUEUE],[role=listitem]')) continue;
      const key = imageKey(img);
      if (key) return key;
    }
  }
  let queueView;
  function finishQueue(cancel) {
    const view = queueView;
    if (!view) return;
    const panel = document.querySelector(fullscreen);
    if (!view.restoring) closePlayerMenu(view);
    if (view.changed && view.hadLyrics) {
      // My Vibe can remount the fullscreen player after the menu click.
      if (panel && openedPanel && view.ownedLyrics) openedPanel.panel = new WeakRef(panel);
      const lyric = (panel || playerBar())?.querySelector(lyricControl);
      if (lyric?.ariaPressed !== 'true' && (activeQueue(panel) || !lyricRoot())) {
        const button = view.menu ? lyricsMenuItem() : lyric;
        if (enabled(button)) {
          view.menu = null;
          if (!view.restoredAt || performance.now() - view.restoredAt > 320) {
            view.restoredAt = performance.now();
            button.click();
          }
          if (!cancel) return false;
        } else if (!cancel) {
          if (panel && !lyric && !view.restoring && enabled(vibeMenu(playerBar()))) {
            collapsePlayer(panel)?.click();
          } else if (!panel && !view.menu && !dismissingMenu && !menuVisible()) {
            const menu = vibeMenu(playerBar());
            if (enabled(menu) && menu.ariaExpanded !== 'true') {
              view.menu = menu;
              view.menuAt = performance.now();
              menu.click();
            }
          }
          view.restoring = true;
          return false;
        }
      }
    } else if (view.changed) {
      // The modal mounts asynchronously and may ignore Close during its
      // entrance. Keep the offscreen view painting until it actually leaves.
      if (!view.panel && !panel && !view.blockAt && !cancel) return false;
      if (panel && !panel.closest('[aria-hidden=true]')) {
        const button = view.panel ? queueControl(panel) : collapsePlayer(panel);
        const pending = !view.panel || button?.ariaPressed === 'true' ||
          (button?.ariaPressed !== 'false' && activeQueue(panel));
        if (pending && enabled(button) && (!view.closedAt || performance.now() - view.closedAt > 320)) {
          view.closedAt = performance.now();
          button.click();
        }
        if (pending && !cancel && panel.isConnected) return false;
      }
    }
    closePlayerMenu(view);
    queueView = null;
  }
  function queueEntries(block) {
    const entries = [];
    for (const row of block.querySelectorAll('[data-test-id=TRACK_PLAYLIST],[class*=CommonTrack_root]')) {
      if (row.closest('[class*=PlayQueueAfterPlayingBlock_prevTrack]')) continue;
      const link = row.querySelector('a[href*="/track/"]');
      const title = (row.querySelector('[data-test-id=TRACK_TITLE],[class*=Meta_title__]') || link)?.textContent.trim();
      if (!title) continue;
      const artist = row.querySelector('[class*=Meta_artists]')?.textContent.trim() ||
        [...row.querySelectorAll('a[href*="/artist/"]')].map(a => a.textContent.trim()).join(', ');
      const buttons = [...row.querySelectorAll('button')];
      const like = buttons.find(b => ratingIcons.get(iconName(b)) === 'like' || b.dataset.testId === 'LIKE_BUTTON');
      const remove = buttons.find(b => iconName(b) === 'bucket' || b.matches('[class*=ControlsBar_removeButton],[data-test-id=REMOVE_BUTTON]'));
      const start = row.querySelector('[class*=PlayButtonWithCover_root] button,[data-test-id=PLAY_BUTTON_WITH_COVER] button') ||
        buttons.find(b => iconName(b) === 'play' || b.matches(play));
      const info = { title: title.slice(0, 240), artist: artist.slice(0, 240), cover: imageCover(row),
        trackId: trackId(link?.pathname), like: rating(like), remove: enabled(remove), play: enabled(start) };
      entries.push({ info, play: start, like, remove });
      if (entries.length === 50) break;
    }
    return entries;
  }
  function changeQueue(entries, { action, index, expected, liked }) {
    // The site can advance or reshuffle while the popup is open. Never use
    // the old position alone, or retry a destructive click during animation.
    const entry = entries[index], row = entry?.info;
    const matches = row && row.title === expected.title && row.artist === expected.artist &&
      row.trackId === expected.trackId && (!expected.cover || !row.cover || expected.cover === row.cover);
    if (queueView.clicked) {
      if (action === 'remove') {
        if (entries.length >= queueView.count && matches) return null;
      } else if (!matches || row.like !== (liked ? 2 : 1)) return null;
      if (performance.now() - queueView.clicked < 180) return null;
      return entries.map(item => item.info);
    }
    if (!matches || !['play', 'like', 'remove'].includes(action) || !enabled(entry[action])) return false;
    if (action === 'like' && row.like === (liked ? 2 : 1)) return entries.map(item => item.info);
    queueView.count = entries.length;
    queueView.clicked = performance.now();
    entry[action].click();
    return action === 'play' ? [] : null;
  }
  window.liveChangerQueue = (read, cancel, edit) => {
    if (!read) return finishQueue(cancel);
    if (modeRequest) return null;
    const panel = document.querySelector(fullscreen);
    const block = activeQueue(panel);
    if (block) {
      queueView ??= {};
      queueView.blockAt ??= performance.now();
      const entries = queueEntries(block);
      // Track cards and their lazy thumbnails mount in separate frames.
      const elapsed = performance.now() - queueView.blockAt;
      if (edit) {
        if (!queueView.clicked && (!entries[edit.index] || !entries[edit.index][edit.action]) && elapsed < 450) return null;
        return changeQueue(entries, edit);
      }
      if (entries.length) return entries[0].info.cover || elapsed >= 220 ? entries.map(item => item.info) : null;
      if (elapsed < 700) return null;
      return panel.querySelector('[data-test-id=PLAY_QUEUE_VIBE_BLOCK],[class*=PlayQueueVibeBlock_root]') ? false : [];
    }
    if (lyrics?.menu) closeLyricsMenu();
    if (dismissingMenu) return null;
    const bar = playerBar();
    if (!queueView) {
      if (menuVisible()) return false;
      const pressed = panel?.querySelector(lyricControl)?.ariaPressed;
      queueView = { panel, hadLyrics: pressed === 'true' || (pressed !== 'false' && !!lyricRoot()),
        ownedLyrics: !!openedPanel && (!openedPanel.panel || openedPanel.panel.deref() === panel) };
    }
    const view = queueView;
    if (view.opened || (view.collapsed && panel === view.panel)) return null;
    if (panel) {
      const button = queueControl(panel);
      const active = button?.ariaPressed === 'true' || (button?.ariaPressed !== 'false' &&
        panel.querySelector('[data-test-id=PLAY_QUEUE],[class*=PlayQueue_root]'));
      if (active && !view.triedAt) return null;
      if (enabled(button) && !view.triedAt) {
        view.changed = true;
        view.triedAt = performance.now();
        button.click();
        return null;
      }
      if (view.triedAt && performance.now() - view.triedAt < (active ? 850 : 450)) return null;
      // Some layouts omit the fullscreen queue button while showing lyrics.
      // Fall back to the same "…" menu used by the listener on My Vibe.
      const close = collapsePlayer(panel);
      if (!view.hadLyrics || !enabled(close) || !enabled(vibeMenu(bar) || queueControl(bar))) return false;
      view.changed = view.collapsed = true;
      close.click();
      return null;
    }
    const button = view.menu ? document.querySelector(queueMenu) || [...document.querySelectorAll('[role=menuitem]')]
      .find(node => visible(node) && (iconName(node) === 'playQueue' ||
        /^(открыть очередь|open (playback |play )?queue)$/i.test(node.innerText.trim())))
      : queueControl(bar);
    if (enabled(button)) {
      view.changed = view.opened = true;
      view.menu = null;
      button.click();
    } else if (!view.menu) {
      const menu = vibeMenu(bar);
      if (!enabled(menu) || menu.ariaExpanded === 'true' || menuVisible()) return false;
      view.menu = menu;
      view.menuAt = performance.now();
      menu.click();
    } else if (performance.now() - view.menuAt > 600) return false;
    return null;
  };
  // Keep the site's transport as the clock. Crossfade before the worklet so
  // speed, effects, mute and output gain apply to either recording exactly once.
  let pending, solo, soloContext, soloVolume, soloMuted = false;
  const recording = id => `/.livechanger/original/${id}`;
  function recordingAudio(id) {
    const audio = new Audio();
    audio.muted = true;
    audio.volume = 0;
    audio.preload = 'auto';
    audio.src = recording(id);
    return audio;
  }
  function discardPrepared() {
    if (!pending) return;
    pending.audio.removeAttribute('src');
    pending.audio.load();
    pending = null;
  }
  // Decode in parallel with the modal. Never start the second element until
  // the player bar identifies the song and its full duration is available.
  function prepareStart(id) {
    if (!pending) {
      pending = { id, audio: recordingAudio(id), until: performance.now() + 1200 };
      const ctx = current?.route.deref()?.input.context;
      if (ctx) loadProcessors(ctx).catch(() => {});
    }
    return pending.audio.readyState >= 3 || pending.audio.error || performance.now() >= pending.until;
  }
  function startPrepared(player) {
    if (!pending?.clicked || current !== player ||
        trackId(playerBar()?.querySelector('a[href*="/track/"]')?.pathname) !== pending.id) return;
    syncRecording(pending.id);
  }
  function stopReplacement() {
    const r = replacement;
    if (!r) return;
    replacement = null;
    r.events.abort();
    fade(r.route.source, 1);
    fade(r.mix, 0);
    setTimeout(() => {
      r.audio.pause();
      r.audio.removeAttribute('src');
      r.audio.load();
      r.node.disconnect();
      if (r.guard) {
        AudioNode.prototype.disconnect.call(r.route.reference, r.guard, 0, 1);
        r.guard.disconnect();
      }
      r.mix.disconnect();
    }, 55);
  }
  function syncRecording(id) {
    const main = current?.ref.deref(), route = current?.route.deref();
    if (replacement && (replacement.id !== id || replacement.main !== main || replacement.src !== main?.currentSrc))
      stopReplacement();
    if (!id || !route || !main || main.ended) return 0;
    if (!Number.isFinite(main.duration)) return -2;
    if (main.duration < 30) {
      if (pending?.id === id) discardPrepared();
      return -2;
    }
    if (replacement) {
      replacement.sync();
      return replacement.state;
    }
    if (main.paused) return 0;
    const ctx = route.input.context, mix = ctx.createGain();
    // Music applies its logarithmic volume curve on the media element itself,
    // upstream of our crossfade. Never start the second element at unity.
    const audio = pending?.id === id ? pending.audio : recordingAudio(id);
    if (pending?.audio === audio) pending = null;
    const node = create.call(ctx, audio);
    mix.gain.value = 0;
    const events = new AbortController();
    const r = replacement = { id, audio, main, src: main.currentSrc, route, mix, node, events, state: 1, sync };
    function copyVolume() {
      audio.volume = main.volume;
      audio.muted = main.muted || main.volume === 0;
    }
    function select(wet) {
      if (r.wet === wet) return;
      r.wet = wet;
      const duration = wet ? (main.currentTime < 1.5 ? .016 : .18) : .032;
      fade(route.source, wet ? 0 : 1, duration);
      fade(mix, wet ? 1 : 0, duration);
      r.state = wet ? 2 : 1;
    }
    function fail() {
      if (r !== replacement) return;
      select(false);
      r.state = -1;
      audio.pause();
    }
    function sync() {
      if (r !== replacement || r.state < 0) return;
      if (main.currentSrc !== r.src || main.ended) return stopReplacement();
      copyVolume();
      if (main.paused || main.seeking || main.readyState < 3) {
        audio.pause();
        return;
      }
      if (!r.guard || !Number.isFinite(audio.duration)) return;
      if (Math.abs(audio.duration - main.duration) > Math.max(4, main.duration * .04)) return fail();
      // Some editions have a shorter outro. Keep the site clock running
      // and the recording available if the listener seeks back.
      if (main.currentTime >= audio.duration || (audio.ended && main.currentTime >= audio.duration - .1)) {
        select(false);
        r.state = 0;
        audio.pause();
        return;
      }
      applyRate(audio);
      if (!audio.seeking && Math.abs(audio.currentTime - main.currentTime) > .09) audio.currentTime = main.currentTime;
      if (audio.paused && !r.starting) {
        r.starting = true;
        audio.play().catch(e => { if (e.name !== 'AbortError') fail(); }).finally(() => { r.starting = false; });
      }
      if (r.ready && !audio.paused && !audio.seeking && audio.readyState >= 3) select(true);
    }
    main.addEventListener('volumechange', copyVolume, {signal: events.signal});
    main.addEventListener('seeked', () => {
      if (main.currentTime < 1.5 && r.guard && r.state >= 0) {
        r.ready = false;
        select(false);
        r.guard.port.postMessage('restart');
      }
    }, {signal: events.signal});
    for (const event of ['playing','pause','seeking','seeked','ratechange','waiting','ended','emptied'])
      main.addEventListener(event, sync, {signal: events.signal});
    for (const event of ['loadedmetadata','playing','seeked','canplay'])
      audio.addEventListener(event, sync, {signal: events.signal});
    audio.addEventListener('waiting', () => select(false), {signal: events.signal});
    audio.addEventListener('error', fail, {signal: events.signal});
    audio.addEventListener('ended', sync, {signal: events.signal});
    if (audio.error) { fail(); return r.state; }
    async function prepare() {
      await loadProcessors(ctx);
      if (r !== replacement || r.state < 0) return;
      const guard = new AudioWorkletNode(ctx, 'recording-level', {
        numberOfInputs: 2, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit',
        processorOptions: { atStart: main.currentTime < 1.5 },
      });
      // Tap the element before the crossfade, not the site's processed output.
      AudioNode.prototype.connect.call(route.reference, guard, 0, 1);
      r.guard = guard;
      guard.onprocessorerror = fail;
      guard.port.onmessage = () => { r.ready = true; sync(); };
      node.connect(guard).connect(mix).connect(route.input);
      sync();
    }
    prepare().catch(fail);
    return 1;
  }

  // Restored releases have their own IDs and no matching site player.
  function applySoloVolume(audio) {
    // Same -40..0 dB curve as Music's slider, with a true zero at the bottom.
    audio.volume = soloVolume > 0 ? 10 ** (2 * (Math.max(.01, soloVolume) - 1)) : 0;
    audio.muted = soloMuted || soloVolume === 0;
  }
  function stopSolo() {
    if (!solo) return;
    const { audio, node, player } = solo;
    solo = null;
    players.delete(player);
    if (current === player) current = null;
    audio.pause();
    node.disconnect();
    audio.removeAttribute('src');
    audio.load();
    soloContext.close();
    soloContext = null;
  }
  function soloTrack(item, start) {
    if (item && solo?.item.id !== item.id) {
      stopReplacement();
      for (const p of players) p.ref.deref()?.pause();
      // Reuse a single audio graph across the restored album, including
      // the worklet. A new track only changes the media source.
      if (!solo) {
        const previous = current?.ref.deref();
        const bar = window.liveChangerDock();
        const level = previous?.volume;
        const measured = level > 0 ? Math.max(0, 1 + Math.log10(level) / 2) : 0;
        const slider = bar?.volume != null ? bar.volume / 100 : null;
        // A newly opened page may not have restored the user's volume yet.
        soloVolume = previous ? Math.min(measured, slider ?? quiet) : Math.min(slider ?? quiet, soloVolume ?? .1);
        soloMuted = previous?.muted || bar?.mute === 2 || (!previous && soloMuted);
        soloContext = new AudioContext();
        const audio = new Audio(), node = soloContext.createMediaElementSource(audio);
        applySoloVolume(audio);
        node.connect(soloContext.destination);
        solo = { audio, node, player: [...players].find(p => p.ref.deref() === audio) };
        solo.output = solo.player.route.deref().output;
        solo.output.gain.value = Math.min(1, soloVolume * 100);
      }
      solo.item = item;
      solo.failed = false;
      solo.audio.src = recording(item.id);
      navigator.mediaSession.metadata = new MediaMetadata({title: item.title, artist: item.artist, album: item.album});
    }
    const { audio, item: { id } } = solo;
    if (item && start) {
      soloContext.resume();
      audio.play().catch(e => { if (e.name !== 'AbortError' && solo?.item.id === id) solo.failed = true; });
    } else if (item) audio.pause();
    const finished = item ? 0 : ended;
    ended = 0;
    if (current) current.track = id;
    // WebView2 serializes large numeric IDs with an exponent.
    return [String(id), Number(!audio.paused && audio.readyState >= 3), item ? 1 : 0, String(finished), 0, audio.error || solo.failed ? -1 : 2, 0];
  }
  function soloDock(action, expected, amount) {
    const { item, audio } = solo, key = `FC:${item.id}`;
    if (!action) return {key, title:item.title, artist:item.artist, artists:item.artists, trackId:String(item.id),
      albumId:item.albumId, clock:window.liveChangerRate(), volume:Math.round(soloVolume * 1000) / 10,
      mute:audio.muted ? 2 : 1, seek:true, toggle:true, playing:!audio.paused};
    if (expected !== key) return 'changed';
    if (action === 'mute') {
      soloMuted = !audio.muted;
      if (!soloMuted && !soloVolume) soloVolume = solo.previousVolume || .01;
      applySoloVolume(audio);
      fade(solo.output, Math.min(1, soloVolume * 100), .018);
    } else if (action === 'volume') {
      if (!amount && soloVolume) solo.previousVolume = soloVolume;
      soloVolume = amount / 100;
      soloMuted = false;
      applySoloVolume(audio);
      fade(solo.output, Math.min(1, amount), .018);
    }
    else if (action === 'seek' && Number.isFinite(audio.duration)) audio.currentTime = amount / 10000 * audio.duration;
    else if (action === 'toggle' || action === 'play' || action === 'pause')
      soloTrack(item, action === 'toggle' ? audio.paused : action === 'play');
    else return 'unavailable';
    return 'clicked';
  }
  const iconName = node => node.querySelector('use')?.href?.baseVal.split('#').pop()?.split('_')[0] || '';
  // Music replaces the icon itself when a rating changes, even when the
  // button has no aria-pressed attribute. Keep the same action in both states.
  const ratingIcons = new Map([
    ['like', 'like'], ['likeVariant', 'like'], ['liked', 'like'], ['likedVariant', 'like'],
    ['dislike', 'dislike'], ['disliked', 'dislike'],
  ]);
  const rating = button => !enabled(button) ? 0 :
    button.getAttribute('aria-pressed') === 'true' || /^(dis)?liked(Variant)?$/.test(iconName(button)) ? 2 : 1;
  const enabled = node => !!node && !node.disabled && node.getAttribute('aria-disabled') !== 'true' &&
    node.getAttribute('aria-busy') !== 'true';
  const visible = node => node?.getClientRects().length && !node.closest('[aria-hidden=true]');
  function sourceChip() {
    if (location.pathname !== '/') return;
    const root = document.querySelector('[class*=VibeResetButton_root]');
    if (!visible(root) || getComputedStyle(root).pointerEvents === 'none') return;
    const chip = root.matches('button,[role=button]') ? root :
      root.querySelector('[class*=VibeResetButton_button]') || root.querySelector('button');
    const button = chip?.querySelector('button,[role=button]') || chip?.closest('button,[role=button]') || chip;
    const name = chip?.textContent.trim().slice(0, 240);
    if (name && visible(button) && enabled(button)) return { name, button };
  }
  // Only mirror the active player bar, never ratings or menus on recommendations.
  let seedMenu;
  const loginPrompt = () => [...document.querySelectorAll('[role=dialog], [class*=Modal_root]')].some(node =>
    visible(node) && /войдите в аккаунт|log in|sign in/i.test(node.innerText));
  window.liveChangerFeedback = () => {
    if (loginPrompt()) return 'login';
    if (location.pathname !== '/' || !waveControl()) return 'waiting';
    return sourceChip() ? 'seeded' : 'plain';
  };
  function setRange(input, fraction) {
    if (!enabled(input) || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) return 'unavailable';
    const min = Number(input.min);
    const value = min + fraction * (Number(input.max) - min);
    // Let Music handle its own gain, mute state and seek restrictions.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return 'clicked';
  }
  // My Vibe only mounts shuffle/repeat while its own context menu is open.
  // Cache the site's flags, never the transient DOM nodes.
  const modeItems = {
    shuffle: '[data-test-id=VIBE_CONTEXT_MENU_SHUFFLE_ITEM]',
    repeat: '[data-test-id=VIBE_CONTEXT_MENU_REPEAT_ITEM]',
  };
  let modeRequest, menuModes, modeKey;
  function playbackMode(node) {
    if (!enabled(node)) return 0;
    const id = node.dataset.testId;
    if (id === 'REPEAT_BUTTON_REPEAT_ONE' || /#repeat_(one|1)(_|$)/.test(node.querySelector('use')?.href?.baseVal || '') ||
        (!id && /repeat (one|track)|повтор одного трека/i.test(node.ariaLabel || ''))) return 3;
    return id === 'SHUFFLE_BUTTON_ON' || id === 'REPEAT_BUTTON_REPEAT_CONTEXT' ||
      node.classList.contains('active') || node.className.includes('VibeContextMenu_item_active') ||
      node.ariaChecked === 'true' || node.ariaPressed === 'true' ? 2 : 1;
  }
  function readMenuModes() {
    let shuffle = document.querySelector(modeItems.shuffle);
    let repeat = document.querySelector(modeItems.repeat);
    // Some builds omit test IDs. Only inspect the popup owned by the
    // player, never a similarly named action on a playlist or track card.
    if (!shuffle && !repeat && (modeRequest || vibeMenu(playerBar())?.ariaExpanded === 'true')) {
      for (const item of document.querySelectorAll('[role=menuitem], [class*=ContextMenu] button')) {
        if (!visible(item)) continue;
        const icon = iconName(item);
        if (icon === 'shuffle') shuffle = item;
        if (icon === 'repeat') repeat = item;
      }
    }
    if (!visible(shuffle) && !visible(repeat)) return;
    menuModes = { shuffle: playbackMode(shuffle), repeat: playbackMode(repeat) };
    return { shuffle, repeat };
  }
  function finishModes() {
    const request = modeRequest;
    modeRequest = null;
    closePlayerMenu(request);
  }
  window.liveChangerFinishModes = finishModes;
  function useMenuMode(menu, action) {
    if (!enabled(menu) || lyrics?.menu || queueView || dismissingMenu) return 'unavailable';
    const items = readMenuModes();
    if (!modeRequest) {
      if (items) {
        if (action === 'modes') return 'clicked';
        if (!enabled(items[action])) return 'unavailable';
        items[action].click();
        return 'clicked';
      }
      if (menuVisible() || menu.ariaExpanded === 'true') return 'unavailable';
      modeRequest = { menu, menuAt: performance.now() };
      menu.click();
      return 'waiting';
    }
    if (!items) {
      if (performance.now() - modeRequest.menuAt < 600) return 'waiting';
      menuModes ??= { shuffle: 0, repeat: 0 };
      return modeRequest.clicked ? 'clicked' : 'unavailable';
    }
    if (action === 'modes') return 'clicked';
    if (modeRequest.clicked) return menuModes[action] === modeRequest.before &&
      performance.now() - modeRequest.clicked < 350 ? 'waiting' : 'clicked';
    if (!enabled(items[action])) return 'unavailable';
    modeRequest.before = menuModes[action];
    modeRequest.clicked = performance.now();
    items[action].click();
    return 'waiting';
  }
  function vibeCredits(bar) {
    // The marquee repeats the same credit twice. Read only the first copy,
    // including the artist span that Music hides while the title scrolls.
    const root = bar?.querySelector('[data-test-id=VIBE_PLAYERBAR_TRACK_NAME],[class*=VibePlayerbarTimecodeContent_trackName]');
    if (!root) return;
    const line = root.querySelector('[class*=VibePlayerbarTrackName_trackNameText]') || root;
    const credit = line.querySelector('[class*=VibePlayerbarMeta_artists]')?.textContent || '';
    const title = line.textContent.trimStart().slice(credit.trimStart().length).trim();
    return { title, artist: credit.replace(/\s*[—–-]\s*$/, '').trim() };
  }
  window.liveChangerDock = (action, expected, amount) => {
    if (solo) return soloDock(action, expected, amount);
    const bar = playerBar();
    const source = sourceChip();
    const track = bar?.querySelector('a[href*="/track/"]');
    const metadata = navigator.mediaSession?.metadata;
    const credits = !track && vibeCredits(bar);
    const title = (track?.textContent.trim() || credits?.title || metadata?.title || '').slice(0, 240);
    const artists = [...bar?.querySelectorAll('a[href*="/artist/"]') || []]
      .map(a => ({ id: Number(a.pathname.match(/^\/artist\/(\d+)/)?.[1]) || 0, name: a.textContent.trim().slice(0, 240) }))
      .filter(a => a.name).slice(0, 16);
    const artist = (artists.map(a => a.name).join(', ') || credits?.artist || metadata?.artist || '').slice(0, 240);
    const albumId = Number(track?.pathname.match(/^\/album\/(\d+)\//)?.[1]) || 0;
    const key = JSON.stringify([trackId(track?.pathname), title, artist, source?.name]);
    if (modeKey !== key) {
      modeKey = key;
      menuModes = null;
    }
    const buttons = {};
    for (const button of bar?.querySelectorAll('button') || []) {
      const name = iconName(button);
      const id = button.dataset.testId || '';
      const icon = id.startsWith('SHUFFLE_BUTTON') ? 'shuffle' : id.startsWith('REPEAT_BUTTON') ? 'repeat' :
        ratingIcons.get(name) || name;
      // The desktop bar groups the ratings and menu under aria-hidden.
      // Prefer exposed controls over duplicates in that group.
      if (icon && (visible(button) || (!buttons[icon] && ['like', 'dislike', 'more', 'shuffle', 'repeat'].includes(icon) &&
          button.getClientRects().length && getComputedStyle(button).visibility === 'visible'))) buttons[icon] = button;
    }
    const menu = vibeMenu(bar) || (bar?.matches(vibeBar) && buttons.more);
    if (menu && (!buttons.shuffle || !buttons.repeat) && !action) readMenuModes();
    const volume = bar?.querySelector('button:is([data-test-id=CHANGE_VOLUME_BUTTON],[class*=ChangeVolume_button])') || buttons.volume;
    const gain = bar?.querySelector('input[type=range]:is([data-test-id=CHANGE_VOLUME_SLIDER],[class*=ChangeVolume_slider]),' +
      ':is([data-test-id=CHANGE_VOLUME_SLIDER],[class*=ChangeVolume_root]) input[type=range]');
    const seek = bar?.querySelector('input[type=range]:is([class*=ChangeTimecode],[class*=VibePlayerbarMeta_slider]),' +
      '[class*=VibePlayerbarMeta_slider] input[type=range]');
    const seekable = enabled(seek) && Number(seek.max) > Number(seek.min);
    const waveButton = location.pathname === '/' && (!bar || bar.matches(vibeBar)) ? waveControl() : null;
    const pauseButton = buttons.pause || bar?.querySelector(pause);
    const toggle = waveButton?.button || pauseButton || buttons.play || bar?.querySelector(play);
    const playing = waveButton?.active ?? !!pauseButton;
    const controls = { mute: volume, like: buttons.like, dislike: buttons.dislike, previous: buttons.previous,
      next: buttons.next, shuffle: buttons.shuffle, repeat: buttons.repeat, toggle, reset: source?.button, seed: buttons.more };
    const muted = /включить звук|unmute|turn on sound/i.test(volume?.ariaLabel || '') || /mute|off|zero/i.test(iconName(volume || bar || document));
    const percent = enabled(gain) ? Math.round(100 * gain.valueAsNumber / Number(gain.max)) : null;
    if (action) {
      if (key !== expected) return 'changed';
      if (action === 'play' || action === 'pause') {
        if (loginPrompt()) return 'login';
        if (!enabled(toggle)) return 'unavailable';
        if (playing !== (action === 'play')) toggle.click();
        return 'clicked';
      }
      if (action === 'modes' || ((action === 'shuffle' || action === 'repeat') && (!buttons[action] || modeRequest)))
        return useMenuMode(menu, action);
      if (action === 'volume') {
        if (!enabled(gain) || !Number.isFinite(amount) || amount < 0 || amount > 100) return 'unavailable';
        if (amount > 0) setQuiet(Math.min(1, amount));
        if (!muted && percent === 1 && amount > 0 && amount <= 1) return 'clicked';
        return setRange(gain, amount > 0 ? Math.max(1, amount) / 100 : 0);
      }
      if (action === 'seek') return seekable ? setRange(seek, amount / 10000) : 'unavailable';
      if (action === 'chooseSeed') {
        if (seedMenu !== expected) return 'changed';
        const item = [...document.querySelectorAll('[role=menuitem], [class*=ContextMenu] button')]
          .find(node => visible(node) && iconName(node) === 'vibe' && /по треку|by track|based on (this )?track/i.test(node.innerText));
        if (!item) return 'waiting';
        seedMenu = null;
        if (!enabled(item)) {
          const subscription = /подписк|subscription/i.test(item.innerText);
          buttons.more?.click();
          return subscription ? 'subscription' : 'unavailable';
        }
        item.click();
        return 'clicked';
      }
      if (!Object.hasOwn(controls, action) || !enabled(controls[action])) return 'unavailable';
      if (action === 'seed') seedMenu = key;
      controls[action].click();
      return 'clicked';
    }
    // Media Session supplies the same credits as Windows, even when the
    // site displays an extra version or producer credit beside the title.
    // The title and version spans can run together. Media artwork belongs to the
    // Media Session; a lazy DOM image belongs to the longer title until verified.
    const base = normalizeTitle(metadata?.title);
    const extended = base && artist && normalizeTitle(artist) === normalizeTitle(metadata.artist) &&
      normalizeTitle(title).startsWith(base);
    let cover;
    for (const image of credits?.title && credits.title !== metadata?.title && !extended ? [] : metadata?.artwork || []) {
      cover = coverKey(image.src);
      if (cover) break;
    }
    const artworkTitle = cover ? metadata.title.slice(0, 240) : title;
    const artworkArtist = cover ? metadata.artist.slice(0, 240) : artist;
    if (!cover && credits) {
      const album = document.querySelector('[class*=VibePage_albumCover]');
      cover = album && (imageKey(album) || imageCover(album));
    }
    if (!cover && bar) cover = imageCover(bar);
    if (!cover) {
      const panel = document.querySelector(fullscreen);
      if (panel) cover = imageCover(panel, true);
    }
    // A change on the website itself takes precedence. A hidden slider or
    // mute must not forget the fine level when the listener unmutes.
    if (!muted && percent > 1) setQuiet(1);
    let clock = window.liveChangerRate();
    if (!clock?.length && seek && Number(seek.max) > 0 && Number.isFinite(seek.valueAsNumber))
      clock = [seek.valueAsNumber, Number(seek.max), 0];
    return { key, title, artist, artists, albumId, trackId: trackId(track?.pathname), cover, artworkTitle, artworkArtist,
      source: source?.name, clock, playing,
      volume: percent === 1 ? quiet : percent, seek: seekable,
      needsModes: enabled(menu) && (!buttons.shuffle || !buttons.repeat) && !menuModes && !!title &&
        !queueView && !lyrics?.menu && !modeRequest && !dismissingMenu && !menuVisible(),
      shuffle: buttons.shuffle ? playbackMode(buttons.shuffle) : menu && menuModes?.shuffle || 0,
      repeat: buttons.repeat ? playbackMode(buttons.repeat) : menu && menuModes?.repeat || 0,
      mute: enabled(volume) ? muted ? 2 : 1 : 0, like: rating(buttons.like), dislike: rating(buttons.dislike),
      previous: enabled(buttons.previous), next: enabled(buttons.next), toggle: enabled(toggle), seed: enabled(buttons.more) };
  };
  window.liveChangerTrack = ({ id: target, play: start, fromSearch, waveAudio, standalone, upcoming } = {}, original = 0) => {
    if (pending && pending.id !== original) discardPrepared();
    if (standalone || (solo && !target)) return soloTrack(standalone, start);
    if (solo) stopSolo();
    const bar = playerBar();
    const id = trackId(bar?.querySelector('a[href*="/track/"]')?.pathname);
    const vibe = location.pathname === '/' ? waveControl() : null;
    // The browser's audio indicator stays on after Pause (including reverb
    // tails). Only consult it if neither the controls nor the clock can tell.
    const playing = vibe?.active ?? (!!bar?.querySelector(pause) || (!!waveAudio && !bar?.querySelector(play)));
    let button;
    // On a fresh page the bar can show the previous track before Music
    // restores its queue. Start from the requested modal, never that queue.
    if (fromSearch && target && trackId(location.pathname) === target && players.size && !(playing && id === target)) {
      const title = heading();
      const ready = original !== target || prepareStart(target);
      if (ready && title?.textContent.trim() && (title !== oldHeading || title.textContent !== oldText)) {
        oldHeading = null;
        button = title.closest('header').querySelector(`[class*=TrackModalControls] ${play}`);
      }
    } else if (!fromSearch && target && id === target && start !== playing) {
      button = bar.querySelector(start ? play : pause);
    }
    const click = !!button && !button.disabled && button.getAttribute('aria-disabled') !== 'true';
    if (click) {
      if (pending?.id === target) pending.clicked = true;
      button.click();
    }
    // The bar switches to Pause before streaming starts. Keep rendering
    // the page until the player has buffered audio and its clock advances.
    const clock = playing && window.liveChangerRate();
    const active = playing && (clock?.[2] == null ? !!waveAudio : clock[2] > 0);
    if (active && current && id) current.track = id;
    const finished = target ? 0 : ended;
    ended = 0;
    // A Vibe can start in Music itself or from a track menu after the
    // original command has completed. Don't treat the home page alone
    // (or a login prompt over the previous song) as a change of source.
    const inVibe = !target && (sourceChip() || (vibe?.active && active)) && !loginPrompt();
    const state = syncRecording(!fromSearch && id === original ? id : 0);
    // Load only the next track's controls in the existing player. Never start
    // audio here: the host rechecks the queue at the actual ended event.
    const nearEnd = !!upcoming && active && !finished && clock?.[2] > 0 && clock[1] - clock[0] <= 4 * clock[2];
    if (nearEnd && id && trackId(location.pathname) === id && trackId(upcoming) !== id && upcoming !== routedPath)
      window.liveChangerRoute(upcoming);
    return [id, Number(active), Number(click), finished, inVibe ? 1 : 0, state, nearEnd && clock[1] >= 30 ? 1 : 0];
  };
})();
