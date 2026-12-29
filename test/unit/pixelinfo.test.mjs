// The pixel cursor of the screen as pure functions: moves, wrong pixels, readout sentences.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CURSOR_COLORS, findWrongPixel, isWrong, movePixel, pixelParts, pixelSentence, wrongPixelKey } from '../../web/js/pixelinfo.js';
import { actionForKey } from '../../web/js/keys.js';
import { createI18n } from '../../web/js/i18n.js';
import { PALETTE } from '../../web/js/palette.js';
import de from '../../web/js/texts/de.js';
import en from '../../web/js/texts/en.js';

const at = (x, y) => ({ x, y });
const move = (x, y, key, mods = {}) => { const p = movePixel(at(x, y), { key, ...mods }); return [p.x, p.y]; };
const shift = { shiftKey: true };
/** 4096 bytes of `fill` with [x, y, value] entries on top. */
function image(fill, ...pixels) {
  const a = new Uint8Array(4096).fill(fill);
  for (const [x, y, v] of pixels) a[y * 64 + x] = v;
  return a;
}

test('moves in the middle', () => {
  assert.deepEqual(move(20, 30, 'ArrowLeft'), [19, 30]);
  assert.deepEqual(move(20, 30, 'ArrowRight'), [21, 30]);
  assert.deepEqual(move(20, 30, 'ArrowUp'), [20, 29]);
  assert.deepEqual(move(20, 30, 'ArrowDown'), [20, 31]);
  assert.deepEqual(move(20, 30, 'ArrowLeft', shift), [12, 30]);
  assert.deepEqual(move(20, 30, 'ArrowRight', shift), [28, 30]);
  assert.deepEqual(move(20, 30, 'ArrowUp', shift), [20, 22]);
  assert.deepEqual(move(20, 30, 'ArrowDown', shift), [20, 38]);
  assert.deepEqual(move(20, 30, 'Home'), [0, 30]);
  assert.deepEqual(move(20, 30, 'End'), [63, 30]);
  assert.deepEqual(move(20, 30, 'PageUp'), [20, 22]);
  assert.deepEqual(move(20, 30, 'PageDown'), [20, 38]);
});

test('every move stops at the four edges and does not wrap', () => {
  for (const mods of [{}, shift]) {
    assert.deepEqual(move(0, 30, 'ArrowLeft', mods), [0, 30]);
    assert.deepEqual(move(63, 30, 'ArrowRight', mods), [63, 30]);
    assert.deepEqual(move(20, 0, 'ArrowUp', mods), [20, 0]);
    assert.deepEqual(move(20, 63, 'ArrowDown', mods), [20, 63]);
  }
  // Jumps of 8 that would leave the picture end on its edge.
  assert.deepEqual(move(5, 30, 'ArrowLeft', shift), [0, 30]);
  assert.deepEqual(move(60, 30, 'ArrowRight', shift), [63, 30]);
  assert.deepEqual(move(20, 5, 'ArrowUp', shift), [20, 0]);
  assert.deepEqual(move(20, 60, 'ArrowDown', shift), [20, 63]);
  assert.deepEqual(move(20, 5, 'PageUp'), [20, 0]);
  assert.deepEqual(move(20, 60, 'PageDown'), [20, 63]);
  assert.deepEqual(move(0, 63, 'Home'), [0, 63]);
  assert.deepEqual(move(63, 0, 'End'), [63, 0]);
});

test('other keys and Ctrl, Alt or ⌘ combinations are left alone', () => {
  for (const key of ['a', 'n', 'Enter', 'Tab', 'Escape', ' ']) assert.equal(movePixel(at(1, 1), { key }), null, key);
  for (const mod of ['ctrlKey', 'altKey', 'metaKey']) {
    for (const key of ['ArrowLeft', 'ArrowDown', 'Home', 'End', 'PageUp']) assert.equal(movePixel(at(1, 1), { key, [mod]: true }), null, `${mod} ${key}`);
    assert.equal(wrongPixelKey({ key: 'n', [mod]: true }), 0, mod);
  }
});

test('N and Shift+N, also with Caps Lock', () => {
  assert.equal(wrongPixelKey({ key: 'n' }), 1);
  assert.equal(wrongPixelKey({ key: 'N' }), 1);
  assert.equal(wrongPixelKey({ key: 'N', shiftKey: true }), -1);
  assert.equal(wrongPixelKey({ key: 'n', shiftKey: true }), -1);
  assert.equal(wrongPixelKey({ key: 'm' }), 0);
});

test('no key of the frame is a debugger shortcut', () => {
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'n', 'N']) {
    assert.equal(actionForKey({ key }), null, key);
    assert.equal(actionForKey({ key, shiftKey: true }), null, `Shift+${key}`);
  }
});

test('next and previous wrong pixel, row by row, wrapping at both ends', () => {
  const want = image(0);
  const got = image(0, [40, 2, 1], [3, 7, 2], [63, 63, 3]);
  assert.deepEqual(findWrongPixel(got, want, null, 1), at(40, 2));
  assert.deepEqual(findWrongPixel(got, want, at(40, 2), 1), at(3, 7));
  assert.deepEqual(findWrongPixel(got, want, at(3, 7), 1), at(63, 63));
  assert.deepEqual(findWrongPixel(got, want, at(63, 63), 1), at(40, 2), 'wraps at the end');
  assert.deepEqual(findWrongPixel(got, want, null, -1), at(63, 63));
  assert.deepEqual(findWrongPixel(got, want, at(63, 63), -1), at(3, 7));
  assert.deepEqual(findWrongPixel(got, want, at(40, 2), -1), at(63, 63), 'wraps at the start');
  assert.deepEqual(findWrongPixel(got, want, at(10, 7), -1), at(3, 7), 'from a pixel that is right');
});

test('the first pixel is found first, and a single wrong pixel finds itself', () => {
  const want = image(0);
  const got = image(0, [0, 0, 5]);
  assert.deepEqual(findWrongPixel(got, want, null, 1), at(0, 0));
  assert.deepEqual(findWrongPixel(got, want, null, -1), at(0, 0));
  assert.deepEqual(findWrongPixel(got, want, at(0, 0), 1), at(0, 0));
  assert.deepEqual(findWrongPixel(got, want, at(0, 0), -1), at(0, 0));
});

test('no wrong pixel', () => {
  assert.equal(findWrongPixel(image(3), image(3), null, 1), null);
  assert.equal(findWrongPixel(image(3), image(3), at(63, 63), -1), null);
});

test('only the lower 4 bits are compared', () => {
  assert.equal(isWrong(0xf4, 0x04), false);
  assert.equal(isWrong(0x04, 0x05), true);
  assert.equal(findWrongPixel(image(0x14), image(0xe4), null, 1), null);
  assert.deepEqual(findWrongPixel(image(0x14, [9, 9, 0x15]), image(0x04), null, 1), at(9, 9));
  assert.equal(pixelParts(image(0x14), image(0xe4), at(0, 0)).wrong, false);
});

test('parts of the readout', () => {
  const parts = pixelParts(image(0, [2, 1, 0x3e]), image(0, [2, 1, 4]), at(2, 1));
  assert.deepEqual(parts, { x: 2, y: 1, value: 0x3e, color: 14, addr: 0xf042, name: 'YELLOW', expected: 4, expectedName: 'RED', wrong: true });
  const none = pixelParts(image(1), null, at(63, 63));
  assert.deepEqual([none.addr, none.name, none.expected, none.expectedName, none.wrong], [0xffff, 'BLUE', null, null, false]);
});

test('sentences in both languages', () => {
  const got = image(0, [2, 1, 14]);
  const wrong = pixelParts(got, image(0, [2, 1, 4]), at(2, 1));
  const right = pixelParts(got, got, at(2, 1));
  const alone = pixelParts(got, null, at(2, 1));
  const tDe = createI18n('de', de).t;
  const tEn = createI18n('en', en).t;
  assert.equal(pixelSentence(tDe, wrong), 'x 2, y 1, YELLOW, erwartet RED.');
  assert.equal(pixelSentence(tEn, wrong), 'x 2, y 1, YELLOW, expected RED.');
  for (const t of [tDe, tEn]) for (const p of [right, alone]) assert.equal(pixelSentence(t, p), 'x 2, y 1, YELLOW.');
});

test('the cursor pattern stands out on all 16 colours', () => {
  const lum = (hex) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };
  for (const { name, hex } of PALETTE) assert.ok(Math.max(...CURSOR_COLORS.map((c) => contrast(c, hex))) >= 4.5, name);
});

test('the manual names the keys in both languages', () => {
  for (const word of ['Pfeiltasten', 'Umschalt', 'Pos1', 'Ende', 'Bild auf', 'Bild ab', '**N**', 'Umschalt+N']) assert.ok(de['manual.bildschirm.body'].includes(word), word);
  for (const word of ['arrow keys', 'Shift', 'Home', 'End', 'Page Up', 'Page Down', '**N**', 'Shift+N']) assert.ok(en['manual.bildschirm.body'].includes(word), word);
});
