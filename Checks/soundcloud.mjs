import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../src/Services/soundcloud-site.js', import.meta.url), 'utf8');
const audio = { currentTime: 59.990204, duration: 111.84, playbackRate: .9, paused: false, seekable: [] };
const window = { liveChangerRate: () => [audio.currentTime, audio.duration, audio.playbackRate] };
const document = { addEventListener() {}, querySelector: () => null };
const navigator = {};
runInNewContext(`${script}\nconnectSoundCloudSite(() => audio)`, {
  audio, window, navigator, document, MutationObserver: class {},
});

function refill(...ranges) {
  audio.buffered = { length: ranges.length, start: i => ranges[i][0], end: i => ranges[i][1] };
  return window.liveChangerDock().needsBuffer;
}

// A later range cached by an earlier seek cannot fill a gap at the playhead.
assert.equal(refill([40, 60], [90, audio.duration]), true);
assert.equal(refill([75, audio.duration]), true);
assert.equal(refill(), true);
assert.equal(refill([40, 64]), false);
audio.playbackRate = 1.25;
assert.equal(refill([40, 64]), true);
audio.paused = true;
assert.equal(refill([40, 60]), false);
audio.paused = false;
audio.currentTime = 110;
assert.equal(refill([90, 111.83]), false);
audio.ended = true;
assert.equal(refill(), false);
console.log('SoundCloud: stalled segment, gaps, speed, pause and natural ending passed.');

// Model a signed-in player and an asynchronously updated like in its queue.
const metadata = { title: 'Current', artist: 'Artist' };
navigator.mediaSession = { metadata };
const badge = { pathname: '/artist/current', title: metadata.title };
const heart = () => ({
  clicks: 0, selected: false, classList: { contains: () => false },
  getAttribute(name) { return name === 'aria-pressed' ? String(this.selected) : null; },
  click() { this.clicks++; },
});
const current = heart(), next = heart();
const link = { pathname: '/artist/next', textContent: 'Next' };
const row = active => ({
  classList: { contains: name => active && name === 'm-active' },
  getBoundingClientRect: () => ({ top: active ? 0 : 50 }),
  querySelector: selector => ({
    '.queueItemView__title a': active ? badge : link,
    '.queueItemView__username': { textContent: 'Artist' },
    '.queueItemView__like': next,
  })[selector],
});
let guest = false;
const panel = {
  classList: { contains: name => name === 'm-visible' },
  querySelectorAll: () => [row(false), row(true)], querySelector: () => null,
};
document.querySelector = selector => ({
  '.header .loginButton': guest, '.playbackSoundBadge__titleLink': badge,
  '.playbackSoundBadge__like': current, '.playControls__queue .queue': panel,
})[selector];
const dock = window.liveChangerDock, queue = window.liveChangerQueue;
const like = (liked, title = metadata.title) => dock('like', 'soundcloud', liked, title, metadata.artist);
assert.equal(like(true, 'Old track'), 'changed');
assert.equal(like(true), 'clicked');
current.selected = true;
assert.equal(dock().like, 2);
assert.equal(like(true), 'clicked');
assert.equal(current.clicks, 1);
assert.equal(like(false), 'clicked');
assert.equal(current.clicks, 2);
const expected = queue(true).rows[0];
const edit = { expected, index: 0, action: 'like', liked: true };
assert.equal(queue(true, false, edit), null);
assert.equal(queue(true, false, edit), null);
assert.equal(next.clicks, 1);
next.selected = true;
assert.equal(queue(true, false, edit).rows[0].like, 2);
queue(false);
edit.liked = false;
link.pathname = '/other/next';
assert.equal(queue(true, false, edit), false);
link.pathname = expected.identity;
guest = true;
assert.equal(queue(true, false, edit), false);
assert.equal(like(false), 'unavailable');
assert.deepEqual([current.clicks, next.clicks], [2, 1]);
console.log('SoundCloud: player and queue likes, delayed confirmation, stale targets and guest mode passed.');

// A restored selection is playable before the page creates its audio element.
const controls = [];
const toggle = {
  classList: { contains: name => name === 'playing' && controls.includes('click') },
  dispatchEvent(event) { controls.push(event.type); },
  click() { controls.push('click'); },
};
const bar = {
  '.playbackSoundBadge__titleLink': badge, '.playbackSoundBadge__lightLink': { title: 'Artist' },
  '.playbackTimeline__progressWrapper': { ariaValueNow: '28', ariaValueMax: '235' },
  '.playbackSoundBadge__avatar [style]': { style: { backgroundImage: 'url("https://i1.sndcdn.com/artworks-123-t50x50.jpg")' } },
};
document.querySelector = selector => selector.startsWith('.playControls .playControl,') ? toggle : bar[selector];
runInNewContext(`${script}\nconnectSoundCloudSite(() => null)`, {
  window, navigator: {}, document, location: { pathname: '/discover' },
  MutationObserver: class {}, MouseEvent: class { constructor(type) { this.type = type; } },
});
const restored = window.liveChangerDock();
assert.equal(restored.title, 'Current');
assert.equal(restored.artist, 'Artist');
assert.deepEqual([...restored.clock], [28, 235, 0]);
assert.equal(restored.cover, 'https://i1.sndcdn.com/artworks-123-t500x500.jpg');
const play = () => window.liveChangerDock('play', restored.key, 0, restored.title, restored.artist, restored.identity);
badge.pathname = '/other/current';
assert.equal(play(), 'changed');
assert.deepEqual(controls, []);
badge.pathname = restored.identity;
const prompt = '.auth-modal:not(.invisible)';
bar[prompt] = {};
assert.equal(play(), 'login');
assert.deepEqual(controls, []);
delete bar[prompt];
assert.equal(play(), 'clicked');
assert.equal(play(), 'clicked');
assert.deepEqual(controls, ['mousedown', 'mouseup', 'click']);
delete bar['.playbackSoundBadge__titleLink'];
toggle.disabled = true;
assert.equal(window.liveChangerDock().toggle, false);
assert.equal(window.liveChangerDock().needsTrack, true);
assert.equal(play(), 'changed');
console.log('SoundCloud: restored title, timeline and artwork, stale identity and single Play passed.');
