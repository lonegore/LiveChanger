// Music duplicates slides for infinite scrolling. Identify a recommendation
// by its text and artwork, never by its position in that rotating list.
(() => {
  if (window !== top || !['https://music.yandex.ru', 'https://music.yandex.com'].includes(location.origin)) return;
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
