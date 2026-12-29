// The 64×64 screen: Ist (current memory), Soll (expected image) and the
// difference, marked with a red-pencil hatch per wrong pixel. The readout
// names coordinate, address, value and colour of the pixel under the pointer
// or under the pixel cursor, which the keys move while the frame has the focus.
import { el, mount, setText } from '../dom.js';
import { PALETTE, RGB, colorIndex } from '../palette.js';
import { CURSOR_COLORS, findWrongPixel, isWrong, movePixel, pixelParts, pixelSentence, wrongPixelKey } from '../pixelinfo.js';
import { SCREEN, hex } from '../machine.js';
import { actionForKey } from '../keys.js';

const MODES = ['ist', 'soll', 'diff'];

/** Colour chip; the colour is set through the CSSOM (allowed by the CSP). */
export function swatch(index) {
  const node = el('i', { class: 'swatch', 'aria-hidden': 'true' });
  node.style.backgroundColor = PALETTE[index].hex;
  return node;
}
const SCALE = 6; // overlay resolution per pixel for the diff hatch and the cursor
// A held key is announced after its release. The longer wait counts from the last key press and
// covers a release that never arrives (some screen readers and macOS swallow it).
const SAY_AFTER_RELEASE = 150;
const SAY_WHILE_HELD = 1000;

export function createScreen({ t, announce }) {
  const canvas = el('canvas', { id: 'screen-canvas', class: 'screen-canvas', width: 64, height: 64, role: 'img', 'aria-label': t('screen.title') });
  const overlay = el('canvas', { class: 'screen-overlay', width: 64 * SCALE, height: 64 * SCALE, 'aria-hidden': 'true' });
  const info = el('p', { class: 'screen-info mono' });
  const summary = el('p', { class: 'sr-only', 'aria-live': 'off' });
  const ticks = el('div', { class: 'screen-ticks', 'aria-hidden': 'true' },
    [0, 16, 32, 48, 64].map((v) => el('span', { class: 'tick-x', dataset: { v } }, String(v))),
    [16, 32, 48, 64].map((v) => el('span', { class: 'tick-y', dataset: { v } }, String(v))));
  const segButtons = MODES.map((m) => el('button', {
    type: 'button', class: 'seg-btn', dataset: { mode: m }, 'aria-pressed': m === 'ist' ? 'true' : 'false',
    onclick: () => setMode(m),
  }, t(`screen.mode.${m}`)));
  const seg = el('div', { class: 'seg', role: 'group', 'aria-label': t('screen.modeLabel') }, segButtons);
  const keysHint = el('p', { id: 'screen-keys', class: 'sr-only' }, t('screen.keysHint'));
  // role=application: screen readers pass the arrow keys through instead of reading on.
  const frame = el('div', {
    class: 'screen-frame', tabindex: '0', role: 'application', 'aria-labelledby': 'screen-canvas', 'aria-describedby': 'screen-keys',
  }, canvas, overlay, ticks);
  const node = el('section', { class: 'pane pane-screen', 'aria-labelledby': 'h-screen' },
    el('header', { class: 'pane-head' }, el('h2', { id: 'h-screen' }, t('screen.title')), seg),
    el('div', { class: 'screen-body' }, frame, el('div', { class: 'screen-side' }, info, summary, keysHint)));

  const ctx = canvas.getContext('2d');
  const octx = overlay.getContext('2d');
  const image = ctx.createImageData(64, 64);
  let mode = 'ist';
  let view = null; // {actual, expected}: 4096 bytes each
  let hover = null;
  let cursor = null; // pixel cursor; null until first used, then drawn at (0, 0)
  let focused = false;
  let byKey = false; // the last used of pointer and keyboard owns the readout
  let sayTimer = 0;
  let say = null; // () => text still to be announced

  const cursorPos = () => cursor ?? { x: 0, y: 0 };

  function setMode(m) {
    mode = m;
    for (const b of segButtons) b.setAttribute('aria-pressed', b.dataset.mode === m ? 'true' : 'false');
    draw();
  }

  function pixels() {
    if (!view) return null;
    if (mode === 'soll') return view.expected;
    return view.actual;
  }

  function draw() {
    if (!view) return;
    const hasExpected = Boolean(view.expected);
    for (const b of segButtons) if (b.dataset.mode !== 'ist') b.disabled = !hasExpected;
    if (!hasExpected && mode !== 'ist') { mode = 'ist'; setMode('ist'); return; }
    const src = pixels();
    const d = image.data;
    let lit = 0;
    for (let i = 0; i < 4096; i++) {
      const c = colorIndex(src ? src[i] : 0);
      if (c) lit++;
      const [r, g, b] = RGB[c];
      d[i * 4] = r; d[i * 4 + 1] = g; d[i * 4 + 2] = b; d[i * 4 + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    octx.clearRect(0, 0, overlay.width, overlay.height);
    let wrong = 0;
    if (mode === 'diff' && view.expected) {
      const cur = view.actual;
      const red = getComputedStyle(node).getPropertyValue('--pencil').trim() || '#C6372F';
      octx.strokeStyle = red;
      octx.lineWidth = 1.5;
      for (let i = 0; i < 4096; i++) {
        if (!isWrong(cur[i], view.expected[i])) continue;
        wrong++;
        const x = (i % 64) * SCALE, y = Math.floor(i / 64) * SCALE;
        octx.fillStyle = 'rgba(255,255,255,0.55)';
        octx.fillRect(x, y, SCALE, SCALE);
        octx.beginPath();
        octx.moveTo(x, y + SCALE); octx.lineTo(x + SCALE, y);
        octx.moveTo(x, y + SCALE / 2); octx.lineTo(x + SCALE / 2, y);
        octx.moveTo(x + SCALE / 2, y + SCALE); octx.lineTo(x + SCALE, y + SCALE / 2);
        octx.stroke();
      }
    }
    if (focused) drawCursor();
    canvas.setAttribute('aria-label', mode === 'diff'
      ? t('screen.ariaDiff', { count: wrong })
      : t('screen.aria', { mode: t(`screen.mode.${mode}`), count: lit }));
    setText(summary, mode === 'diff' ? t('screen.ariaDiff', { count: wrong }) : '');
    renderInfo();
  }

  // A dashed ring around the pixel and four arms, dashed in black and white: the pixel itself
  // stays free, and the pattern shows on every colour and in both themes.
  function drawCursor() {
    const { x, y } = cursorPos();
    const left = x * SCALE, top = y * SCALE;
    const mx = left + SCALE / 2, my = top + SCALE / 2;
    const near = SCALE / 2 + 5, far = near + 25;
    const path = new Path2D();
    path.rect(left - 2.5, top - 2.5, SCALE + 5, SCALE + 5);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      path.moveTo(mx + dx * near, my + dy * near);
      path.lineTo(mx + dx * far, my + dy * far);
    }
    octx.save();
    octx.lineWidth = 5;
    octx.strokeStyle = CURSOR_COLORS[0];
    octx.stroke(path);
    octx.setLineDash([5, 5]);
    octx.strokeStyle = CURSOR_COLORS[1];
    octx.stroke(path);
    octx.restore();
  }

  function renderInfo() {
    const pos = focused && (byKey || !hover) ? cursorPos() : hover;
    if (!pos || !view) {
      mount(info, el('span', { class: 'muted' }, t('screen.hoverHint')));
      return;
    }
    const p = pixelParts(view.actual, view.expected, pos);
    const parts = [
      el('span', {}, el('b', {}, 'x '), String(p.x)),
      el('span', {}, el('b', {}, 'y '), String(p.y)),
      el('span', {}, hex(p.addr, 4)),
      el('span', {}, swatch(p.color), `${hex(p.value, 2)} ${p.name}`),
    ];
    if (p.expected !== null) {
      parts.push(el('span', { class: p.wrong ? 'is-wrong' : '' }, `${t('screen.mode.soll')} `, swatch(p.expected), p.expectedName));
    }
    mount(info, parts);
  }

  function pointer(ev) {
    const r = canvas.getBoundingClientRect();
    const x = Math.floor(((ev.clientX - r.left) / r.width) * 64);
    const y = Math.floor(((ev.clientY - r.top) / r.height) * 64);
    if (x < 0 || y < 0 || x > 63 || y > 63) { hover = null; renderInfo(); return; }
    // Trembling within one pixel does not take the readout away from the keyboard.
    if (ev.type === 'pointermove' && hover?.x === x && hover.y === y) return;
    hover = { x, y };
    byKey = false;
    // A click also focuses the frame: the keys go on from the clicked pixel, after a drag from its end.
    if (ev.type === 'pointerdown' || (focused && ev.buttons)) { cursor = hover; draw(); return; }
    renderInfo();
  }
  frame.addEventListener('pointermove', pointer);
  frame.addEventListener('pointerdown', pointer);
  frame.addEventListener('pointerleave', () => { hover = null; renderInfo(); });

  function sayIn(ms) {
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => {
      const text = say;
      say = null;
      if (text && frame.isConnected && focused) announce(text());
    }, ms);
  }

  frame.addEventListener('keydown', (ev) => {
    if (!view) return;
    const dir = wrongPixelKey(ev);
    let pos = dir ? null : movePixel(cursorPos(), ev);
    if (!dir && !pos) {
      if (actionForKey(ev)) say = null; // a shortcut such as S announces its own result
      return;
    }
    ev.preventDefault(); // no scrolling, and the debugger shortcuts leave the key alone
    if (dir && view.expected) pos = findWrongPixel(view.actual, view.expected, cursor, dir);
    if (pos) cursor = pos;
    byKey = true;
    draw();
    say = pos ? () => pixelSentence(t, pixelParts(view.actual, view.expected, pos))
      : () => t(view.expected ? 'screen.noWrong' : 'screen.noExpected');
    sayIn(SAY_WHILE_HELD);
  });
  frame.addEventListener('keyup', () => { if (say) sayIn(SAY_AFTER_RELEASE); });
  frame.addEventListener('focus', () => { focused = true; byKey = true; draw(); });
  frame.addEventListener('blur', () => { focused = false; say = null; draw(); });

  return {
    node,
    // A copy: focus and pointer events also come when the machine's memory is already gone,
    // for example the blur when the whole page is replaced.
    update({ mem, expected }) { view = { actual: mem.slice(SCREEN, SCREEN + 4096), expected }; draw(); },
    redraw: draw,
  };
}
