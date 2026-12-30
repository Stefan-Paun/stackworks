// Single instructions in the real core and in the model (test/model/machine.mjs): every valid
// opcode with random operands, registers full of edge values, and invalid instruction words.
// The random numbers are fixed, so a failure is repeatable.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadVm } from '../../web/js/vm.js';
import { REGISTERS, SET_FLAGS, SET_PC, startBoth, stepBoth } from '../model/lockstep.mjs';
import { OPCODES, STATUS, decode } from '../model/machine.mjs';
import { instructionText } from '../model/text.mjs';
import { wasmPath } from './helpers.mjs';

const vm = await loadVm(readFileSync(wasmPath()));

const CODE = 0x100;
const EDGES = [0, 1, 2, 31, 32, 33, 0x7fff, 0x8000, 0xffff, 0x10000, 0x7ffffffe, 0x7fffffff, 0x80000000, 0x80000001, 0xffff8000, 0xfffffffe, 0xffffffff];
/** Both sides of every segment border, and the heap blocks of PROLOGUE. */
const ADDRESSES = [
  0, 4, 0xfc, 0xff, 0x100, 0x104, 0x3ffc, 0x3fff, 0x4000, 0x4001, 0x4002, 0x4010, 0x5ffc, 0x5fff, 0x6000, 0x7ffc, 0x7fff,
  0x8000, 0x8007, 0x8008, 0x8010, 0x8014, 0x8018, 0x801c, 0x8020, 0x8028, 0x8030, 0xbffc, 0xbfff, 0xc000, 0xcffc, 0xcfff,
  0xd000, 0xd004, 0xe000, 0xeff8, 0xeffc, 0xefff, 0xf000, 0xf001, 0xf004, 0xfffc, 0xffff, 0x10000, 0x10004, 0xfffffffc, 0xffffffff,
];
/** Leaves an allocated block (0x8000), a freed one (0x8010) and one with a long red zone (0x8028). */
const PROLOGUE = ['mov r0, 8', 'sys ALLOC', 'mov r0, 16', 'sys ALLOC', 'mov r4, r0', 'mov r0, 1', 'sys ALLOC', 'mov r0, r4', 'sys FREE'];

/** mulberry32: a small generator with a fixed seed. */
function generator(seed) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  const below = (n) => next() % n;
  return { next, below, pick: (list) => list[below(list.length)] };
}

/** A random valid word of `opcode` for an instruction at `address`. */
function randomWord(rng, opcode, address, codeWords) {
  const { fields } = OPCODES.get(opcode);
  const register = (kind) => {
    if (kind === '0') return 0;
    if (kind === 'k') return rng.below(15);
    if (kind === 'b' && rng.below(4) === 0) return 15;
    return rng.below(10);
  };
  const a = register(fields[0]);
  if (fields[1] === 'rel20') {
    const here = (address - CODE) / 4;
    const distance = rng.pick([rng.below(codeWords + 4) - here, -here - 1, 0, 1, rng.next() >> 12, -0x80000, 0x7ffff]);
    return ((opcode << 24) | (a << 20) | (distance & 0xfffff)) >>> 0;
  }
  const b = register(fields[1]);
  const imm16 = {
    s16: () => rng.pick([0, 1, 0xffff, 0x7fff, 0x8000, 31, 32, 33, rng.below(0x10000)]),
    sh: () => rng.pick([0, 1, 31, rng.below(32)]),
    sys: () => rng.pick([1, 2, 3, 4, 5, 6, 7, 8, 5, 6, 7, 0, 9, 99, 0xffff]),
    mem: () => (b === 15 ? rng.pick(ADDRESSES) & 0xffff : rng.pick([0, 4, 0xfffc, 0xfff8, 1, 0x7fff, 0x8000, rng.below(0x10000)])),
  };
  imm16.u16 = imm16.s16;
  const low = imm16[fields[2]] ? imm16[fields[2]]() : register(fields[2]) << 12;
  return ((opcode << 24) | (a << 20) | (b << 16) | low) >>> 0;
}

const randomValue = (rng) => (rng.below(2) ? rng.pick(EDGES) : rng.next());

/** Random registers, steered so that memory, stack and jump instructions often succeed. */
function randomRegisters(rng, i, end) {
  const regs = REGISTERS.map(() => randomValue(rng));
  if (rng.below(4) !== 0) regs[9] = rng.pick([0xf000, 0xeffc, 0xe000, 0xd004, 0xd000, 0xcffc, 0xf004, 0xe002, 0]);
  const aim = rng.below(8) !== 0;
  if (aim && i.fields[2] === 'mem' && i.b !== 15) regs[i.b] = (rng.pick(ADDRESSES) - i.imm) >>> 0;
  if (aim && (i.op === 0x62 || i.op === 0x63)) regs[i.a] = rng.pick([CODE, CODE + 4, end - 4, end, end - 8, CODE - 4, CODE + 2]);
  if (aim && i.name === 'sys') {
    const sizes = [0, 1, 3, 4, 5, 8, 9, 24, 100, 0x3fc0, 0x3fe0, 0x4000];
    const blocks = [0, 0x8000, 0x8001, 0x8004, 0x8008, 0x8010, 0x8028, 0x8030, 0x4000, 0xbff8];
    regs[0] = rng.pick(i.imm === 6 ? sizes : i.imm === 7 ? blocks : ADDRESSES);
  }
  return regs;
}

/** Puts both machines at `pc` with the given registers and flags. */
function place(pair, pc, regs, flags) {
  const { core, model } = pair;
  regs.forEach((v, r) => assert.equal(core.setReg(r, v), STATUS.PAUSED));
  assert.equal(core.setReg(SET_FLAGS, flags), STATUS.PAUSED);
  assert.equal(core.setReg(SET_PC, pc), STATUS.PAUSED);
  model.regs = [...regs];
  model.flags = flags;
  model.pc = pc;
}

function stepAndCompare(pair, what) {
  const problem = stepBoth(pair, { withMemory: true });
  assert.equal(problem, null, `${what}\n${problem}`);
  return pair.model.fault?.key ?? 'ok';
}

test('model: every opcode with random operands and registers', () => {
  const VARIANTS = 24;
  const ROUNDS = 12;
  const seen = new Map();
  for (const opcode of OPCODES.keys()) {
    const rng = generator(opcode);
    const firstAddress = CODE + 4 * PROLOGUE.length;
    const words = Array.from({ length: VARIANTS }, (_, k) => randomWord(rng, opcode, firstAddress + 4 * k, PROLOGUE.length + VARIANTS + 2));
    const source = [...PROLOGUE, ...words.map((w, k) => instructionText(decode(w), firstAddress + 4 * k))].join('\n');
    // Memory full of numbers: code addresses on the stack for `ret`, sign edges of a byte elsewhere.
    const set = ADDRESSES.filter((a) => a % 4 === 0 && a >= 0x4000 && a < 0x10000 && (a < 0x8000 || a >= 0xd000))
      .map((a) => [a, a >= 0xd000 && a < 0xf000 && rng.below(4) ? CODE + 4 * rng.below(8) : rng.pick([rng.next(), 0x80ff7f80])]);
    const pair = startBoth(vm, source, { set, budget: 10000000, seed: opcode });
    const start = () => {
      pair.reset();
      for (const line of PROLOGUE) stepAndCompare(pair, line);
    };
    start();
    const outcomes = new Set();
    words.forEach((word, k) => {
      const address = firstAddress + 4 * k;
      assert.equal(pair.model.readWord(address), word, `encoding of "${instructionText(decode(word), address)}"`);
      const rounds = opcode === 0x04 ? 10 * ROUNDS : ROUNDS; // `sys` is eight instructions in one
      for (let round = 0; round < rounds; round++) {
        if (pair.model.status !== STATUS.PAUSED) start();
        place(pair, address, randomRegisters(rng, decode(word), pair.codeEnd), rng.below(16));
        outcomes.add(stepAndCompare(pair, `opcode 0x${opcode.toString(16)}, variant ${k}, round ${round}`));
      }
    });
    pair.free();
    seen.set(opcode, outcomes);
  }
  // The comparison is only worth something if the interesting outcomes really occurred.
  for (const [opcode, outcomes] of seen) {
    assert.ok(outcomes.has('ok'), `opcode 0x${opcode.toString(16)} never succeeded`);
  }
  const all = new Set([...seen.values()].flatMap((s) => [...s]).filter((k) => k !== 'ok'));
  const expected = [
    'bad_jump_target', 'bad_return_address', 'null_access', 'out_of_range', 'guard_page', 'write_to_code', 'misaligned',
    'stack_overflow', 'stack_underflow', 'stack_misaligned', 'div_zero', 'input_end', 'heap_unallocated', 'heap_overflow',
    'use_after_free', 'invalid_free', 'double_free', 'unknown_syscall',
  ];
  assert.deepEqual([...all].sort(), expected.map((k) => `fault.${k}`).sort());
});

test('model: all pairs of edge values for every ALU operation', () => {
  const opcodes = [...OPCODES].filter(([op, info]) => info.alu && op < 0x30);
  const immediates = opcodes.map(([op]) => op + 0x10).filter((op) => OPCODES.get(op).fields[2] !== 'sh');
  // op r2, r0, r1 (cmp and tst have no target register), then op r2, r0, imm for the 16-bit edges.
  const target = (op) => (OPCODES.get(op).fields[0] === '0' ? 0 : 2);
  const words = [
    ...opcodes.map(([op]) => ((op << 24) | (target(op) << 20) | (0 << 16) | (1 << 12)) >>> 0),
    ...immediates.flatMap((op) => [0, 1, 31, 32, 33, 0x7fff, 0x8000, 0xffff].map((imm) => ((op << 24) | (target(op) << 20) | imm) >>> 0)),
  ];
  const source = words.map((w, k) => instructionText(decode(w), CODE + 4 * k)).join('\n');
  const pair = startBoth(vm, source, { budget: 10000000 });
  words.forEach((word, k) => {
    for (const x of EDGES) {
      for (const y of word >>> 24 < 0x30 ? EDGES : [0]) {
        if (pair.model.status !== STATUS.PAUSED) pair.reset();
        place(pair, CODE + 4 * k, [x, y, 7, 0, 0, 0, 0, 0, 0, 0xf000], 15);
        stepAndCompare(pair, `r0 = ${x}, r1 = ${y}`);
      }
    }
  });
  pair.free();
});

test('model: invalid and random instruction words', () => {
  const rng = generator(2);
  const words = [];
  // Every opcode byte with nothing else, and each valid instruction with one damaged nibble.
  for (let op = 1; op < 256; op++) words.push((op << 24) >>> 0);
  for (const op of OPCODES.keys()) {
    for (let k = 0; k < 24; k++) words.push((randomWord(rng, op, CODE, 100) ^ ((1 + rng.below(15)) << (4 * rng.below(6)))) >>> 0);
  }
  for (let k = 0; k < 500; k++) words.push(rng.next());
  const outcomes = new Map();
  // `set` writes the words over a text segment full of `nop`.
  for (let at = 0; at < words.length; at += 400) {
    const part = words.slice(at, at + 400);
    const pair = startBoth(vm, 'nop\n'.repeat(part.length), { set: part.map((w, k) => [CODE + 4 * k, w]), budget: 10000000 });
    part.forEach((word, k) => {
      if (pair.model.status !== STATUS.PAUSED) pair.reset();
      place(pair, CODE + 4 * k, [0x4000, 1, 2, 3, 4, 5, 6, 7, 0xe000, 0xe000], rng.below(16));
      const outcome = stepAndCompare(pair, `word 0x${word.toString(16)}`);
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
    });
    pair.free();
  }
  assert.ok(outcomes.get('fault.illegal_instruction') > 500 && outcomes.get('ok') > 100, JSON.stringify([...outcomes]));
});
