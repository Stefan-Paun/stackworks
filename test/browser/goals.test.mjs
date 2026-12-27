// Step over (O), step out (U) and run to line (G): by keyboard and by button, across time
// slices, from the Setzwerk source, and left out of the phone layout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WS_STATE, openApp, skip, useBrowser } from './harness.mjs';

const ctx = useBrowser();
const T = { skip, timeout: 90000 };
const LIVE = `document.getElementById('live').textContent`;
const SRC_CUR = `(() => { const g = document.querySelector('.setz-side:not(.setz-asm) .gl.is-current'); return g ? Number(g.dataset.line) : null; })()`;

// sum(n) = n + sum(n − 1): the recursive call is on line 9, its return lands on line 10.
const SUM = `        mov r0, 3
        call sum
        sys WRITE_INT
        halt
sum:    cmp r0, 0
        jz fertig
        push r0
        sub r0, 1
        call sum
        pop r1
        add r0, r1
fertig: ret
`;

/** Puts the caret at the start of `line` in the editor matching `selector`. */
const caretTo = (selector, line) => `(() => {
  const a = document.querySelector(${JSON.stringify(selector)});
  const at = a.value.split('\\n').slice(0, ${line - 1}).join('\\n').length + ${line > 1 ? 1 : 0};
  a.focus();
  a.setSelectionRange(at, at);
})()`;

async function assertClean(app) {
  assert.deepEqual(app.errors, [], 'console errors');
  assert.deepEqual(await app.csp(), [], 'CSP violations');
  assert.deepEqual(app.foreignRequests(), [], 'requests outside the test server');
}

test('step over, run to line and step out by keyboard', T, async () => {
  const app = await openApp(ctx, '/stapelwerk/#/sandbox');
  const state = () => app.evaluate(WS_STATE);
  try {
    await app.setCode(SUM);
    await app.click('.dbg-primary');
    await app.until(`/Assembliert/.test((${WS_STATE}).notice)`, 'assembled');
    // The letters rest while typing: in the editor O is just a letter.
    await app.evaluate(caretTo('.ed-text', 1));
    await app.press('o');
    assert.match(await app.evaluate(`document.querySelector('.ed-text').value`), /^o {8}mov/);
    await app.setCode(SUM);
    await app.press('Escape');

    // On a normal instruction "over" is a step and is announced like one.
    await app.press('o');
    await app.until(`(${WS_STATE}).steps === 1 && (${WS_STATE}).line === 2`, 'one step');
    await app.until(`/Zeile 1: mov/.test(${LIVE})`, 'announced as a step');
    // On the call it runs the whole recursion and stops behind it.
    await app.press('o');
    await app.until(`(${WS_STATE}).line === 3 && (${WS_STATE}).steps > 20`, 'behind the call');
    await app.until(`/Aufruf fertig: Zeile 3/.test(${LIVE})`, 'announced');
    assert.equal(await app.evaluate(`document.querySelector('.reg-val[data-reg="0"] .dec').textContent`), '6');
    const behind = (await state()).steps;
    // Back still works: one step back is the last ret.
    await app.press('z');
    await app.until(`(${WS_STATE}).steps === ${behind - 1} && (${WS_STATE}).line === 12`, 'back into the function');

    // Run to line 9 (the caret stays where it was when the editor lost the focus).
    await app.press('r');
    await app.until(`(${WS_STATE}).steps === 0`, 'restarted');
    await app.evaluate(caretTo('.ed-text', 9));
    await app.press('Escape');
    await app.press('g');
    await app.until(`(${WS_STATE}).line === 9 && /Zeile 9 erreicht/.test(${LIVE})`, 'line 9');
    const first = (await state()).steps;
    // Already there: it runs on until the line comes round again, one activation deeper.
    await app.press('g');
    await app.until(`(${WS_STATE}).line === 9 && (${WS_STATE}).steps > ${first}`, 'line 9 again');
    const sp = await app.evaluate(`document.querySelector('.reg-val[data-reg="9"] .dec').textContent`);

    // Over the recursive call: line 10 in the same activation (same sp).
    const inner = (await state()).steps;
    await app.press('o');
    await app.until(`(${WS_STATE}).line === 10 && /Aufruf fertig: Zeile 10/.test(${LIVE})`, 'over the recursion');
    assert.equal(await app.evaluate(`document.querySelector('.reg-val[data-reg="9"] .dec').textContent`), sp);
    // Step out twice: to the caller's line 10, then to line 3 of the main program.
    await app.press('u');
    await app.until(`(${WS_STATE}).line === 10 && (${WS_STATE}).steps > ${inner + 10} && /Funktion verlassen: Zeile 10/.test(${LIVE})`, 'out to the caller');
    assert.notEqual(await app.evaluate(`document.querySelector('.reg-val[data-reg="9"] .dec').textContent`), sp);
    await app.press('u');
    await app.until(`(${WS_STATE}).line === 3 && /Funktion verlassen: Zeile 3/.test(${LIVE})`, 'out to main');
    // Out of the main program: to the end.
    await app.press('u');
    await app.until(`(${WS_STATE}).kind === 'halted' && /Angehalten/.test(${LIVE})`, 'halted');
    assert.equal(await app.evaluate(`document.querySelector('.tape-out').textContent.trim()`), '6');
    assert.equal(await app.evaluate(`document.querySelector('[data-action="stepOver"]').getAttribute('aria-disabled')`), 'true');

    // A line without an instruction is refused.
    await app.press('r');
    await app.until(`(${WS_STATE}).steps === 0`, 'restarted');
    await app.evaluate(caretTo('.ed-text', 13));
    await app.press('Escape');
    await app.press('g');
    await app.until(`/In Zeile 13 steht kein Befehl/.test(${LIVE})`, 'no instruction');
    assert.equal((await state()).steps, 0);
    await assertClean(app);
  } finally {
    await app.close();
  }
});

test('buttons; a long call runs across frames, can be paused and stops at a breakpoint', T, async () => {
  const app = await openApp(ctx, '/stapelwerk/en/#/sandbox');
  const state = () => app.evaluate(WS_STATE);
  try {
    // About 7.2 million cycles inside the call (the sandbox budget is 10 million): some 140
    // time slices, so there is plenty of time to pause in the middle.
    await app.setCode('        li r0, 2400000\n        call spin\n        halt\nspin:   sub r0, 1\n        cmp r0, 0\n        jnz spin\n        ret\n');
    await app.click('.dbg-primary');
    await app.until(`/Assembled/.test((${WS_STATE}).notice)`, 'assembled');
    for (const action of ['stepOver', 'stepOut', 'runToLine']) {
      assert.equal(await app.evaluate(`document.querySelector('[data-action="${action}"]').getAttribute('aria-disabled')`), 'false', action);
    }
    assert.equal(await app.evaluate(`document.querySelector('[data-action="stepOver"]').title`), 'Step over (O)');
    // `li` is two instruction words on one line: two single steps.
    await app.click('[data-action="stepOver"]');
    await app.until(`(${WS_STATE}).steps === 1 && (${WS_STATE}).line === 1`, 'first word of li');
    await app.click('[data-action="stepOver"]');
    await app.until(`(${WS_STATE}).steps === 2 && (${WS_STATE}).line === 2`, 'second word of li');
    await app.click('[data-action="stepOver"]');
    await app.until(`(${WS_STATE}).running`, 'running');
    // Pause in the middle: the goal is given up, the next "over" is a single step again.
    await app.click('[data-action="runPause"]');
    await app.until(`!(${WS_STATE}).running && (${WS_STATE}).kind === 'paused'`, 'paused');
    const mid = (await state()).steps;
    assert.ok(mid > 2 && mid < 7200000, `paused inside the call at step ${mid}`);
    await app.click('[data-action="stepOver"]');
    await app.until(`(${WS_STATE}).steps === ${mid + 1}`, 'one step');
    assert.equal((await state()).running, false);
    // Step out finishes the call across many frames.
    await app.click('[data-action="stepOut"]');
    await app.until(`!(${WS_STATE}).running && (${WS_STATE}).line === 3`, 'behind the call', 30000);
    await app.until(`/Function left: line 3, step 7200004/.test(${LIVE})`, 'announced');
    assert.equal((await state()).steps, 2 + 1 + 3 * 2400000 + 1);

    // A breakpoint inside the function stops "over" and says so.
    await app.click('[data-action="restart"]');
    await app.until(`(${WS_STATE}).steps === 0`, 'restarted');
    await app.evaluate(caretTo('.ed-text', 5));
    await app.press('b', [process.platform === 'darwin' ? 'meta' : 'ctrl']);
    await app.until(`document.querySelector('.ed-gutter .gl[data-line="5"]')?.classList.contains('has-bp')`, 'breakpoint on line 5');
    // Run to line with the button: the caret is still on line 5… but first to the call.
    await app.evaluate(caretTo('.ed-text', 2));
    await app.click('[data-action="runToLine"]');
    await app.until(`(${WS_STATE}).line === 2 && /Line 2 reached at step 2/.test(${LIVE})`, 'at the call');
    await app.click('[data-action="stepOver"]');
    await app.until(`(${WS_STATE}).kind === 'breakpoint' && (${WS_STATE}).line === 5 && /At breakpoint, line 5/.test(${LIVE})`, 'breakpoint inside the call');
    await assertClean(app);
  } finally {
    await app.close();
  }
});

test('Setzwerk: run to line from the source side; phone layout leaves the buttons out', T, async () => {
  const app = await openApp(ctx, '/stapelwerk/en/#/setzwerk');
  try {
    await app.setCode('fn main() {\n    var i = 0;\n    while (i < 3) {\n        print(i);\n        i = i + 1;\n    }\n}\n');
    await app.click('.dbg-primary');
    await app.until(`/Compiled/.test((${WS_STATE}).notice)`, 'compiled');
    await app.evaluate(caretTo('.setz-side:not(.setz-asm) .ed-text', 4));
    await app.press('Escape');
    await app.press('g');
    await app.until(`${SRC_CUR} === 4 && /Line 4 reached/.test(${LIVE})`, 'source line 4');
    assert.doesNotMatch(await app.evaluate(`document.querySelector('.tape-out').textContent`), /\d/, 'nothing printed yet');
    await app.press('g');
    await app.until(`${SRC_CUR} === 4 && document.querySelector('.tape-out').textContent.trim() === '0'`, 'second round');
    // Line 1 (`fn main() {`) holds the prologue; line 7 (`}`) alone compiles to nothing or to the
    // epilogue, a comment-free blank line never does.
    await app.evaluate(`(() => { const a = document.querySelector('.setz-side:not(.setz-asm) .ed-text'); a.focus(); a.setSelectionRange(a.value.length, a.value.length); })()`);
    await app.press('Escape');
    await app.press('g');
    await app.until(`/Line 8 holds no instruction/.test(${LIVE})`, 'refused');
    await assertClean(app);
  } finally {
    await app.close();
  }

  const phone = await openApp(ctx, '/stapelwerk/#/sandbox', { viewport: { width: 390, height: 844 } });
  try {
    const shown = await phone.evaluate(`[...document.querySelectorAll('.dbg-group .dbg-btn')].filter((b) => getComputedStyle(b).display !== 'none').map((b) => b.dataset.action)`);
    assert.deepEqual(shown, ['restart', 'back', 'step', 'runPause']);
  } finally {
    await phone.close();
  }
});
