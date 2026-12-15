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
