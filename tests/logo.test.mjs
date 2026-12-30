import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { isPicture, logoAddress, logoBackground } from '../lib/logo.ts';

const picture = (width, height, paint) => Array.from({ length: width * height }, (_, at) => paint(at % width, Math.floor(at / width))).flat();
const inside = (x, y) => x > 1 && x < 8 && y > 1 && y < 8;

test('a logo file is known by its content, not by its name', async () => {
  assert.equal(isPicture(await readFile('tests/fixtures/coffee.png')), true);
  assert.equal(isPicture(Buffer.from([255, 216, 255, 224])), true);
  assert.equal(isPicture(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), true);
  for (const text of ['<svg xmlns="http://www.w3.org/2000/svg"/>', 'GIF89a', '%PDF-1.7', '', 'RIFF\0\0\0\0WAVE']) assert.equal(isPicture(Buffer.from(text)), false, text);
});

test('white and black logos get a background they can be seen on, colored ones none', () => {
  const on = color => picture(10, 10, (x, y) => inside(x, y) ? [...color, 255] : [0, 0, 0, 0]);
  assert.equal(logoBackground(on([255, 255, 255]), 10), '#171717');
  assert.equal(logoBackground(on([0, 0, 0]), 10), '#ffffff');
  assert.equal(logoBackground(on([20, 140, 120]), 10), null);
  assert.equal(logoBackground(picture(10, 10, () => [0, 0, 0, 0]), 10), null);
  // An opaque picture goes on in its own edge color, unless its corners differ.
  assert.equal(logoBackground(picture(10, 4, (x, y) => x > 2 && x < 7 && y === 2 ? [200, 0, 0, 255] : [10, 20, 90, 255]), 10), 'rgb(10 20 90)');
  assert.equal(logoBackground(picture(10, 4, x => [x * 25, 90, 90, 255]), 10), null);
});

test('a logo has an address only while there is one', () => {
  assert.equal(logoAddress(null), null);
  assert.equal(logoAddress('ab12'), '/api/logo?v=ab12');
});
