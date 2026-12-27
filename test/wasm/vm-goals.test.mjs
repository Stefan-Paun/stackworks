// Run goals through web/js/vm.js against the built module (docs/ABI.md, "Run goals"):
// one case per mode of sess_run_to, slicing, argument errors.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { GOAL, STATUS } from '../../web/js/machine.js';
import { STATUS_ERROR, loadVm } from '../../web/js/vm.js';
import { wasmPath } from './helpers.mjs';

const vm = await loadVm(readFileSync(wasmPath()));

// sum(n) = n + sum(n − 1) keeps n on the stack across its recursive call.
const SOURCE = `\
main:   mov r0, 3
call1:  call sum
back1:  mov r2, twice
call2:  call r2
back2:  sys WRITE_INT
        halt
sum:    cmp r0, 0
        jz done
        push r0
        sub r0, 1
inner:  call sum
after:  pop r1
        add r0, r1
done:   ret
twice:  add r0, r0
        ret
`;

function withProgram(fn) {
  const s = vm.newSession(null);
  try {
    assert.equal(s.assemble(SOURCE).ok, true);
    const labels = new Map(s.symbols().map((x) => [x.name, x.value]));
    return fn(s, (name) => labels.get(name));
  } finally {
    s.free();
  }
}

const REACHED = { status: STATUS.PAUSED, pending: false };

test('runTo over: a normal instruction is one step, a call runs until it returns', () => withProgram((s, at) => {
  assert.deepEqual(s.runTo(GOAL.OVER), REACHED);
  assert.equal(s.state().steps, 1);
  assert.equal(s.state().pc, at('call1'));
  assert.deepEqual(s.runTo(GOAL.OVER), REACHED);
  assert.equal(s.state().pc, at('back1'));
  assert.equal(s.state().regs[0], 6);
  assert.equal(s.state().regs[9], 0xf000);
  // call rs
  assert.deepEqual(s.runTo(GOAL.OVER), REACHED);
  assert.deepEqual(s.runTo(GOAL.OVER), REACHED);
  assert.equal(s.state().pc, at('back2'));
  assert.equal(s.state().regs[0], 12);
}));

test('runTo address and out: stop in the activation they started in', () => withProgram((s, at) => {
  assert.deepEqual(s.runTo(GOAL.ADDRESS, at('inner')), REACHED);
  assert.deepEqual(s.runTo(GOAL.ADDRESS, at('inner')), REACHED);
  assert.equal(s.state().pc, at('inner'));
  const sp = s.state().regs[9];
  assert.equal(sp, 0xf000 - 16);
  // Over the recursive call: back in this activation, not in a deeper one.
  const start = s.state().steps;
  assert.deepEqual(s.runTo(GOAL.OVER), REACHED);
  assert.equal(s.state().pc, at('after'));
  assert.equal(s.state().regs[9], sp);
  s.goto(start);
  assert.deepEqual(s.runTo(GOAL.OUT), REACHED);
  assert.equal(s.state().pc, at('after'));
  assert.equal(s.state().regs[9], sp + 8);
  assert.equal(s.state().regs[0], 3);
  assert.deepEqual(s.runTo(GOAL.OUT), REACHED);
  assert.equal(s.state().pc, at('back1'));
  // Out of the main program: to the end.
  assert.deepEqual(s.runTo(GOAL.OUT), { status: STATUS.HALTED, pending: false });
  assert.deepEqual(s.output(), [{ kind: 0, value: 12 }]);
  assert.equal(s.horizon(), s.state().steps);
}));

test('runTo continue without a goal is sess_run; a breakpoint inside the call stops over', () => withProgram((s, at) => {
  assert.equal(s.setBreakpoint(at('twice'), true), 1);
  assert.deepEqual(s.runTo(GOAL.ADDRESS, at('call2')), REACHED);
  assert.deepEqual(s.runTo(GOAL.OVER), { status: STATUS.BREAKPOINT, pending: false });
  assert.equal(s.state().pc, at('twice'));
  assert.equal(s.state().status, STATUS.BREAKPOINT);
  assert.deepEqual(s.runTo(GOAL.CONTINUE), { status: STATUS.HALTED, pending: false });
  const digest = s.digest();
  s.reset(-1);
  s.clearBreakpoints();
  assert.equal(s.run(1e9), STATUS.HALTED);
  assert.equal(s.digest(), digest);
}));

test('runTo in small slices reports pending and ends in the same state', () => withProgram((s, at) => {
  s.step(1);
  assert.deepEqual(s.runTo(GOAL.OVER, 0, 1e9), REACHED);
  const whole = s.digest();
  s.goto(1);
  let slices = 0;
  let r;
  do {
    r = s.runTo(slices === 0 ? GOAL.OVER : GOAL.CONTINUE, 0, 4);
    slices += 1;
    assert.equal(s.state().status, STATUS.PAUSED, 'the view holds the plain status');
  } while (r.pending && slices < 1000);
  assert.deepEqual(r, REACHED);
  assert.ok(slices > 5, `${slices} slices`);
  assert.equal(s.digest(), whole);
  assert.equal(s.state().pc, at('back1'));

  // A pending goal is dropped by goto: the next "over" is a single step again.
  s.goto(1);
  assert.deepEqual(s.runTo(GOAL.OVER, 0, 1), { status: STATUS.PAUSED, pending: true });
  s.goto(3);
  const before = s.state().steps;
  assert.deepEqual(s.runTo(GOAL.OVER, 0, 1e9), REACHED);
  assert.equal(s.state().steps, before + 1);

  // "Over" again while one is pending is a new command, not a continuation.
  s.goto(1);
  assert.deepEqual(s.runTo(GOAL.OVER, 0, 1), { status: STATUS.PAUSED, pending: true });
  const inside = s.state().steps;
  assert.deepEqual(s.runTo(GOAL.OVER, 0, 1e9), REACHED);
  assert.equal(s.state().steps, inside + 1);

  // Without a pending goal, continue is a plain run: PAUSED always means "slice used up".
  s.reset(-1);
  assert.deepEqual(s.runTo(GOAL.CONTINUE, 0, 1), { status: STATUS.PAUSED, pending: true });
}));

test('runTo argument errors and raw result codes', () => withProgram((s, at) => {
  const ERR = { status: STATUS_ERROR, pending: false };
  assert.deepEqual(s.runTo(4), ERR);
  assert.deepEqual(s.runTo(GOAL.ADDRESS, 0), ERR);
  assert.deepEqual(s.runTo(GOAL.ADDRESS, at('inner') + 2), ERR);
  assert.deepEqual(s.runTo(GOAL.ADDRESS, 0x4000), ERR);
  assert.equal(s.state().steps, 0);
  const h = s.handle();
  assert.equal(vm.x.sess_run_to(h, GOAL.OUT, 0, 1) >>> 0, 0x100);
  assert.equal(vm.x.sess_run_to(h, GOAL.CONTINUE, 0, 1e6) >>> 0, STATUS.HALTED);
  assert.equal(vm.x.sess_run_to(12345, GOAL.OUT, 0, 1) >>> 0, STATUS_ERROR);

  const fresh = vm.newSession(null);
  assert.deepEqual(fresh.runTo(GOAL.OVER), { status: STATUS.NOT_ASSEMBLED, pending: false });
  fresh.free();
}));
