// Reading single pixels of the screen without a mouse: Tab to the picture, N to a wrong pixel,
// arrow keys, the announcement, and how keyboard and pointer share the readout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WS_STATE, openApp, skip, useBrowser } from './harness.mjs';

const ctx = useBrowser();
const T = { skip, timeout: 90000 };
const LEVEL = '#/level/1-2-erster-pixel'; // first test: the pixel (2, 1) becomes 14 (YELLOW)
const FOCUSED = `document.activeElement?.classList.contains('screen-frame')`;
const INFO = `document.querySelector('.screen-info').textContent`;
const LIVE = `document.getElementById('live').textContent`;
/** Number of painted pixels on the overlay; in the actual view only the cursor paints there. */
const PAINTED = `(() => {
  const c = document.querySelector('.screen-overlay');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
  return n;
})()`;

const CODES = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, PageUp: 33, PageDown: 34, End: 35, Home: 36 };
const down = (app, key, { modifiers = 0, repeat = false } = {}) => app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: CODES[key], modifiers, autoRepeat: repeat });
const up = (app, key) => app.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: CODES[key] });
const tap = async (app, key, opts) => { await down(app, key, opts); await up(app, key); };
const SHIFT = { modifiers: 8 };

/**
 * Focuses the picture with the Tab key alone. From the toolbar the way leads backwards, because
 * Tab does not get past the editor (README, known gaps); from the pane's own buttons forwards.
 */
async function tabToScreen(app) {
  const near = await app.evaluate(`!!document.activeElement?.matches('.pane-screen .seg-btn')`);
  if (!near) await app.evaluate(`document.querySelector('[data-action="step"]').focus()`);
  for (let i = 0; i < 80; i++) {
    await app.press('Tab', near ? [] : ['shift']);
    if (await app.evaluate(FOCUSED)) return;
  }
  assert.fail('Tab never reaches the screen');
}

async function open(hash, options) {
  const app = await openApp(ctx, hash, options);
  await app.until(`!!document.querySelector('.screen-frame')`, 'screen');
  return app;
}

test('Tab to the picture, N to the wrong pixel, read its coordinate', T, async () => {
  const app = await open(`/stapelwerk/${LEVEL}`);
  try {
    assert.equal(await app.evaluate(PAINTED), 0, 'no cursor without focus');
    await tabToScreen(app);
    assert.ok(await app.evaluate(PAINTED) > 0, 'cursor with focus');
    await app.press('n');
    assert.equal(await app.evaluate(INFO), 'x 2y 1F04200 BLACKSoll YELLOW');
    await app.until(`${LIVE} === 'x 2, y 1, BLACK, erwartet YELLOW.'`, 'announcement');
    // In every view mode, and back to the same pixel from elsewhere.
    for (const mode of ['soll', 'diff', 'ist']) {
      await app.click(`.seg-btn[data-mode="${mode}"]`);
      await tabToScreen(app);
      await tap(app, 'End');
      assert.match(await app.evaluate(INFO), /^x 63y 1/);
      await app.press('n', ['shift']);
      assert.match(await app.evaluate(INFO), /^x 2y 1/, mode);
    }
    // Leaving the picture takes the cursor and its readout away.
    await app.press('Tab');
    assert.equal(await app.evaluate(FOCUSED), false);
    assert.equal(await app.evaluate(PAINTED), 0);
    assert.match(await app.evaluate(INFO), /Zeig auf ein Pixel/);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test('movement keys, one announcement for a held key, shortcuts keep working', T, async () => {
  const app = await open(`/stapelwerk/en/${LEVEL}`);
  try {
    await app.click('.dbg-primary'); // assemble; the start code is wrong on purpose
    await app.until(`document.querySelectorAll('.tests .is-failed, .test-mark').length > 0`, 'tests ran');
    await app.click('[data-action="restart"]');
    await tabToScreen(app);
    const steps = async (list) => { for (const [key, opts] of list) await tap(app, key, opts); return (await app.evaluate(INFO)).match(/^x (\d+)y (\d+)/).slice(1).map(Number); };
    await app.evaluate(`window.__keys = []; window.addEventListener('keydown', (e) => window.__keys.push([e.key, e.defaultPrevented]))`);
    assert.deepEqual(await steps([['ArrowRight', SHIFT], ['ArrowRight'], ['ArrowDown'], ['PageDown']]), [9, 9]);
    assert.deepEqual(await steps([['ArrowLeft'], ['ArrowUp'], ['PageUp'], ['PageUp']]), [8, 0]);
    assert.deepEqual(await steps([['End'], ['ArrowDown', SHIFT], ['ArrowRight']]), [63, 8]);
    assert.deepEqual(await steps([['Home'], ['ArrowLeft']]), [0, 8]);
    assert.deepEqual((await app.evaluate('window.__keys')).filter(([, taken]) => !taken), [], 'the page does not scroll');

    // Held key: only the last position is announced.
    await app.until(`${LIVE} === 'x 0, y 8, BLACK.'`, 'last position');
    await app.evaluate(`(() => {
      window.__said = [];
      const live = document.getElementById('live');
      new MutationObserver(() => { if (live.textContent) window.__said.push(live.textContent); }).observe(live, { childList: true, characterData: true, subtree: true });
    })()`);
    await down(app, 'ArrowRight');
    await app.evaluate('new Promise((r) => setTimeout(r, 500))');
    for (let i = 0; i < 10; i++) await down(app, 'ArrowRight', { repeat: true });
    await up(app, 'ArrowRight');
    await app.until('window.__said.length > 0', 'announcement');
    await app.evaluate('new Promise((r) => setTimeout(r, 300))');
    assert.deepEqual(await app.evaluate('window.__said'), ['x 11, y 8, BLACK.']);

    // A shortcut right after a move: its announcement is not replaced by the pixel.
    await app.evaluate('window.__said.length = 0');
    await tap(app, 'ArrowRight');
    await app.press('s');
    await app.until('window.__said.length > 0', 'step announced');
    await app.evaluate('new Promise((r) => setTimeout(r, 400))');
    const said = await app.evaluate('window.__said');
    assert.equal(said.length, 1, said.join(' | '));
    assert.doesNotMatch(said[0], /^x /);
    await app.press('z');
    // Keys that do nothing here (screen readers use Ctrl and Caps Lock) leave the announcement alone.
    for (const key of ['Control', 'CapsLock']) {
      await app.evaluate('window.__said.length = 0');
      await tap(app, 'ArrowLeft');
      await tap(app, key);
      await app.until(`window.__said.some((s) => /^x /.test(s))`, `pixel announced despite ${key}`);
    }
    await tap(app, 'ArrowRight');

    // The debugger shortcuts work with the focus on the picture, Ctrl combinations are not taken.
    const before = (await app.evaluate(WS_STATE)).steps;
    await app.press('s');
    await app.until(`(${WS_STATE}).steps === ${before + 1}`, 'one step');
    await tap(app, 'ArrowRight', { modifiers: 2 });
    assert.match(await app.evaluate(INFO), /^x 11y 8/);
    assert.deepEqual(await app.evaluate('window.__keys.at(-1)'), ['ArrowRight', false], 'Ctrl+arrow stays with the browser');
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test('pointer and keyboard: the last used one owns the readout', T, async () => {
  const app = await open(`/stapelwerk/${LEVEL}`);
  try {
    const box = await app.evaluate(`(() => {
      const f = document.querySelector('.screen-frame');
      f.scrollIntoView({ block: 'center' });
      const r = f.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width };
    })()`);
    const mouse = (type, x, y) => app.send('Input.dispatchMouseEvent', { type, x: box.x + ((x + 0.5) / 64) * box.w, y: box.y + ((y + 0.5) / 64) * box.w, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
    await mouse('mouseMoved', 30, 40);
    assert.match(await app.evaluate(INFO), /^x 30y 40/);
    assert.equal(await app.evaluate(PAINTED), 0, 'hovering draws no cursor');
    await tabToScreen(app);
    await tap(app, 'ArrowDown');
    assert.match(await app.evaluate(INFO), /^x 0y 1/, 'keyboard wins');
    await mouse('mouseMoved', 31, 40);
    assert.match(await app.evaluate(INFO), /^x 31y 40/, 'pointer wins');
    await tap(app, 'ArrowDown');
    assert.match(await app.evaluate(INFO), /^x 0y 2/, 'keyboard goes on from its own pixel');
    await mouse('mousePressed', 20, 21);
    await mouse('mouseReleased', 20, 21);
    await tap(app, 'ArrowRight');
    assert.match(await app.evaluate(INFO), /^x 21y 21/, 'keys go on from the clicked pixel');
    const finger = (type, x, y) => app.evaluate(`(() => {
      const r = document.querySelector('.screen-frame').getBoundingClientRect();
      document.querySelector('.screen-frame').dispatchEvent(new PointerEvent('${type}', { bubbles: true, pointerType: 'touch', buttons: ${type === 'pointerleave' ? 0 : 1}, clientX: r.left + ${(x + 0.5) / 64} * r.width, clientY: r.top + ${(y + 0.5) / 64} * r.height }));
    })()`);
    await finger('pointerdown', 10, 10);
    await finger('pointermove', 30, 31);
    await finger('pointerleave', 30, 31);
    assert.match(await app.evaluate(INFO), /^x 30y 31/, 'after a drag the cursor stays where it ended');
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test('N without an expected image and without a wrong pixel says so', T, async () => {
  const app = await open('/stapelwerk/#/sandbox');
  try {
    await tabToScreen(app);
    await app.press('n');
    await app.until(`${LIVE} === 'Kein Soll-Bild zum Vergleichen.'`, 'no expected image');
    await app.goto(`/stapelwerk/${LEVEL}`);
    await app.setCode('        li r1, SCREEN + 66\n        li r2, 0xFE\n        stb r2, [r1]\n        halt\n'); // only the lower 4 bits count
    await app.click('.dbg-primary');
    await app.until(`document.querySelectorAll('.test-mark').length > 0`, 'tests ran');
    await app.press('l');
    await app.until(`document.querySelector('.screen-canvas').getAttribute('aria-label').includes(' 1 Pixel')`, 'pixel painted');
    await tabToScreen(app);
    await app.press('n');
    await app.until(`${LIVE} === 'Kein falsches Pixel.'`, 'no wrong pixel');
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
