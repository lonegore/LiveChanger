import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../src/UI/lyrics.js', import.meta.url), 'utf8');
const parse = runInNewContext(`${script}\ntimedLyrics`);
const lines = parse([
  '[ar:Artist]',
  '[00:01.20][01:02.345]Chorus',
  '[00:15.5]',
  '[00:21]Куплет',
  '[offset:+100]',
].join('\r\n'));
assert.deepEqual(Array.from(lines, line => [Math.round(line.time * 1000), line.text]), [
  [1100, 'Chorus'], [15400, ''], [20900, 'Куплет'], [62245, 'Chorus'],
]);
assert.equal(parse('[offset:-500]\n[00:00.00]Start')[0].time, .5);
assert.equal(parse('Plain lyrics\n[00:60]Invalid time\n[00:12.45]').length, 0);
const enhanced = parse('[offset:100]\n[00:01.00]<00:01.20>До <00:02.30>встречи\n[00:03.10]Пока');
assert.equal(enhanced[0].text, 'До встречи');
assert.deepEqual(Array.from(enhanced[0].words, w => [w.to, w.start, w.end]), [[2,1100,2200],[10,2200,3000]]);
assert.equal(parse('[00:10]<00:10>Последнее <00:11>слово', 12)[0].words.at(-1).end, 12000);
assert.equal(parse('[00:01]A\n'.repeat(2001)).length, 0);
const light = {};
const sweep = runInNewContext(`${script}\nlyricSweep`, {
  reduceMotion: {matches:false}, getComputedStyle: () => ({fontSize:'20px', getPropertyValue: () => '.8'}),
  document: {createRange: () => ({
    setStart(node, i) { this.i = i; }, setEnd() {},
    getClientRects() {
      const top = this.i < 4 ? 0 : 24;
      return [{left:this.i === 2 ? 40 : 10, width:20, top, bottom:top + 20}];
    },
  })},
})({
  dataset:{}, querySelector:() => null, getBoundingClientRect:() => ({left:0,top:0,height:48}),
  style:{setProperty:(name, value) => { light[name] = parseFloat(value); }},
}, parse('[00:00]<00:00>A <00:01>B <00:02>C<00:03>')[0]);
sweep(500);
assert.equal(light['--sung-height'], 22);
sweep(999);
const before = light['--sung'];
sweep(1000);
assert.ok(Math.abs(light['--sung'] - before) < .1, 'No jump across a space');
sweep(2100);
assert.equal(light['--sung-top'], 22);
sweep(0);
assert.equal(light['--sung-top'], 0);
assert.ok(light['--sung'] < 10, 'The fade starts before the first letter');

const glass = readFileSync(new URL('../src/UI/liquid-glass.js', import.meta.url), 'utf8');
const Beads = runInNewContext(glass.slice(glass.indexOf('// src/beads.js'), glass.indexOf('// src/voice.js')) + '\nBeads');
function reform(speed, fps) {
  const beads = new Beads([{ x: 100, y: 100, r: 5, next: [] }], 45,
    { x: 0, y: 0, w: 200, h: 200 }, { lyricReturnDelay: 2, lyricReturnSpeed: speed });
  beads.burst(90, 100, 30, 95);
  const [b] = beads.list;
  for (let frame = 0; frame < 2 * fps; frame++) beads.step(1 / fps);
  assert.ok(b.call < 1e-8 && b.out, 'Speed does not shorten the wait');
  const scatter = b.x;
  let frames = 0;
  while (beads.step(1 / fps)) {
    assert.ok(++frames < fps * 5, 'The animation should stop once the letter reforms');
    if (!b.out) assert.ok(b.m > -.01, 'The glyph should settle without bouncing');
  }
  assert.ok(b.still && b.x === b.hx && b.y === b.hy && !b.m);
  return { scatter, frames };
}
for (const fps of [15, 60, 144]) {
  const [slow, normal, fast] = [40, 80, 160].map(speed => reform(speed, fps));
  assert.ok(slow.scatter === normal.scatter && normal.scatter === fast.scatter);
  assert.ok(slow.frames > normal.frames && normal.frames > fast.frames);
}
console.log('Lyrics: offsets, repeated timestamps, instrumental gaps and untimed text passed.');

const preview = runInNewContext(`${script}\npreviewLyricRow`);
const anchor = { position: 60, row: 10 };
assert.deepEqual([0, 30, 60, 120, 180].map(t => preview(t, 180, 40, anchor)), [0, 5, 10, 25, 39]);
assert.equal(preview(45, 180, 40, { position: 0, row: -1 }), 10);
assert.equal(preview(180, 180, 1, { position: 180, row: 0 }), 0);

// Music may reuse the fullscreen panel for the next track before its
// previous lines are removed. Exercise the real reader with a retained row.
const reader = readFileSync(new URL('../src/Services/music-rate.js', import.meta.url), 'utf8');
const window = {};
const metadata = { title: 'First' };
let clicks = 0, countdown = 3;
const row = { textContent: 'First song', isConnected: true, click() { clicks++; } };
const root = {
  get textContent() { return countdown + row.textContent; },
  contains: node => node === row,
  className: 'SyncLyricsScroller_root_withVisibleScrolledLyrics',
  closest: () => null, getClientRects: () => [{}],
  querySelector: () => null, querySelectorAll: () => [row],
};
const scroller = selector => selector.includes('SyncLyricsScroller_root');
const document = {
  addEventListener() {},
  querySelector: selector => scroller(selector) ? root : null,
  querySelectorAll: selector => scroller(selector) ? [root] : [],
};
let now = 0;
const frames = [];
runInNewContext(reader, {
  window, top: window, document, navigator: { mediaSession: { metadata } },
  location: { origin: 'https://music.yandex.ru', pathname: '/' },
  innerWidth: 1024, innerHeight: 600, devicePixelRatio: 1, requestAnimationFrame: fn => frames.push(fn),
  AudioContext: class {}, performance: { now: () => now }, clearTimeout, setTimeout,
});
const read = serial => window.liveChangerLyrics(serial, { title: metadata.title, duration: 180 });
assert.equal(read(1).rows[0], 'First song');
countdown--;
assert.equal(window.liveChangerSeekLyric(1, 0, 0), true);
assert.equal(clicks, 1);
metadata.title = 'Instrumental';
assert.equal(window.liveChangerSeekLyric(1, 0, 0), false);
window.liveChangerLyrics(1);
countdown--;
assert.equal(read(2), null);
now += 2500;
assert.equal(read(2).status, 'missing');
metadata.title = 'Third';
row.textContent = 'New lyrics';
assert.equal(read(3).rows[0], 'New lyrics');
now += 12000;
assert.equal(read(3).status, 'following');
assert.equal(window.liveChangerSeekLyric(1, 0, 0), false);
row.textContent = 'Changed while seeking';
assert.equal(window.liveChangerSeekLyric(3, 0, 0), false);
assert.equal(clicks, 1);
console.log('Lyrics: retained panel, unavailable track and recovery passed.');

// The public player has no test IDs. Opening its queue from lyrics must
// target playQueue, never a transport button, and restore the lyrics once.
const actions = [];
const control = icon => ({
  getAttribute: () => null,
  querySelector: selector => selector === 'use' ? { href: { baseVal: `#${icon}_xs` } } : null,
  click() { actions.push(icon); },
});
const buttons = ['previous', 'play', 'next', 'playQueue', 'volume'].map(control);
const lyricsControl = control('syncLyrics');
const panel = {
  querySelector: selector => selector.includes('syncLyricsButton') ? lyricsControl : null,
  querySelectorAll: selector => selector === 'button' ? buttons : [],
};
document.querySelector = selector => selector.includes('FullscreenPlayerDesktop_root') ? panel : null;
document.querySelectorAll = selector => scroller(selector) && !actions.length ? [root] : [];
assert.equal(window.liveChangerQueue(true), null);
assert.equal(window.liveChangerQueue(false), false);
lyricsControl.ariaPressed = 'true';
window.liveChangerQueue(false);
assert.deepEqual(actions, ['playQueue', 'syncLyrics']);
console.log('Queue: public player icons and lyrics restoration passed.');

// A refreshed site list may no longer be the list shown in the popup.
// Each edit must match its original track, and only one control may fire.
const queued = ['play', 'liked', 'bucket'].map(icon => ({
  ...control(icon), dataset: {}, matches: () => false,
}));
const link = { textContent: 'Next', pathname: '/album/902/track/27' };
const track = {
  closest: () => null,
  querySelector: selector => selector.includes('/track/') ? link : null,
  querySelectorAll: selector => selector === 'button' ? queued : [],
};
let tracks = [track];
const block = { closest: () => null, querySelectorAll: () => tracks };
panel.querySelector = selector => selector.includes('PLAY_QUEUE_AFTER') ? block : null;
const queue = edit => window.liveChangerQueue(true, false, edit);
assert.equal(queue(), null);
now += 300;
const [expected] = queue();
assert.equal(expected.like, 2);
const edit = { index: 0, expected };
link.pathname = '/track/28';
assert.equal(queue({ ...edit, action: 'remove' }), false);
assert.equal(actions.length, 2);
link.pathname = '/track/27';
assert.deepEqual(Array.from(queue({ ...edit, action: 'play' })), []);
window.liveChangerQueue(false);
const unlike = { ...edit, action: 'like', liked: false };
assert.equal(queue(unlike), null);
queued[1] = { ...control('like'), dataset: {}, matches: () => false };
now += 200;
assert.equal(queue(unlike)[0].like, 1);
window.liveChangerQueue(false);
const remove = { ...edit, action: 'remove' };
assert.equal(queue(remove), null);
now += 200;
assert.equal(queue(remove), null);
tracks = [];
assert.equal(queue(remove).length, 0);
window.liveChangerQueue(false);
assert.deepEqual(actions.slice(2), ['play', 'liked', 'bucket']);
console.log('Queue: stale selection rejected, play, unlike and removal each fired once.');

// Reveal My Vibe only after our lyrics player has finished closing.
let expanded = false, linesVisible = true, closes = 0;
const expand = { ...control('syncLyrics'), className: '', closest: () => null,
  getClientRects: () => [{}], click() { expanded = true; } };
const bar = { querySelectorAll: () => [expand] };
const modal = {
  get isConnected() { return expanded; },
  getClientRects: () => [{}],
  querySelector: selector => selector.includes('closeButton') ? { ...control('arrowDown'), click() { closes++; } } : null,
  querySelectorAll: () => [],
};
document.querySelector = selector => selector.includes('VibePlayerBar_root') ? bar :
  expanded && selector.includes('FullscreenPlayerDesktop_root') ? modal : null;
document.querySelectorAll = selector => scroller(selector) && expanded && linesVisible ? [root] : [];
const prepare = id => window.liveChangerPrepareFrame(id, 1024, 600);
const paint = () => { for (let i = 0; i < 3; i++) frames.shift()(); };
assert.equal(read(4).status, 'open');
assert.equal(read(4).rows[0], row.textContent);
prepare(1);
paint();
assert.equal(prepare(1), false);
assert.equal(closes, 1);
expanded = false;
paint();
assert.equal(prepare(1), true);
assert.equal(read(4).status, 'open');
assert.equal(read(4).rows[0], row.textContent);
window.liveChangerLyrics(4, null, true);
metadata.title = 'Without lyrics';
linesVisible = false;
prepare(2);
paint();
assert.equal(prepare(2), false);
assert.equal(closes, 2);
expanded = false;
paint();
assert.equal(prepare(2), true);
expanded = true;
linesVisible = true;
metadata.title = 'Manual player';
row.textContent = 'Manual lyrics';
assert.equal(read(5).rows[0], row.textContent);
prepare(3);
paint();
assert.equal(prepare(3), true);
assert.equal(closes, 2);
console.log('Services: restored My Vibe with and without lyrics, resumed tracking and retained manual fullscreen.');

// My Vibe may expose modes ONLY in the player menu, with no test IDs.
// Model its asynchronous updates and ensure a retry never toggles twice.
let popup = false, shuffles = 0;
const modeControl = icon => ({
  ...control(icon), dataset: {}, isConnected: true, closest: () => null,
  classList: { contains: () => false }, className: '', getClientRects: () => [{}],
});
const more = { ...modeControl('more'), click() { popup = !popup; } };
const mix = { ...modeControl('shuffle'), click() { shuffles++; } };
const loop = modeControl('repeat_one');
const player = {
  matches: () => true, querySelector: () => null,
  querySelectorAll: selector => selector === 'button' ? [more] : [],
};
document.querySelector = selector => selector.includes('VibePlayerBar_root') ? player : null;
document.querySelectorAll = selector => popup && selector.includes('menuitem') ? [mix, loop] : [];
const dock = window.liveChangerDock;
const { key, needsModes } = dock();
assert.equal(needsModes, true);
assert.equal(dock('modes', key), 'waiting');
assert.equal(dock('modes', key), 'clicked');
window.liveChangerFinishModes();
assert.equal(popup, false);
assert.deepEqual([dock().shuffle, dock().repeat], [1, 3]);
assert.equal(dock('shuffle', key), 'waiting');
assert.equal(dock('shuffle', key), 'waiting');
assert.equal(dock('shuffle', key), 'waiting');
mix.className = 'VibeContextMenu_item_active__test';
assert.equal(dock('shuffle', key), 'clicked');
window.liveChangerFinishModes();
assert.equal(shuffles, 1);
assert.equal(dock().shuffle, 2);
metadata.title = 'Next track';
assert.equal(dock('shuffle', key), 'changed');
assert.equal(popup, false);
assert.equal(dock().needsModes, true);
console.log('My Vibe: hidden shuffle/repeat, delayed state, menu cleanup and stale command rejection passed.');

// A restored Wave has a duplicated marquee, but no track link or audio element yet.
const credit = { textContent: 'Artist —' };
const line = { textContent: 'Artist — Title (Live)', querySelector: () => credit };
const marquee = { textContent: line.textContent.repeat(2), querySelector: () => line };
const slider = { ...modeControl(''), min: '0', max: '266', valueAsNumber: 37 };
let plays = 0;
const wavePlay = {
  ...modeControl(''), getAttribute: name => name === 'aria-label' ? (plays ? 'Пауза' : 'Воспроизведение') : null,
  click() { plays++; },
};
player.querySelector = selector => selector.includes('VIBE_PLAYERBAR_TRACK_NAME') ? marquee :
  selector.includes('VibePlayerbarMeta_slider') ? slider : null;
document.querySelectorAll = selector => selector.includes('VibePlayerControls_root') ? [wavePlay] : [];
const restored = dock();
assert.deepEqual([restored.title, restored.artist, restored.playing, restored.toggle], ['Title (Live)', 'Artist', false, true]);
assert.deepEqual(Array.from(restored.clock), [37, 266, 0]);
assert.equal(plays, 0);
assert.equal(dock('play', key), 'changed');
assert.equal(dock('play', restored.key), 'clicked');
assert.equal(dock().playing, true);
assert.equal(dock('play', restored.key), 'clicked');
assert.equal(plays, 1);
console.log('My Vibe: restored paused credits, clock and single Play without a Windows session passed.');

// A hidden WebView can still report the last decoded image after the credits change.
const artworkBase = 'https://music-avatars.music.yandex.net/get-music-content/';
const album = {
  currentSrc: artworkBase + '1/previous/100x100',
  dataset: { srcset: ` ${artworkBase}2/current/100x100 1x, ${artworkBase}2/current/200x200 2x` },
  querySelectorAll: () => [],
};
document.querySelector = selector => selector.includes('VibePlayerBar_root') ? player :
  selector.includes('VibePage_albumCover') ? album : null;
metadata.artwork = [{ src: album.currentSrc }];
const lazy = dock();
assert.deepEqual([lazy.cover, lazy.artworkTitle, lazy.artworkArtist], ['2/current', 'Title (Live)', 'Artist']);
delete album.dataset.srcset;
album.src = artworkBase + '3/current/100x100';
assert.equal(dock().cover, '3/current');
album.dataset.src = 'https://example.org/get-music-content/4/invalid/100x100';
assert.equal(dock().cover, '3/current');
console.log('My Vibe: updated artwork before the hidden image is decoded passed.');

// The version label can be a separate span, with no space before it in textContent.
credit.textContent = 'Mistry, Yandere —';
line.textContent = `${credit.textContent} Kawaii Dancing GirlYandere Remix`;
metadata.title = 'Kawaii Dancing Girl';
metadata.artist = 'Mistry, Yandere';
metadata.artwork = [{ src: artworkBase + '4716681/6bc243ef.a.14557436-1/100x100' }];
document.querySelector = selector => selector.includes('VibePlayerBar_root') ? player : null;
const remix = dock();
assert.deepEqual([remix.cover, remix.artworkTitle, remix.artworkArtist],
  ['4716681/6bc243ef.a.14557436-1', metadata.title, metadata.artist]);
for (const version of ['prod. by The Producer', 'feat. Guest', 'Live', 'Radio Edit', 'Версия для кино']) {
  line.textContent = `${credit.textContent} ${metadata.title} (${version})`;
  assert.deepEqual([dock().cover, dock().artworkTitle], [remix.cover, metadata.title]);
}
line.textContent = `${credit.textContent} Kawaii Dancing GirlYandere Remix`;
metadata.artist = 'Other';
assert.equal(dock().cover, undefined);
metadata.artist = 'Mistry, Yandere';
metadata.artwork = [];
document.querySelector = selector => selector.includes('VibePlayerBar_root') ? player :
  selector.includes('VibePage_albumCover') ? album : null;
// Without Media Session artwork, keep the full title for catalog verification.
assert.deepEqual([dock().cover, dock().artworkTitle], ['3/current', 'Kawaii Dancing GirlYandere Remix']);
metadata.artist = 'Other';
assert.equal(dock().artworkTitle, 'Kawaii Dancing GirlYandere Remix');
metadata.artist = 'Mistry, Yandere';
line.textContent = `${credit.textContent} Kawaii Dancing Girl (Live)`;
assert.equal(dock().artworkTitle, 'Kawaii Dancing Girl (Live)');
// The ordinary player bar on the album page exposes a track link and lazy thumbnail.
const trackLink = { textContent: 'Kawaii Dancing Girl (Yandere Remix)', pathname: '/album/14557436/track/79849172' };
const albumBar = {
  matches: () => false,
  querySelector: selector => selector.includes('/track/') ? trackLink : null,
  querySelectorAll: selector => selector.includes('/artist/') ?
    [{ pathname: '/artist/1', textContent: 'Mistry' }, { pathname: '/artist/2', textContent: 'Yandere' }] :
    selector === 'img,source' ? [album] : [],
};
document.querySelector = selector => selector === 'section[class*=PlayerBar]' ? albumBar : null;
const linked = dock();
assert.deepEqual([linked.trackId, linked.title, linked.artworkTitle, linked.cover],
  [79849172, trackLink.textContent, trackLink.textContent, '3/current']);
console.log('Yandex: hidden remix artwork, mismatched credits and album player passed.');
