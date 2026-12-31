// Instruction list in the manual (both languages, filter by keyboard, link to one entry) and the
// line with the next instruction in the debugger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WS_STATE, openApp, skip, useBrowser } from './harness.mjs';

const ctx = useBrowser();
const T = { skip, timeout: 90000 };
const SHOWN = `[...document.querySelectorAll('.isa-entry')].filter((e) => e.offsetParent !== null).map((e) => e.dataset.op)`;
const COUNT = `document.querySelector('.isa-count').textContent`;
const NEXT = `document.querySelector('.next-instr').innerText.replace(/\\s+/g, ' ').trim()`;
const REGS_TOP = `document.querySelector('.regs').getBoundingClientRect().top`;

async function assertClean(app) {
  assert.deepEqual(app.errors, [], 'console errors');
  assert.deepEqual(await app.csp(), [], 'CSP violations');
  assert.deepEqual(app.foreignRequests(), [], 'requests outside the test server');
}

test('the German and the English list show the same entries', T, async () => {
  const app = await openApp(ctx, '/stapelwerk/#/manual/befehle');
  try {
    // The existing topic leads to the list.
    await app.click('.manual-article a[href="#/manual/befehlsliste"]');
    await app.until(`(${SHOWN}).length === 47`, 'all entries');
    const facts = `[...document.querySelectorAll('.isa-entry')].map((e) => e.dataset.op + ' ' + [...e.querySelectorAll('.isa-forms code')].map((c) => c.textContent).join('; '))`;
    const de = await app.evaluate(facts);
    assert.match(await app.evaluate(COUNT), /47 von 47/);
    await app.goto('/stapelwerk/en/#/manual/befehlsliste');
    assert.deepEqual(await app.evaluate(facts), de);
    assert.match(await app.evaluate(COUNT), /47 of 47/);
    assert.doesNotMatch(await app.evaluate(`document.querySelector('#main').innerText`), /isa\.|manual\.|undefined|[{}]|[äöüß]/);
    await assertClean(app);
  } finally {
    await app.close();
  }
});

test('filter by keyboard; links to one entry', T, async () => {
  const app = await openApp(ctx, '/stapelwerk/#/manual/befehlsliste');
  try {
    await app.evaluate(`document.querySelector('.isa-filter').focus()`);
    await app.insertText('je');
    await app.until(`(${SHOWN}).join() === 'jz'`, 'alias finds jz');
    assert.match(await app.evaluate(COUNT), /^1 von 47/);
    assert.equal(await app.evaluate(`document.querySelector('.isa-count').getAttribute('role')`), 'status');
    await app.insertText('xx');
    await app.until(`(${SHOWN}).length === 0`, 'nothing matches');
    assert.match(await app.evaluate(COUNT), /„jexx“/);
    await app.press('Escape');
    await app.until(`(${SHOWN}).length === 47`, 'Esc clears the filter');
    assert.equal(await app.evaluate(`document.activeElement.className`), 'isa-filter');
    await app.goto('/stapelwerk/#/manual/befehlsliste?op=jlt');
    assert.deepEqual(await app.evaluate(SHOWN), ['jlt']);
    assert.match(await app.evaluate(`document.querySelector('.isa-entry[data-op="jlt"]').innerText`), /1 Zyklus[\s\S]*mit Vorzeichen[\s\S]*N ≠ V/);
    assert.match(await app.evaluate(`document.querySelector('.lang-link').href`), /en\/#\/manual\/befehlsliste\?op=jlt$/);
    // An unknown name in a link is ignored.
    await app.goto(`/stapelwerk/#/manual/befehlsliste?op=${encodeURIComponent('<img src=x>')}`);
    assert.equal((await app.evaluate(SHOWN)).length, 47);
    await assertClean(app);
  } finally {
    await app.close();
  }
});

test('the next instruction and its meaning while paused; the link opens the entry beside the machine', T, async () => {
  const app = await openApp(ctx, '/stapelwerk/#/sandbox');
  try {
    assert.match(await app.evaluate(NEXT), /^Hier steht der nächste Befehl/);
    const top = await app.evaluate(REGS_TOP);
    await app.setCode('.equ N, 0x0108\n        mov r1, 2\nweiter: sub r1, 1\n        jnz weiter\n        halt\n');
    await app.click('.dbg-primary');
    await app.until(`${NEXT} === 'Als Nächstes: mov r1, 2 r1 = 2'`, 'first instruction');
    await app.press('Escape');
    await app.press('s');
    await app.until(`${NEXT} === 'Als Nächstes: sub r1, r1, 1 r1 = r1 − 1'`, 'full form of the short form');
    await app.press('s');
    await app.until(`${NEXT}.startsWith('Als Nächstes: jnz weiter springt zu weiter, wenn a ≠ b')`, 'jump with its label');
    assert.equal(await app.evaluate(REGS_TOP), top, 'the registers do not move');

    await app.click('.next-link');
    await app.until(`(${SHOWN}).join() === 'jnz'`, 'entry in the manual tab');
    assert.equal(await app.evaluate(`document.activeElement.textContent`), 'jnz', 'focus on the entry');
    assert.equal((await app.evaluate(WS_STATE)).steps, 2, 'the run goes on');
    await app.press('s');
    await app.until(`(${WS_STATE}).steps === 3`, 'stepping still works from there');
    await app.press('l');
    await app.until(`(${WS_STATE}).kind === 'halted'`, 'halted');
    assert.match(await app.evaluate(NEXT), /^Hier steht der nächste Befehl/);
    await app.press('z');
    await app.until(`${NEXT} === 'Als Nächstes: halt beendet das Programm'`, 'back before halt');

    // Links between manual topics stay in the tab and do not end the run either.
    await app.click('.manual-tab a[href="#/manual/befehle"]');
    await app.until(`document.activeElement.textContent === 'Befehle'`, 'topic in the tab');
    await app.click('.manual-tab a[href="#/manual/befehlsliste"]');
    await app.until(`(${SHOWN}).length === 47`, 'list in the tab');
    assert.equal(await app.evaluate('location.hash'), '#/sandbox');
    await app.evaluate(`document.querySelector('.isa-filter').focus()`);
    await app.insertText('springen');
    await app.until(`(${SHOWN}).length === 17`, 'a word of the group title');

    // A forgotten halt: the word behind the program is no instruction.
    await app.setCode('        nop\n');
    await app.click('.dbg-primary');
    await app.press('Escape');
    await app.press('s');
    await app.until(`/0x00000000 ist kein Befehl/.test(${NEXT})`, 'no instruction');
    assert.equal(await app.evaluate(`document.querySelector('.next-link').hasAttribute('href')`), false);
    // Waiting for input is a pause as well.
    await app.setCode('        sys READ_INT\n        halt\n');
    await app.click('.dbg-primary');
    await app.press('Escape');
    await app.press('s');
    await app.until(`(${WS_STATE}).kind === 'waiting' && /sys READ_INT/.test(${NEXT})`, 'waiting at sys');
    await assertClean(app);
  } finally {
    await app.close();
  }
});

test('library code and generated Setzwerk code are explained as well', T, async () => {
  const app = await openApp(ctx, '/stapelwerk/en/#/setzwerk');
  try {
    await app.setCode('fn main() {\n    print(6 * 7);\n}\n');
    await app.click('.dbg-primary');
    await app.until(`/^Next: call main calls the subroutine at main/.test(${NEXT})`, 'generated code');
    // Level 5.4 has its `pixel` function in the library.
    await app.goto('/stapelwerk/#/level/5-4-linie');
    await app.setCode('        call pixel\n        halt\n');
    await app.press('Escape');
    await app.press('s');
    await app.until(`(${WS_STATE}).steps === 1`, 'inside the library');
    assert.equal((await app.evaluate(WS_STATE)).line, null, 'no line in the editor');
    assert.match(await app.evaluate(NEXT), /^Als Nächstes: \S+ .{5,}/);
    await assertClean(app);
  } finally {
    await app.close();
  }
});

for (const [width, height] of [[390, 844], [768, 1024], [1280, 720]]) {
  test(`${width}×${height}: list and line fit without sideways scrolling`, T, async () => {
    const app = await openApp(ctx, '/stapelwerk/#/manual/befehlsliste', { viewport: { width, height } });
    const fits = `document.scrollingElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.isa-entry *, .next-instr, .next-instr *')].every((e) => e.getBoundingClientRect().right <= innerWidth + 0.5)`;
    const cut = `[...document.querySelectorAll('.isa-entry pre')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent)`;
    try {
      await app.until(`document.fonts.status === 'loaded'`, 'fonts');
      assert.ok(await app.evaluate(fits), 'manual page');
      assert.deepEqual(await app.evaluate(cut), [], 'examples fit');
      await app.goto('/stapelwerk/#/level/2-2-bis-zur-null');
      await app.setCode('        mov r1, 1\n        shr r1, 1\n        halt\n');
      await app.press('Escape');
      await app.press('s');
      await app.until(`(${WS_STATE}).steps === 1`, 'one step');
      if (width < 760) await app.click('.mtab[data-tab="regs"]');
      assert.ok(await app.evaluate(`document.querySelector('.next-link').getBoundingClientRect().height > 0`), 'line visible');
      assert.ok(await app.evaluate(fits), 'workspace');
      await app.click('.next-link');
      await app.until(`(${SHOWN}).length > 0`, 'entry visible, also on the phone');
      assert.deepEqual(app.errors, []);
    } finally {
      await app.close();
    }
  });
}

test('low window: the filter does not cover the heading of the opened entry', T, async () => {
  const app = await openApp(ctx, '/stapelwerk/en/#/setzwerk', { viewport: { width: 1280, height: 720 } });
  try {
    await app.click('.dbg-primary');
    await app.press('Escape');
    for (let i = 0; i < 6; i++) await app.press('s');
    await app.until(`/^Next: mov fp, sp/.test(${NEXT})`, 'inside the function');
    await app.click('.next-link');
    await app.until(`document.activeElement.matches('.isa-head > *')`, 'focus on the entry');
    assert.equal(await app.evaluate(`(() => {
      const h = document.activeElement;
      const r = h.getBoundingClientRect();
      return document.elementFromPoint(r.left + 3, r.top + r.height / 2) === h;
    })()`), true);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
