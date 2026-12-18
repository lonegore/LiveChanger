import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const link = 'a[href*="/track/"], a[href*="/episode/"]';
const artist = 'a[href*="/artist/"], a[href*="/show/"]';
const id = name => `[data-testid="${name}"]`;
function element(textContent = '', controls = {}) {
  return {
    textContent, controls, clicks: 0,
    querySelectorAll(selector) { return [controls[selector] ?? []].flat(); },
    querySelector(selector) { return this.querySelectorAll(selector)[0]; },
    getAttribute(name) { return this[name]; },
    click() { this.clicks++; },
    closest() { return null; },
    matches() { return false; },
  };
}
function track(title, key) {
  const song = Object.assign(element(title), { pathname: '/track/' + key.repeat(22) });
  const row = element('', { [link]: [element(), song], [artist]: element('Artist') });
  song.closest = () => row;
  return row;
}

const current = track('Current', 'a'), next = track('Next', 'b');
const heart = Object.assign(element(), { 'aria-label': 'Добавить в плейлист «Любимые треки»' });
const toggle = Object.assign(element(), { 'aria-label': 'Pause' });
const play = element(), remove = element();
const seek = Object.assign(element(), { value: 40000, max: 200000 });
const bar = element('', {
  [id('now-playing-widget')]: current, [id('control-button-playpause')]: toggle,
  [id('playback-position')]: element('0:40'), [id('playback-duration')]: element('−2:40'),
  [id('playback-progressbar')]: element('', { 'input[type=range]': seek }),
  [id('control-button-repeat')]: Object.assign(element(), { 'aria-checked': 'mixed' }),
});
current.controls[id('add-button')] = heart;
next.controls[id('play-button')] = play;
next.controls[id('remove-from-queue')] = remove;
const queueRow = '[data-testid=queue-track], [data-testid=queue-item], [data-testid=tracklist-row], [data-encore-id=listRow], [role=listitem], [role=row], [aria-posinset], li';
const panel = element('', { [queueRow]: [current, next] });
const document = element('', { [id('now-playing-bar')]: bar });
document.addEventListener = () => {};
const window = {};
class Media {
  constructor() {
    Object.assign(this, { currentTime: 40.1, duration: 200, readyState: 4, playbackRate: 1, defaultPlaybackRate: 1, preservesPitch: true });
    this.listeners = {};
  }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  emit(type) { this.listeners[type]({ type, target: this }); }
  play() { this.paused = false; this.emit('playing'); }
}
const metadata = { title: 'Current', artist: 'Artist', artwork: [{ src: 'https://i.scdn.co/image/ab67616d00001e029478c87599550dd73bfa7e02' }] };
runInNewContext(readFileSync(new URL('../src/Services/spotify-site.js', import.meta.url), 'utf8'),
  { window, document, HTMLMediaElement: Media, HTMLAudioElement: Media, navigator: { mediaSession: { metadata } },
    getComputedStyle: node => node.style });
const { liveChangerDock: dock, liveChangerQueue: queue } = window;
bar.dataset = { testadtype: 'ad-type-none' };
document.controls[id('login-button')] = element();
toggle.disabled = true;
assert.ok(dock().loginRequired && dock().needsTrack && !dock().playing);
assert.equal(dock('play', 'spotify'), 'login');
assert.equal(queue(true), false);
delete document.controls[id('login-button')];
toggle.disabled = false;
const song = dock();
assert.deepEqual([...song.clock], [40, 200, 1]);
const rate = window.liveChangerRate;
assert.equal(rate(90), null);
rate(0);
const audio = new Media(), other = new Media();
audio.play();
assert.deepEqual([...rate(90)], [40.1, 200, .9]);
assert.equal(audio.preservesPitch, false);
audio.playbackRate = 1;
audio.preservesPitch = true;
audio.emit('ratechange');
assert.equal(audio.playbackRate, .9, 'reset corrected before the next dock poll');
assert.equal(audio.defaultPlaybackRate, .9);
assert.equal(audio.preservesPitch, false);
other.play();
assert.equal(audio.playbackRate, .9, 'starting another stream must not speed up the outgoing one');
assert.equal(other.playbackRate, .9);
other.paused = true;
other.emit('pause');
assert.equal(other.playbackRate, 1);
assert.deepEqual([...dock().clock], [40.1, 200, .9]);
// A hidden browser can stop repainting its slider for several seconds.
audio.currentTime = 48.5;
assert.deepEqual([...dock().clock], [48.5, 200, .9]);
bar.controls[id('playback-duration')].textContent = '';
assert.deepEqual([...dock().clock], [48.5, 200, .9], 'a remounted progress bar must not clear synced lyrics');
bar.controls[id('playback-duration')].textContent = '−2:40';
seek.value = 0;
assert.equal(dock().clock[0], 48.5);
audio.currentTime = 12.6;
assert.equal(dock().clock[0], 12.6, 'a real backward seek still takes effect');
seek.value = 40000;
audio.paused = true;
assert.equal(dock().clock[2], 0);
other.play();
assert.equal(other.playbackRate, .9);
assert.ok(audio.playbackRate === 1 && audio.preservesPitch);
for (const value of [75, 100, 125]) assert.equal(rate(value)[2], value / 100);
bar.dataset.testadtype = 'ad-type-audio';
assert.ok(!dock().speedRejected && other.playbackRate === 1 && other.preservesPitch);
bar.dataset.testadtype = 'ad-type-none';
assert.equal(dock().clock[2], 1.25);
rate(0);
assert.ok(other.playbackRate === 1 && other.defaultPlaybackRate === 1 && other.preservesPitch);
other.emit('ratechange');
assert.equal(other.playbackRate, 1, 'a late event must not re-enable processing');
audio.play();
assert.equal(rate(90)[2], .9);
assert.equal(audio.playbackRate, .9, 'start during a transition must cover both active streams');
other.paused = true;
other.emit('pause');
assert.equal(other.playbackRate, 1);
assert.equal(audio.playbackRate, .9);
audio.paused = true;
audio.emit('pause');
other.play();
rate(0);
Object.defineProperty(other, 'playbackRate', { get: () => 1, set() {} });
assert.equal(rate(90), null);
assert.ok(dock().speedRejected && other.preservesPitch);
rate(0);
other.ended = true;
seek.max = 200821;
assert.deepEqual([...dock().clock], [40, 200.821, 1]);
seek.max = 200000;
assert.equal(song.repeat, 3);
assert.equal(song.cover, metadata.artwork[0].src.replace('1e02', 'b273'));
assert.equal(song.like, 1);
const command = (action, amount) => dock(action, 'spotify', amount, song.title, song.artist, song.identity);
const album = Object.assign(element('Current'), { href: '/album/123?highlight=spotify%3Atrack%3A' + 'a'.repeat(22) });
current.controls[id('context-item-link')] = album;
assert.equal(dock().identity, song.identity);
assert.ok(dock().mix && dock().like === 1);
album.href = '/album/123?highlight=spotify:track:' + 'b'.repeat(22);
assert.equal(command('mix'), 'changed');
assert.equal(command('like', true), 'changed');
delete current.controls[id('context-item-link')];
const shuffle = Object.assign(element(), { 'aria-label': 'Включить случайный порядок', 'aria-checked': 'false' });
bar.controls['button[aria-label]'] = [shuffle];
assert.equal(dock().shuffle, 1);
assert.equal(dock('shuffle', 'spotify'), 'clicked');
assert.equal(shuffle.clicks, 1);
shuffle['aria-checked'] = 'mixed';
assert.equal(dock().shuffle, 2);
shuffle['aria-disabled'] = 'true';
assert.equal(dock().shuffle, 0);
assert.equal(dock('shuffle', 'spotify'), 'unavailable');
assert.equal(shuffle.clicks, 1);
assert.equal(command('play'), 'clicked');
assert.equal(toggle.clicks, 0);
assert.equal(command('pause'), 'clicked');
assert.equal(toggle.clicks, 1);
assert.equal(command('like', true), 'clicked');
assert.equal(heart.clicks, 1);
heart['aria-label'] = 'Add to playlist';
heart['aria-checked'] = 'true';
assert.equal(command('like', false), 'unavailable');
assert.equal(heart.clicks, 1);
delete current.controls[id('add-button')];
current.controls[id('more-button')] = element();
const add = element('Save to your Liked Songs');
assert.equal(dock().needsLike, true);
assert.equal(command('inspectLike'), 'waiting');
document.controls['[role=menuitem]'] = [add];
assert.equal(command('inspectLike'), 'read');
assert.equal(add.clicks, 0);
delete document.controls['[role=menuitem]'];
window.liveChangerFinishStation();
assert.ok(dock().like === 1 && !dock().needsLike);
const likeFromMenu = () => dock('like', 'spotify', true, song.title, song.artist, song.identity, true);
assert.equal(likeFromMenu(), 'waiting');
document.controls['[role=menuitem]'] = [add];
assert.equal(likeFromMenu(), 'clicked');
assert.equal(add.clicks, 1);
delete document.controls['[role=menuitem]'];
window.liveChangerFinishStation();
assert.equal(dock().needsLike, true, 'refresh from the site after editing');
current.controls[id('add-button')] = heart;
bar.dataset.testadtype = 'ad-type-audio';
assert.ok(!dock().seek && !dock().like && !dock().mix);
assert.equal(command('next'), 'unavailable');
bar.dataset.testadtype = 'ad-type-none';
current.controls[link][1].pathname = '/track/' + 'c'.repeat(22);
assert.equal(command('like', true), 'changed');
assert.equal(command('seek', 100), 'changed');
current.controls[link][1].pathname = song.identity;
bar.controls[link] = current.controls[link];
document.querySelector = selector => selector.startsWith('[data-testid=queue-panel]') ? panel : document.querySelectorAll(selector)[0];
const artSelector = 'img, source, [data-src], [style*="/image/"]';
assert.equal(queue(true), null, 'the entire image element can be delayed');
const art = element();
next.controls[artSelector] = art;
assert.equal(queue(true), null, 'allow the thumbnail to mount');
art.srcset = 'placeholder.svg 1x, ' + metadata.artwork[0].src.replace('i.scdn.co', 'image-cdn-ak.spotifycdn.com') + ' 2x';
const rows = queue(true);
assert.equal(rows.length, 1);
assert.equal(rows[0].title, 'Next');
assert.equal(rows[0].cover, song.cover);
art.srcset = '';
art['data-src'] = metadata.artwork[0].src.replace('1e02', '4851');
assert.equal(queue(true)[0].cover, song.cover);
art['data-src'] = '';
// Spotify optimizes Encore list thumbnails to WebP even when the main cover is JPEG.
for (const size of ['11eb', '90d5', 'e1a3', 'ab87', 'aa54', '75a0']) {
  art.currentSrc = metadata.artwork[0].src.replace('1e02', size);
  assert.equal(queue(true)[0].cover, song.cover, `album identity for ${size}`);
}
art.currentSrc = '';
art.style = `background-image:url("${metadata.artwork[0].src}")`;
assert.equal(queue(true)[0].cover, song.cover);
art.style = `background-image:url("${metadata.artwork[0].src.replace('i.scdn.co', 'i.scdn.co.invalid')}")`;
for (let i = 0; i < 5; i++) assert.equal(queue(true), null);
assert.equal(queue(true)[0].cover, null);
const edit = { index: 0, expected: rows[0], action: 'remove' };
next.controls[link][1].pathname = '/track/' + 'd'.repeat(22);
assert.equal(queue(true, false, edit), false);
assert.equal(remove.clicks, 0);
next.controls[link][1].pathname = rows[0].identity;
assert.equal(queue(true, false, edit), null);
assert.equal(queue(true, false, edit), null);
assert.equal(remove.clicks, 1);
panel.controls[queueRow].pop();
assert.equal(queue(true, false, edit).length, 0);
assert.equal(queue(false), true);

// The sidebar renders independent, sometimes delayed groups of plain Encore rows.
const now = Object.assign(element('', { [queueRow]: [current] }), { 'aria-label': 'Сейчас играет', 'aria-rowcount': 1 });
current.closest = selector => selector === '[aria-rowcount]' ? now : null;
const upcoming = Object.assign(element('', { [queueRow]: [] }), { 'aria-label': 'Далее из: Test', 'aria-rowcount': 77 });
panel.controls['[aria-rowcount]'] = [now, upcoming];
const groupRows = upcoming.controls[queueRow];
function addPlainRow(title) {
  const root = element('', {
    '[data-encore-id=listRowTitle], [id^="listrow-title-"], [data-testid=track-name]': element(title),
    '[data-encore-id=listRowSubtitle], [id^="listrow-subtitle-"], [data-testid=track-artist]': element('Клип · Artist'),
  });
  root.closest = selector => selector === '[aria-rowcount]' ? upcoming : null;
  root.matches = selector => selector === '[data-encore-id=listRow]';
  groupRows.push(root);
}
addPlainRow('Current');
assert.equal(queue(true), null);
for (let i = 2; i <= 77; i++) addPlainRow('Title ' + i);
assert.equal(queue(true), null);
for (const row of groupRows)
  row.controls[artSelector] = { src: metadata.artwork[0].src.replace('1e02', '90d5') };
const full = queue(true);
assert.equal(full.length, 77);
assert.ok(full.every(row => row.cover === song.cover));
assert.equal(full[0].title, 'Current', 'a repeat in the next group should not be dropped');
assert.ok(full.at(-1).play && full.at(-1).title === 'Title 77' && full.at(-1).artist === 'Artist');
assert.equal(queue(false), true);

const cinema = element();
const lines = ['One', 'Two'].map((value, i) => Object.assign(element(value + ' Translation'), {
  firstElementChild: { matches: selector => selector === 'div', textContent: value },
  className: 'row-' + i, style: { viewTimelineName: i ? '--scroll-to-viewport-button-anim' : 'none' },
}));
cinema.querySelectorAll = () => lines;
const query = document.querySelector;
document.querySelector = selector => selector.startsWith('[data-testid=lyrics-view]') ? cinema : query(selector);
const live = window.liveChangerLyrics;
const original = live(101, song);
assert.deepEqual([...original.rows], ['One', 'Two']);
assert.equal(original.active, 1);
lines[0].style.viewTimelineName = '--scroll-to-viewport-button-anim';
lines[1].style.viewTimelineName = 'none';
assert.equal(live(101, song).active, 0);
assert.equal(live(101, song).status, 'following');
live(0);
// Exercise the actual player frame at a word boundary. The slider can lag
// behind the frame already painted; an intentional seek must still win.
const desktop = readFileSync(new URL('../src/UI/desktop.js', import.meta.url), 'utf8');
const frame = desktop.slice(desktop.indexOf('  function setPosition(media)'), desktop.indexOf('  function playerMusic('));
const playlist = { position: 0, at: 0, pace: 0 };
const media = { service: 'spotify', lyricsKey: 123, duration: 200, pace: .9, position: 40 };
let heard, ms = 0;
const context = {
  state: { media, audio: { directMusic: true } }, performance: { now: () => ms }, playlist,
  positionLabel: '', pendingSeek: null, lyrics: { follow(value) { heard = value; } },
  timecode: () => '', seekSlider: { dragging: false, follow() {} },
};
runInNewContext(frame, context);
context.setPosition(media);
context.desktopFrame(500);
assert.equal(heard, 40.45);
ms = 510;
media.position = 40.1;
context.setPosition(media);
context.desktopFrame(ms);
assert.equal(heard, 40.45);
context.pendingSeek = { position: 40.2, until: 900 };
media.position = 40.2;
context.setPosition(media);
context.desktopFrame(ms);
assert.equal(heard, 40.2);
media.position = 10;
context.setPosition(media);
context.desktopFrame(ms);
assert.equal(heard, 10);
console.log('Spotify controls, track identity, protected actions and queue edits passed.');
