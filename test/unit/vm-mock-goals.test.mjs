// The stand-in vm-mock.js offers the same runTo as vm.js (docs/ABI.md, "Run goals").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GOAL, STATUS } from '../../web/js/machine.js';
import { loadVm } from '../../web/js/vm-mock.js';

const SOURCE = `\
main:   mov r0, 3
        call sum
back1:  sys WRITE_INT
        halt
sum:    cmp r0, 0
        jz done
        push r0
        sub r0, 1
inner:  call sum
after:  pop r1
        add r0, r1
done:   ret
`;

async function program() {
  const vm = await loadVm();
  const s = vm.newSession(null);
  assert.equal(s.assemble(SOURCE).ok, true);
  const labels = new Map(s.symbols().map((x) => [x.name, x.value]));
  return { s, at: (name) => labels.get(name) };
}

const REACHED = { status: STATUS.PAUSED, pending: false };

test('mock runTo: over, out and address follow the call depth', async () => {
  const { s, at } = await program();
  assert.deepEqual(s.runTo(GOAL.OVER), REACHED);
  assert.equal(s.state().steps, 1);
  assert.deepEqual(s.runTo(GOAL.OVER), REACHED);
  assert.equal(s.state().pc, at('back1'));
  assert.equal(s.state().regs[0], 6);

  s.goto(0);
  assert.deepEqual(s.runTo(GOAL.ADDRESS, at('inner')), REACHED);
  assert.deepEqual(s.runTo(GOAL.ADDRESS, at('inner')), REACHED);
  const sp = s.state().regs[9];
  const start = s.state().steps;
  assert.deepEqual(s.runTo(GOAL.OVER), REACHED);
  assert.equal(s.state().pc, at('after'));
  assert.equal(s.state().regs[9], sp);
  s.goto(start);
  assert.deepEqual(s.runTo(GOAL.OUT), REACHED);
  assert.equal(s.state().pc, at('after'));
  assert.equal(s.state().regs[9], sp + 8);
  assert.deepEqual(s.runTo(GOAL.OUT), REACHED);
  assert.equal(s.state().pc, at('back1'));
  assert.deepEqual(s.runTo(GOAL.OUT), { status: STATUS.HALTED, pending: false });
});

test('mock runTo: slices, breakpoints and errors', async () => {
  const { s, at } = await program();
  s.step(1);
  let r;
  let slices = 0;
  do { r = s.runTo(slices === 0 ? GOAL.OVER : GOAL.CONTINUE, 0, 4); slices += 1; } while (r.pending && slices < 1000);
  assert.deepEqual(r, REACHED);
  assert.ok(slices > 3);
  assert.equal(s.state().pc, at('back1'));

  s.goto(1);
  s.setBreakpoint(at('after'), true);
  assert.deepEqual(s.runTo(GOAL.OVER), { status: STATUS.BREAKPOINT, pending: false });
  assert.equal(s.state().pc, at('after'));
  assert.deepEqual(s.runTo(GOAL.CONTINUE, 0, 1), { status: STATUS.PAUSED, pending: true });
  assert.deepEqual(s.runTo(GOAL.ADDRESS, 2), { status: STATUS.ERROR, pending: false });
  assert.deepEqual(s.runTo(9), { status: STATUS.ERROR, pending: false });
});
