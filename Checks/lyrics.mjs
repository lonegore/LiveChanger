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
console.log('Lyrics: offsets, repeated timestamps, instrumental gaps and untimed text passed.');

// Music may reuse the fullscreen panel for the next track before its
// previous lines are removed. Exercise the real reader with a retained row.
const reader = readFileSync(new URL('../src/Services/music-rate.js', import.meta.url), 'utf8');
const window = {};
const metadata = { title: 'First' };
const row = { textContent: 'First song', isConnected: true };
const root = {
  get textContent() { return row.textContent; },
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
runInNewContext(reader, {
  window, top: window, document, navigator: { mediaSession: { metadata } },
  location: { origin: 'https://music.yandex.ru', pathname: '/' },
  AudioContext: class {}, performance: { now: () => now }, clearTimeout, setTimeout,
});
const read = serial => window.liveChangerLyrics(serial, { title: metadata.title, duration: 180 });
assert.equal(read(1).rows[0], 'First song');
window.liveChangerLyrics(1);
metadata.title = 'Instrumental';
assert.equal(read(2), null);
now += 2500;
assert.equal(read(2).status, 'missing');
metadata.title = 'Third';
row.textContent = 'New lyrics';
assert.equal(read(3).rows[0], 'New lyrics');
now += 12000;
assert.equal(read(3).status, 'following');
console.log('Lyrics: retained panel, unavailable track and recovery passed.');
