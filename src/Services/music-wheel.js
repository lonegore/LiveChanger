(() => {
  if (window !== top || !['https://music.yandex.ru', 'https://music.yandex.com'].includes(location.origin)) return;

  // The desktop Wave hides portraits below 640px and playing artists below
  // 540px. Fit the site's own elements in the free space above the controls:
  // the album already occupies the bottom 80px, and banners can take the rest.
  const compact = new CSSStyleSheet();
  compact.replaceSync(`
    @media (min-width: 768px) {
      /* Even a single slot must fit a card when a guest banner opens. */
      main .swiper-vertical[class*="WheelDesktop_root"] { min-height: 88px; }
      @container vibe-page (max-height: 640px) {
        main [class*="VibePage_entityMeta__"] { container: lc-artist / size; }
      }
      @container lc-artist (min-height: 128px) {
        main [class*="VibePage_textContainer_playing"] { display: flex; }
        main [class*="VibePage_entityMetaBody__"] [class*="VibePage_artistCover"] {
          display: flex;
          margin-block-start: min(24cqh, 56px);
        }
        main [class*="VibePage_entityMetaBody__"] [class*="VibePage_textContainer_withCover"] {
          position: absolute;
          inset-block-start: 0;
          transform: none;
          height: min(28cqh, 64px);
          padding-block-end: 0;
        }
      }
    }
  `);
  document.adoptedStyleSheets.push(compact);

  // The Wave draws its own colours, independently of the album and the
  // page's CSS track colour. Sample only its animation, never the page.
  let sample, lastGlow = null, resumeSampling = 0;
  // Reading pixels can wait for the GPU. Keep the last colour while a
  // nested list is scrolling; the next normal poll will refresh it.
  window.addEventListener('scroll', () => {
    resumeSampling = performance.now() + 180;
  }, { capture: true, passive: true });
  window.liveChangerGlow = () => {
    if (performance.now() < resumeSampling) return lastGlow;
    const canvas = document.querySelector('main [class*=VibePage_vibeAnimation] canvas');
    lastGlow = null;
    if (!canvas?.width || !canvas.height || !canvas.checkVisibility({ opacityProperty: true })) return null;
    const bounds = canvas.getBoundingClientRect();
    if (bounds.bottom <= 0 || bounds.top >= innerHeight || bounds.right <= 0 || bounds.left >= innerWidth) return null;
    sample ??= new OffscreenCanvas(9, 9).getContext('2d', { willReadFrequently: true });
    const { width, height } = canvas;
    sample.clearRect(0, 0, 9, 9);
    sample.drawImage(canvas, width * .31, height * .31, width * .38, height * .38, 0, 0, 9, 9);
    const pixels = sample.getImageData(0, 0, 9, 9).data;
    const rgb = [0, 0, 0];
    let weight = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2], alpha = pixels[i + 3];
      // Ignore transparent edges, white streaks and dark pauses.
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (alpha < 60 || chroma < 24) continue;
      const w = chroma * alpha;
      weight += w;
      rgb[0] += r * w;
      rgb[1] += g * w;
      rgb[2] += b * w;
    }
    if (weight) lastGlow = rgb.map(value => Math.round(value / weight));
    return lastGlow;
  };

  // On a client-side return to Home the desktop wheel sometimes starts with
  // nine slots even when fewer than six cards fit. Respect the site's layout
  // unless the cards actually overlap, and keep the same recommendation centred.
  const wheel = 'main .swiper-initialized.swiper-vertical[class*=WheelDesktop_root]';
  const adjusted = new WeakMap();
  let frame = 0, timeout;
  const size = new ResizeObserver(schedule);
  const mounting = new MutationObserver(schedule);
  let observed;
  function schedule() {
    if (!frame) frame = requestAnimationFrame(fit);
  }
  function fit() {
    frame = 0;
    if (observed && !observed.isConnected) watchHome();
    const root = document.querySelector(wheel);
    const swiper = root?.swiper;
    const card = root?.querySelector('[class*=WheelItem_root]');
    const slide = card?.closest('.swiper-slide');
    if (!swiper?.initialized || swiper.destroyed || !slide) return;
    if (observed !== slide) {
      mounting.disconnect();
      clearTimeout(timeout);
      size.disconnect();
      size.observe(root);
      size.observe(card);
      size.observe(slide);
      observed = slide;
    }
    const height = root.clientHeight, item = card.offsetHeight, slots = swiper.params?.slidesPerView;
    if (!height || !item || !slide.offsetHeight || !(slots > 0) ||
        !swiper.updateSize || !swiper.updateSlides || !swiper.slideTo) return;
    // Swiper retains a manual slot count even after the banner is dismissed.
    // Grow only a layout we corrected, and yield when the site takes over.
    if (adjusted.get(swiper) !== slots) adjusted.delete(swiper);
    const capacity = Math.max(1, Math.floor(height / (item * 1.25)));
    const count = height / slots < item + 4 || (adjusted.has(swiper) && capacity > slots)
      ? capacity : slots;
    if (count === slots && swiper.height === height) return;
    const index = swiper.activeIndex;
    swiper.updateSize();
    if (count !== slots) {
      adjusted.set(swiper, count);
      swiper.params.slidesPerView = count;
    }
    swiper.updateSlides();
    swiper.slideTo(index, 0, false);
  }
  function watchHome() {
    size.disconnect();
    mounting.disconnect();
    clearTimeout(timeout);
    observed = null;
    if (location.pathname !== '/') return;
    // Stop watching page mutations as soon as the wheel is mounted.
    mounting.observe(document, { childList: true, subtree: true });
    timeout = setTimeout(() => mounting.disconnect(), 15000);
    schedule();
  }
  window.navigation?.addEventListener('currententrychange', watchHome);
  window.addEventListener('pageshow', watchHome);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) watchHome();
  });

  // Music duplicates slides for infinite scrolling. Identify a recommendation
  // by its text and artwork, never by its position in that rotating list.
  window.liveChangerWheel = choice => {
    const entries = new Map();
    for (const card of document.querySelectorAll('main [class*=WheelItem_root]')) {
      const title = card.querySelector('[class*=WheelItem_title__]')?.textContent.trim();
      if (!title || title.length > 200) continue;
      const cover = card.querySelector('img')?.src || '';
      const path = card.querySelector('a[href]')?.pathname || '';
      const link = path.match(/^\/(artist|album)\/(\d+)\/?$/);
      const button = card.querySelector('button:is([aria-label="Воспроизведение"],[aria-label="Playback"],[aria-label="Play"],[aria-label="Пауза"],[aria-label="Pause"])');
      const target = button || (card.matches('[role=button]') && !card.querySelector('a') ? card : null);
      if (!link && !target) continue;
      const key = `${title}\n${cover.split('/').slice(0, -1).join('/')}`;
      if (choice === key && target && target.getClientRects().length) return target;
      if (!choice && !entries.has(key))
        entries.set(key, {key, title, cover, kind: link?.[1] || 'wave', id: Number(link?.[2]) || 0});
    }
    return choice ? null : [...entries.values()].slice(0, 60);
  };
})();
