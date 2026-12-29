// The pixel cursor of the 64×64 screen: moving it by key, finding wrong pixels and the
// parts of the readout. Pure module: works in the browser and under node --test.
import { PALETTE, colorIndex } from './palette.js';
import { SCREEN, SCREEN_W, SCREEN_H } from './machine.js';

const PIXELS = SCREEN_W * SCREEN_H;
const JUMP = 8;

/** The two colours of the cursor pattern; one of them stands out on each of the 16 colours. */
export const CURSOR_COLORS = Object.freeze(['#000000', '#FFFFFF']);

/** Ctrl, Alt and ⌘ combinations belong to the browser and the debugger. */
const hasModifier = (ev) => Boolean(ev.ctrlKey || ev.altKey || ev.metaKey);

const clamp = (v, max) => Math.min(Math.max(v, 0), max);

/**
 * Position after a movement key, or null if the key does not move the cursor.
 * Stops at the edges, never wraps.
 * @param {{x: number, y: number}} pos
 * @param {{key: string, shiftKey?: boolean, ctrlKey?: boolean, altKey?: boolean, metaKey?: boolean}} ev
 */
export function movePixel(pos, ev) {
  if (hasModifier(ev)) return null;
  const step = ev.shiftKey ? JUMP : 1;
  let { x, y } = pos;
  switch (ev.key) {
    case 'ArrowLeft': x -= step; break;
    case 'ArrowRight': x += step; break;
    case 'ArrowUp': y -= step; break;
    case 'ArrowDown': y += step; break;
    case 'Home': x = 0; break;
    case 'End': x = SCREEN_W - 1; break;
    case 'PageUp': y -= JUMP; break;
    case 'PageDown': y += JUMP; break;
    default: return null;
  }
  return { x: clamp(x, SCREEN_W - 1), y: clamp(y, SCREEN_H - 1) };
}

/** 1 for N (next wrong pixel), -1 for Shift+N (previous), 0 for every other key. */
export function wrongPixelKey(ev) {
  if (hasModifier(ev) || (ev.key !== 'n' && ev.key !== 'N')) return 0;
  return ev.shiftKey ? -1 : 1; // not the letter case: Caps Lock swaps it
}

/** Only the lower 4 bits of a screen byte are visible, so only they can be wrong. */
export function isWrong(value, expected) {
  return colorIndex(value) !== colorIndex(expected);
}

/**
 * The nearest wrong pixel after (dir 1) or before (dir -1) `pos`, row by row, wrapping at the
 * end. `pos` itself comes last; pos = null searches the whole picture from its start or end.
 * @param {Uint8Array} actual  4096 screen bytes
 * @param {Uint8Array} expected  4096 screen bytes
 * @returns {{x: number, y: number}|null}
 */
export function findWrongPixel(actual, expected, pos, dir) {
  const from = pos ? pos.y * SCREEN_W + pos.x : dir > 0 ? PIXELS - 1 : 0;
  for (let k = 1; k <= PIXELS; k++) {
    const i = (from + dir * k + PIXELS) % PIXELS;
    if (isWrong(actual[i], expected[i])) return { x: i % SCREEN_W, y: Math.floor(i / SCREEN_W) };
  }
  return null;
}

/** Everything the readout says about one pixel; `expected` and `wrong` need an expected image. */
export function pixelParts(actual, expected, { x, y }) {
  const i = y * SCREEN_W + x;
  const value = actual[i];
  const color = colorIndex(value);
  const want = expected ? colorIndex(expected[i]) : null;
  return {
    x, y, value, color,
    addr: SCREEN + i,
    name: PALETTE[color].name,
    expected: want,
    expectedName: want === null ? null : PALETTE[want].name,
    wrong: want !== null && want !== color,
  };
}

/** The readout as one short sentence for the live region. */
export function pixelSentence(t, parts) {
  const { x, y, name: color, expectedName: expected } = parts;
  return parts.wrong ? t('screen.pixelWrong', { x, y, color, expected }) : t('screen.pixel', { x, y, color });
}
