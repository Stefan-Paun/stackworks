// Unit tests of the second machine in test/model/machine.mjs. They need no build: the expected
// values come from docs/ISA.md, tests/vectors/alu.txt (worked out by hand) and the word comments
// of tests/asm/instructions.s. test/wasm/model-*.test.mjs compare the model with the real core.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { FLAG, ModelMachine, OPCODES, SP, STATUS, alu, conditionHolds, decode } from '../model/machine.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');

const HALT = 0x01000000;
const RET = 0x08000000;
const sys = (n) => 0x04000000 + n;
const [READ_INT, WRITE_INT, READ_CHAR, WRITE_CHAR, WRITE_STR, ALLOC, FREE, RAND] = [1, 2, 3, 4, 5, 6, 7, 8].map(sys);

/** A machine with `words` at 0x0100; `regs` and `memory` ([address, word]) are set before the run. */
function machine(words, { regs = {}, memory = [], ...config } = {}) {
  const image = new Uint8Array(65536);
  const view = new DataView(image.buffer);
  words.forEach((w, i) => view.setUint32(0x100 + 4 * i, w, true));
  for (const [addr, w] of memory) view.setUint32(addr, w, true);
  const m = new ModelMachine({ image, codeEnd: 0x100 + 4 * words.length, ...config });
  for (const [r, v] of Object.entries(regs)) m.regs[r] = v >>> 0;
  return m;
}

function run(m) {
  while (m.step() === STATUS.PAUSED);
  return m;
}

/** Runs one instruction that must fault and checks that nothing else changed. */
function faultOf(words, options) {
  const m = machine(words, options);
  const before = structuredClone({ regs: m.regs, memory: m.memory, shadow: m.shadow, flags: m.flags, output: m.output });
  assert.equal(m.step(), STATUS.FAULT);
  assert.deepEqual({ regs: m.regs, memory: m.memory, shadow: m.shadow, flags: m.flags, output: m.output }, before);
  assert.deepEqual([m.pc, m.steps, m.cycles, m.fault.pc, m.fault.step], [0x100, 0, 0, 0x100, 0]);
  return [m.fault.key.replace('fault.', ''), m.fault.args];
}

test('model: ALU vectors', () => {
  const number = (t) => Number(t.startsWith('-') ? BigInt.asUintN(32, BigInt(t)) : BigInt(t));
  const seen = new Set();
  let count = 0;
  for (const raw of read('tests', 'vectors', 'alu.txt').split('\n')) {
    const line = raw.split('#')[0].trim();
    if (!line) continue;
    const [left, right] = line.split('->').map((s) => s.trim().split(/\s+/));
    const [op, a, b] = [left[0], number(left[1]), number(left[2])];
    if (right[0] === 'fault.div_zero') {
      assert.throws(() => alu(op, a, b), { key: 'fault.div_zero' }, line);
    } else {
      const flags = right[1] === '-' ? 0 : [...right[1]].reduce((f, name) => f | FLAG[name], 0);
      assert.deepEqual(alu(op, a, b), { result: number(right[0]), flags }, line);
    }
    seen.add(op);
    count++;
  }
  assert.equal(seen.size, 15);
  assert.ok(count >= 60, `only ${count} vectors`);
});

test('model: mandatory encodings', () => {
  const fields = (word) => {
    const { name, a, b, c, imm } = decode(word);
    return [name, a, b, c, imm];
  };
  assert.deepEqual(fields(0x20123000), ['add', 1, 2, 3, 0]);
  assert.deepEqual(fields(0x3012ffff), ['add', 1, 2, 0, -1]);
  assert.deepEqual(fields(0x5008fff8), ['ld', 0, 8, 0, -8]);
  assert.deepEqual(fields(0x500f4000), ['ld', 0, 15, 0, 0x4000]);
  assert.deepEqual(fields(0x58800000), ['push', 8, 0, 0, 0]);
  assert.deepEqual(fields(0x601ffffd), ['jmp', 1, 0, 0, -3]);
  assert.deepEqual(fields(0x04000002), ['sys', 0, 0, 0, 2]);
  assert.deepEqual(fields(0x01000000), ['halt', 0, 0, 0, 0]);
});

test('model: decodes every word of the assembler golden file', () => {
  const words = [...read('tests', 'asm', 'instructions.s').matchAll(/expect-word:((?:\s+0x[0-9A-Fa-f]{8})+)/g)]
    .flatMap((m) => m[1].trim().split(/\s+/).map(Number));
  assert.ok(words.length > 100);
  for (const w of words) assert.ok(decode(w), `0x${w.toString(16)}`);
});

test('model: strict decoding', () => {
  assert.equal(OPCODES.size, 51);
  for (let op = 0; op < 256; op++) if (!OPCODES.has(op)) assert.equal(decode(op * 0x1000000), null);
  const invalid = [
    0x01000001, 0x02100000, 0x08010000, // format N with non-zero bits
    0x04100002, 0x04010002, // sys: A and B
    0x10120001, 0x10121000, 0x11110000, 0x12110000, // mov, movhi: unused fields
    0x20a23000, 0x201a3000, 0x2012a000, 0x20123001, // register codes, bits 11–0
    0x2d123000, 0x3e120000, // cmp, tst: field A
    0x3a120020, 0x3b12ffff, // shift width above 31
    0x201f3000, 0x301f0000, // 15 is only allowed as a base
    0x501a0000, 0x501e0000, 0x50f00000, // base 10–14, register 15
    0x58110000, 0x59101000, 0x62110000, 0x63100001, 0x60f00000, 0x61100000,
  ];
  for (const w of invalid) assert.equal(decode(w), null, `0x${w.toString(16)}`);
  for (const w of [0x131f0000, 0x501f0000, 0x541f0000, 0x60e00000, 0x3a12001f, 0x0400ffff]) assert.ok(decode(w), `0x${w.toString(16)}`);
});

test('model: jump conditions after cmp', () => {
  const values = [0, 1, 5, 0x7fffffff, 0x80000000, 0xffffffff];
  for (const a of values) {
    for (const b of values) {
      const { flags } = alu('cmp', a, b);
      const [sa, sb] = [a | 0, b | 0];
      const expected = [true, a === b, a !== b, sa < sb, sa >= sb, sa <= sb, sa > sb, a < b, a >= b, a <= b, a > b];
      assert.deepEqual(expected.map((_, code) => conditionHolds(code, flags)), expected, `${a} ${b}`);
    }
  }
  assert.deepEqual([11, 12, 13, 14].map((c) => conditionHolds(c, FLAG.N)), [true, false, false, true]);
  assert.deepEqual([11, 12, 13, 14].map((c) => conditionHolds(c, FLAG.V)), [false, true, true, false]);
});

test('model: a small program with a call, cycles and the initial state', () => {
  // mov r0, 5 / call f / sys WRITE_INT / halt / f: mul r0, r0, r0 / ret
  const m = machine([0x11000005, 0x61000003, WRITE_INT, HALT, 0x22000000, RET]);
  assert.deepEqual([m.pc, m.flags, m.regs], [0x100, 0, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0xf000]]);
  run(m);
  assert.deepEqual([m.status, m.pc, m.steps, m.cycles], [STATUS.HALTED, 0x10c, 6, 1 + 2 + 3 + 2 + 4 + 1]);
  assert.deepEqual(m.output, [{ kind: 0, value: 25 }]);
  assert.equal(m.readWord(0xeffc), 0x108); // the return address stays below sp
});

test('model: budget is checked before the instruction', () => {
  const words = [0x22000000, HALT]; // mul (3 cycles), halt
  assert.equal(run(machine(words, { budget: 3 })).status, STATUS.BUDGET_EXCEEDED);
  assert.equal(run(machine(words, { budget: 4 })).status, STATUS.HALTED);
});

test('model: fetch and jump faults', () => {
  assert.deepEqual(faultOf([0]), ['zero_instruction', {}]);
  assert.deepEqual(faultOf([0x03000000]), ['illegal_instruction', { word: 0x03000000 }]);
  assert.deepEqual(faultOf([0x60000001]), ['bad_jump_target', { target: 0x104 }]);
  assert.deepEqual(faultOf([0x600ffeff]), ['bad_jump_target', { target: 0xfffffcfc }]);
  assert.deepEqual(faultOf([0x62100000], { regs: { 1: 0x102 } }), ['bad_jump_target', { target: 0x102 }]);
  // call checks its target before the stack; ret checks the stack before the target.
  assert.deepEqual(faultOf([0x63100000], { regs: { 1: 0, [SP]: 1 } }), ['bad_jump_target', { target: 0 }]);
  assert.deepEqual(faultOf([RET], { regs: { [SP]: 0xe002 } }), ['stack_misaligned', { sp: 0xe002 }]);
  assert.deepEqual(faultOf([RET], { regs: { [SP]: 0xe000 }, memory: [[0xe000, 7]] }), ['bad_return_address', { target: 7 }]);
  const m = machine([0x60100005, HALT]); // jz is not taken and does not check its target
  assert.equal(run(m).status, STATUS.HALTED);
});

test('model: order of the memory checks', () => {
  const ld = 0x50010000; // ld r0, [r1]
  const st = 0x54010000;
  const stb = 0x55010000;
  const at = (word, address) => faultOf([word], { regs: { 1: address } });
  assert.deepEqual(at(ld, 0x10001), ['out_of_range', { addr: 0x10001, access: 'r' }]);
  assert.deepEqual(at(st, 0xffffffff), ['out_of_range', { addr: 0xffffffff, access: 'w' }]);
  assert.deepEqual(at(ld, 2), ['misaligned', { addr: 2, size: 4 }]);
  assert.deepEqual(at(st, 0xc001), ['misaligned', { addr: 0xc001, size: 4 }]);
  assert.deepEqual(at(stb, 0xff), ['null_access', { addr: 0xff, access: 'w' }]);
  assert.deepEqual(at(ld, 0xcffc), ['guard_page', { addr: 0xcffc, access: 'r' }]);
  assert.deepEqual(at(stb, 0x3fff), ['write_to_code', { addr: 0x3fff }]);
  assert.deepEqual(at(ld, 0x8000), ['heap_unallocated', { addr: 0x8000 }]);
  assert.equal(machine([ld], { regs: { 1: 0x100 } }).step(), STATUS.PAUSED); // code is readable
  assert.equal(machine([st], { regs: { 1: 0x8000 }, heapCheck: false }).step(), STATUS.PAUSED);
});

test('model: byte loads, push sp and pop sp', () => {
  const m = machine([0x51010000, 0x52210000, 0x58900000, 0x59900000, HALT], { regs: { 1: 0x4001 }, memory: [[0x4000, 0x8000]] });
  m.step();
  m.step();
  assert.deepEqual([m.regs[0], m.regs[2]], [0x80, 0xffffff80]);
  m.step();
  assert.deepEqual([m.regs[SP], m.readWord(0xeffc)], [0xeffc, 0xf000]);
  m.step();
  assert.equal(m.regs[SP], 0xf000);
});

test('model: stack limits', () => {
  const push = 0x58000000;
  const pop = 0x59000000;
  const at = (word, sp) => faultOf([word, HALT], { regs: { [SP]: sp } })[0];
  assert.deepEqual([0xd000, 0, 0xf004, 0xd001].map((sp) => at(push, sp)), ['stack_overflow', 'stack_overflow', 'stack_underflow', 'stack_misaligned']);
  assert.deepEqual([0xcffc, 0xf000, 0xefff].map((sp) => at(pop, sp)), ['stack_overflow', 'stack_underflow', 'stack_misaligned']);
});

test('model: system calls', () => {
  assert.deepEqual(faultOf([READ_INT]), ['input_end', {}]);
  assert.deepEqual(faultOf([sys(0)]), ['unknown_syscall', { n: 0 }]);
  assert.deepEqual(faultOf([sys(9)]), ['unknown_syscall', { n: 9 }]);
  const m = run(machine([READ_CHAR, WRITE_INT, WRITE_CHAR, 0x130f4000, WRITE_STR, HALT], { memory: [[0x4000, 0x00006948]] }));
  assert.equal(m.status, STATUS.HALTED);
  assert.deepEqual(m.output.map((e) => [e.kind, e.value]), [[0, -1], [1, 255], [1, 0x48], [1, 0x69]]);
  // xorshift32 with shifts 13, 17, 5: the well-known first values for seed 1.
  const r = machine([RAND, RAND], { seed: 1 });
  r.step();
  assert.equal(r.regs[0], 270369);
  r.step();
  assert.equal(r.regs[0], 67634689);
});

test('model: a full tape and a string without an end write nothing', () => {
  const loop = [WRITE_CHAR, 0x31110001, 0x602ffffe]; // l: sys WRITE_CHAR / sub r1, r1, 1 / jnz l
  const m = run(machine([...loop, WRITE_INT, HALT], { regs: { 1: 8192 } }));
  assert.deepEqual([m.fault.key, m.output.length], ['fault.output_limit', 8192]);
  const text = Array.from({ length: 1025 }, (_, i) => [0x4000 + 4 * i, 0x41414141]);
  assert.deepEqual(faultOf([WRITE_STR], { regs: { 0: 0x4000 }, memory: text }), ['string_too_long', { addr: 0x4000 }]);
  const exact = run(machine([WRITE_STR, HALT], { regs: { 0: 0x4000 }, memory: text.slice(0, 1024) }));
  assert.deepEqual([exact.status, exact.output.length], [STATUS.HALTED, 4096]);
});

test('model: heap layout, fill patterns and free errors', () => {
  const m = machine([ALLOC, FREE, FREE], { regs: { 0: 9 } });
  m.step();
  assert.equal(m.regs[0], 0x8000);
  assert.deepEqual([...m.shadow.subarray(0, 7)], [1, 1, 1, 3, 3, 3, 0]);
  assert.deepEqual([m.readWord(0x8000), m.readWord(0x8008), m.readWord(0x800c)], [0xcdcdcdcd, 0xcdcdcdcd, 0]);
  assert.deepEqual(m.liveBlocks(), [{ addr: 0x8000, size: 9 }]);
  m.step();
  assert.deepEqual([...m.shadow.subarray(0, 7)], [2, 2, 2, 2, 2, 2, 0]);
  assert.deepEqual([m.readWord(0x8000), m.readWord(0x8014), m.readWord(0x8018)], [0xdddddddd, 0xdddddddd, 0]);
  m.step();
  assert.deepEqual([m.fault.key, m.fault.args], ['fault.double_free', { addr: 0x8000 }]);

  const alloc = (size) => { const x = machine([ALLOC], { regs: { 0: size } }); x.step(); return x.regs[0]; };
  assert.deepEqual([0, 1, 16376, 16377, 0xffffffff].map(alloc), [0, 0x8000, 0x8000, 0, 0]);
  assert.deepEqual(faultOf([FREE], { regs: { 0: 0x8004 } }), ['invalid_free', { addr: 0x8004 }]);
  assert.equal(machine([FREE]).step(), STATUS.PAUSED); // FREE of 0 does nothing
});
