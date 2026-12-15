// Read the Music site's rendered collection, independently of the audio player.
// The list is virtualized: keep rows as they appear, stop one item past the page.
(() => {
  if (window !== top || !['https://music.yandex.ru', 'https://music.yandex.com'].includes(location.origin)) return;
  const playlist = /^\/(?:playlists\/[\w.-]+|users\/[^/]+\/playlists\/\d+)\/?$/;
  const album = /^\/album\/\d+\/?$/;
  const favorite = /^(мне нравится|мои лайки|my favorites|my favourites|liked songs|liked tracks|i like)(?:\s|$)/i;
  const text = node => node?.textContent?.trim().slice(0, 240) || '';
  const links = node => [...node.querySelectorAll('a[href]')].filter(a => a.origin === location.origin);
  const entries = new Map();
  const liked = [];
  function heart(root) {
    for (const button of root?.querySelectorAll('button') || []) {
      const icon = button.querySelector('use')?.href?.baseVal.split('#').pop()?.split('_')[0];
      if (!/^like(d)?(Variant)?$/.test(icon) || !button.getClientRects().length ||
          button.disabled || button.getAttribute('aria-disabled') === 'true' || button.getAttribute('aria-busy') === 'true') continue;
      return { button, liked: icon.startsWith('liked') || button.getAttribute('aria-pressed') === 'true' };
    }
  }
  // Only the requested header owns this rating. Never click a heart on a
  // track row, player or recommendation when the header is still loading.
  let clicked = false;
  window.liveChangerLike = (id, desired, isAlbum) => {
    const path = location.pathname.replace(/\/$/, '');
    if (isAlbum ? path !== `/album/${id}` : !path.endsWith(`/track/${id}`)) return null;
    const item = heart(document.querySelector(isAlbum
      ? 'main [class*=CommonAlbumPage_header] [class*=CommonPageHeader_controls]'
      : 'header[class*=TrackModal_header] [class*=TrackModalControls]'));
    if (!item) return null;
    if (desired == null || item.liked === desired) return item.liked;
    if (!clicked) {
      clicked = true;
      item.button.click();
    }
    return null;
  };
  let opening = false, browseAt = 0, stableSince = 0, lastSize = 0;
  function isFavorite(a) {
    if (!playlist.test(a.pathname) && !/^\/collection\/(?:likes|liked-tracks|favorites)$/.test(a.pathname)) return false;
    return [text(a), a.title, a.getAttribute('aria-label'), a.querySelector('img')?.alt, text(a.querySelector('[class*=title]'))]
        .some(value => favorite.test(value?.replace(/^(playlist|плейлист)[: ]+/i, '').trim()));
  }
  function card(a) {
    const root = a.closest('article,[class*=Card_root],[class*=CardContainer_root],[role=listitem],li') || a.parentElement;
    const title = text(a) || a.title || a.getAttribute('aria-label') || a.querySelector('img')?.alt;
    if (!title) return;
    const picture = root?.querySelector('img')?.src;
    const cover = picture?.match(/^https:\/\/(?:avatars\.yandex\.net|music-avatars\.music\.yandex\.net)\/get-music-content\/([\w./-]+)\/[^/]+$/)?.[1];
    const old = entries.get(a.pathname);
    entries.set(a.pathname, {
      path: a.pathname, title: (text(a) || old?.title || title).trim().slice(0, 240),
      cover: cover || old?.cover,
    });
  }
  window.liveChangerLibrary = (source, page, size) => {
    const main = document.querySelector('main');
    const path = location.pathname.replace(/\/$/, '');
    if (!main) return null;
    if (!path && main.querySelector('[class*=VibePage]')) return { status: 'login' };
    const cards = source === 'playlists' || source === 'albums';
    if (source === 'likes' && ['/collection', '/collection/playlists'].includes(path)) {
      if (opening) return null;
      const link = links(document).find(isFavorite);
      if (link) {
        opening = true;
        link.click();
      } else if (path === '/collection') {
        // The navigation links appear before the collection's cards.
        if (!browseAt) browseAt = performance.now() + 850;
        const browse = main.querySelector('a[href="/collection/playlists"]');
        if (browse && performance.now() > browseAt) {
          browse.click();
          browseAt = Infinity;
        }
      }
      return null;
    }
    if (cards && path !== `/collection/${source}`) return null;
    if (!cards && !playlist.test(path) && !album.test(path) && !/^\/collection\/(?:likes|liked-tracks|favorites)$/.test(path))
      return null;
    let first;
    for (const link of links(main)) {
      if (cards) {
        if (!(source === 'albums' ? album : playlist).test(link.pathname)) continue;
        card(link);
      } else {
        const id = Number(link.pathname.match(/\/track\/(\d+)\/?$/)?.[1]);
        const row = link.closest('[class*=CommonTrack_root], [data-index]');
        if (!id || !row) continue;
        if (source === 'likes') {
          if (!entries.has(id)) liked.push({ id });
          entries.set(id, true);
        } else entries.set(id, { id, liked: heart(row)?.liked });
      }
      first ??= link;
    }
    if (!entries.size) {
      if (main.querySelector('[class*=EmptyState],[class*=EmptyBlock],[class*=_empty__]')) return { status: 'empty' };
      return null;
    }
    const end = (page + 1) * size;
    if (entries.size <= end) {
      let box = first;
      while (box && box !== main && !(box.scrollHeight > box.clientHeight + 1 &&
        /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
      if (box && box.scrollTop + box.clientHeight + 2 < box.scrollHeight) {
        box.scrollTop += Math.max(50, Math.floor(box.clientHeight * 0.78));
        stableSince = 0;
        return null;
      }
      if (!stableSince || lastSize !== entries.size) {
        lastSize = entries.size;
        stableSince = performance.now();
      }
      if (performance.now() - stableSince < 850) return null;
    }
    const rows = source === 'likes' ? liked : [...entries.values()];
    return { status: 'ok', more: entries.size > end, rows: rows.slice(end - size, end) };
  };
})();
