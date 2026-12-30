// Edge cases in the real core and in the model (test/model/machine.mjs), mostly points where
// docs/ISA.md had to be read closely, and the proof that the comparison finds errors. Each case
// names its expected end, so that both machines being wrong in the same way is not enough.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadVm } from '../../web/js/vm.js';
import { SET_PC, runBoth, startBoth, stepBoth } from '../model/lockstep.mjs';
import { FLAG, ModelMachine, SP, STATUS } from '../model/machine.mjs';
import { wasmPath } from './helpers.mjs';

const vm = await loadVm(readFileSync(wasmPath()));

/** Runs `source` in both machines; `regs` ([number, value]) are set first. Returns the model. */
function both(source, { regs = [], pc = null, ...options } = {}) {
  const pair = startBoth(vm, source, options);
  for (const [r, v] of regs) {
    pair.core.setReg(r, v);
    pair.model.regs[r] = v;
  }
  if (pc !== null) {
    pair.core.setReg(SET_PC, pc);
    pair.model.pc = pc;
  }
  const { problem } = runBoth(pair, { memoryEvery: 1 });
  pair.free();
  assert.equal(problem, null, problem);
  return pair.model;
}

const endOf = (m) => (m.fault ? [m.fault.key.replace('fault.', ''), m.fault.args] : m.status);
const HALTED = STATUS.HALTED;

/** Fills `n` bytes from `start` with 'A' and writes the string there. */
const longString = (start, n) => `
        li r1, ${start}
        li r2, ${start + n}
        mov r3, 'A'
fill:   stb r3, [r1]
        add r1, 1
        cmp r1, r2
        jb fill
        li r0, ${start}
        sys WRITE_STR
        halt`;
const fullTape = `
        mov r5, 8192
tape:   sys WRITE_CHAR
        sub r5, 1
        jnz tape`;

test('model edge: strings', () => {
  assert.equal(both(longString(0x4000, 4096)).output.length, 4096);
  assert.deepEqual(endOf(both(longString(0x4000, 4097))), ['string_too_long', { addr: 0x4000 }]);
  // The byte after 4096 characters is read, and checked, like the others.
  assert.deepEqual(endOf(both(longString(0xf000, 4096))), ['out_of_range', { addr: 0x10000, access: 'r' }]);
  assert.deepEqual(endOf(both(longString(0x7ff0, 16))), ['heap_unallocated', { addr: 0x8000 }]);
  // The string is checked before the space on the tape; the empty string always fits.
  assert.deepEqual(endOf(both(fullTape + longString(0x4000, 4097))), ['string_too_long', { addr: 0x4000 }]);
  assert.deepEqual(endOf(both(fullTape + longString(0x4000, 1))), ['output_limit', {}]);
  assert.equal(endOf(both(`${fullTape}\n li r0, 0x4000\n sys WRITE_STR\n halt`)), HALTED);
  assert.deepEqual(endOf(both('mov r0, -1\n sys WRITE_STR')), ['out_of_range', { addr: 0xffffffff, access: 'r' }]);
});

test('model edge: sp far outside the stack', () => {
  const end = (instruction, sp) => endOf(both(`${instruction}\nf: halt`, { regs: [[SP, sp]] }));
  for (const push of ['push r1', 'call f']) {
    // sp − 4 is meant without wrap-around: sp = 0 is an overflow, not an underflow.
    assert.deepEqual([0, 4, 0xd000].map((sp) => end(push, sp)[0]), Array(3).fill('stack_overflow'));
    assert.deepEqual([0xf004, 0x80000000, 0xfffffffc].map((sp) => end(push, sp)[0]), Array(3).fill('stack_underflow'));
    assert.deepEqual([1, 0xffffffff].map((sp) => end(push, sp)[0]), Array(2).fill('stack_misaligned'));
    assert.equal(end(push, 0xd004), HALTED);
  }
  for (const pop of ['pop r1', 'ret']) {
    assert.deepEqual([0, 0xcffc].map((sp) => end(pop, sp)[0]), Array(2).fill('stack_overflow'));
    assert.deepEqual([0xf000, 0xfffffffc].map((sp) => end(pop, sp)[0]), Array(2).fill('stack_underflow'));
    assert.deepEqual(end(pop, 0xefff), ['stack_misaligned', { sp: 0xefff }]);
  }
});

test('model edge: pc and jump targets', () => {
  // nop, halt, the zero word, the trap word; pc can only leave the code through the debugger.
  const at = (pc) => endOf(both('nop\n halt', { pc }));
  for (const pc of [0, 0xfc, 0x101, 0x102, 0x110, 0x4000, 0xfffffffc]) assert.deepEqual(at(pc), ['exec_outside_code', {}]);
  assert.deepEqual(at(0x108), ['zero_instruction', {}]);
  assert.equal(at(0x10c), HALTED);
  // Targets below 0 wrap modulo 2^32.
  assert.deepEqual(endOf(both('jmp -2096896')), ['bad_jump_target', { target: 0x100000000 - 2096896 }]);
  assert.deepEqual(endOf(both('call sp')), ['bad_jump_target', { target: 0xf000 }]);
});

test('model edge: budget and seeds', () => {
  assert.equal(both('mul r0, r0\n halt', { budget: 3 }).status, STATUS.BUDGET_EXCEEDED);
  assert.equal(both('mul r0, r0\n halt', { budget: 4 }).status, HALTED);
  // The budget is checked before the fetch: here the next word is 0, which would be a fault.
  assert.equal(both('mul r0, r0', { budget: 3 }).status, STATUS.BUDGET_EXCEEDED);
  assert.deepEqual(endOf(both('mul r0, r0', { budget: 4 })), ['zero_instruction', {}]);
  for (const seed of [0, 1, 0x80000000, 0xffffffff]) assert.equal(both('sys RAND\n sys RAND\n sys RAND\n halt', { seed }).status, HALTED);
});

test('model edge: heap', () => {
  const lines = (...l) => [...l, 'halt'].join('\n');
  const [alloc, free] = [(n) => `li r0, ${n}\n sys ALLOC`, (r) => `mov r0, ${r}\n sys FREE`];
  for (const n of [1, 3, 4, 5, 8, 9, 12, 16368, 16369, 16376]) {
    const m = both(lines(alloc(n), 'mov r4, r0', free('r4')));
    assert.deepEqual([m.regs[4], endOf(m)], [0x8000, HALTED], `size ${n}`);
  }
  for (const n of [0, 16377, 16384, -1, -8, -9]) assert.equal(both(lines(alloc(n))).regs[0], 0, `size ${n}`);
  assert.deepEqual(endOf(both(lines(alloc(8), 'mov r4, r0', free('r4'), free('r4')))), ['double_free', { addr: 0x8000 }]);
  // A freed address inside a newer block, or in its red zone, is no longer the start of a block.
  const two = [alloc(8), 'mov r4, r0', alloc(8), 'mov r5, r0', free('r4'), free('r5')];
  assert.deepEqual(endOf(both(lines(...two, alloc(40), free('r5')))), ['invalid_free', { addr: 0x8010 }]);
  assert.deepEqual(endOf(both(lines(...two, alloc(16), free('r5')))), ['invalid_free', { addr: 0x8010 }]);
  assert.deepEqual(endOf(both(lines(...two, alloc(8), free('r5')))), ['double_free', { addr: 0x8010 }]);
  assert.equal(endOf(both(lines(...two, alloc(8), free('r4')))), HALTED);
  for (const addr of [0x8001, 0x4000, 0xffff8000]) assert.deepEqual(endOf(both(lines(`li r0, ${addr}\n sys FREE`))), ['invalid_free', { addr }]);
});

test('model edge: heap_check = off', () => {
  // Free, red-zone and freed memory can be used; the other checks stay.
  const source = 'mov r0, 8\n sys ALLOC\n ld r1, [r0 + 8]\n st r1, [r0 + 64]\n mov r4, r0\n sys FREE\n ld r2, [r4]\n ldb r3, [r4 + 15]\n';
  const m = both(`${source} mov r0, r4\n sys FREE`, { heapCheck: false });
  assert.deepEqual([m.regs[2], m.regs[3], m.fault.key], [0xdddddddd, 0xdd, 'fault.double_free']);
  assert.equal(both(source).fault.key, 'fault.heap_overflow');
});

test('model edge: random ALLOC, FREE and accesses', () => {
  // Four instructions, started in random order by setting pc: many blocks of mixed size, reused.
  const [ALLOC, FREE, LOAD, STORE] = [0x100, 0x104, 0x108, 0x10c];
  let seed = 1;
  const below = (n) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
  const ends = new Set();
  for (let run = 0; run < 40; run++) {
    const pair = startBoth(vm, 'sys ALLOC\n sys FREE\n ldb r1, [r0]\n stb r1, [r0]', { budget: 10000000, heapCheck: run % 4 !== 0 });
    const old = [];
    for (let k = 0; k < 150 && pair.model.status === STATUS.PAUSED; k++) {
      const live = pair.model.liveBlocks();
      const block = live.length ? live[below(live.length)] : null;
      let [pc, r0] = [ALLOC, below(6) ? 1 + below(200) : below(6000)];
      if (block && below(3) === 0) [pc, r0] = [FREE, block.addr];
      else if (block && below(3) === 0) [pc, r0] = [below(2) ? LOAD : STORE, block.addr + below(block.size)];
      else if (below(60) === 0) [pc, r0] = [[FREE, LOAD, STORE][below(3)], old.length ? old[below(old.length)] + 4 * below(3) : 0x8000 + below(0x4000)];
      if (pc === FREE) old.push(r0);
      pair.core.setReg(0, r0);
      pair.core.setReg(SET_PC, pc);
      Object.assign(pair.model, { pc });
      pair.model.regs[0] = r0;
      const problem = stepBoth(pair, { withMemory: true });
      assert.equal(problem, null, `run ${run}, operation ${k}\n${problem}`);
    }
    ends.add(pair.model.fault?.key ?? 'none');
    pair.free();
  }
  assert.ok(ends.size >= 4, [...ends].join(', '));
});

test('model: deliberate errors in the model are found', () => {
  const source = `
        mov r0, 3
        sub r1, r0, 5
        mov r0, 12
        sys ALLOC
        sys FREE
        push r1
        pop r2
        sys RAND
        sys WRITE_INT
        mov r0, 'x'
        stb r0, [0x4321]
        mov r3, 0
        div r1, r1, r3`;
  const report = (Model) => {
    const pair = startBoth(vm, source, { Model });
    const { problem } = runBoth(pair);
    pair.free();
    return problem;
  };
  assert.equal(report(ModelMachine), null);

  /** A model that does `change` after every instruction with one of these names. */
  const wrong = (names, change) => class extends ModelMachine {
    execute(i) {
      super.execute(i);
      if (names.includes(i.name)) change(this, i);
    }
  };
  // Inverted C for `sub` (the ARM convention instead of the x86 one).
  assert.match(report(wrong(['sub'], (m) => { m.flags ^= FLAG.C; })), /^step 1, instruction 0x0104: sub r1, r0, 5 .*\n {2}flags: core 6, model 2\n/);
  assert.match(report(wrong(['push'], (m) => { m.regs[SP] -= 4; })), /instruction .*: push r1 .*\n {2}sp: core 0x0000EFFC, model 0x0000EFF8/);
  assert.match(report(wrong(['pop'], (m) => { m.cycles += 1; })), /: pop r2 .*\n {2}cycles: /);
  assert.match(report(wrong(['stb'], (m) => { m.memory[0x4322] = 1; })), /memory at 0x4322: core 0x00, model 0x01/);
  assert.match(report(wrong(['sys'], (m, i) => { if (i.imm === 7) m.shadow[4] = 0; })), /heap shadow at granule 0x8010: core 0x02, model 0x00/);
  assert.match(report(wrong(['sys'], (m, i) => { if (i.imm === 2) m.output[0].value ^= 1; })), /: sys WRITE_INT .*\n {2}output\[0\]: core 0\//);
  assert.match(report(wrong(['pop'], (m) => { m.pc += 4; })), /: pop r2 .*\n {2}pc: core/);
  assert.match(report(wrong(['pop'], (m) => { m.steps += 1; })), /: pop r2 .*\n {2}steps: core/);
  assert.match(report(wrong(['sys'], (m, i) => { if (i.imm === 2) m.output.pop(); })), /: sys WRITE_INT .*\n {2}output length: core 1, model 0/);
  assert.match(report(wrong(['sys'], (m, i) => { if (i.imm === 7) m.blocks.clear(); })), /heap blocks: core \[\{"addr":32768,"size":12,"live":false\}\], model \[\]/);
  assert.match(report(class extends ModelMachine {
    step() {
      const status = super.step();
      if (this.fault) this.fault.args = { extra: 1 };
      return status;
    }
  }), /: div r1, r1, r3 .*\n {2}fault: core fault\.div_zero \{\} .*model fault\.div_zero \{"extra":1\}/);
  assert.match(report(class extends ModelMachine {
    fetch() {
      const i = super.fetch();
      return i.name === 'div' ? { ...i, name: 'divu', alu: 'xor' } : i;
    }
  }), /status: core 2, model 0/);
});
