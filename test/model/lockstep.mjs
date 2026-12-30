// Runs a program in the real core (through web/js/vm.js) and in the model (machine.mjs) side by
// side and reports the first difference. Used by tools/model-differential.mjs and by
// test/wasm/model-*.test.mjs.
import { ModelMachine, STATUS } from './machine.mjs';

export const REGISTERS = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'fp', 'sp'];
/** Register numbers of `Session.setReg` beyond the ten registers. */
export const SET_FLAGS = 10;
export const SET_PC = 11;

const STATUS_NAMES = { 0: 'PAUSED', 1: 'HALTED', 2: 'FAULT', 3: 'BREAKPOINT', 4: 'WAITING_INPUT', 5: 'BUDGET_EXCEEDED' };

/** A one-test level: test mode closes the (empty) input and fixes seed and budget. */
function levelText({ seed, budget, heapCheck, set }) {
  return [
    '[level]', 'id = model', 'version = 1', 'chapter = 0', 'order = 1', 'kind = normal',
    'title.de = Modell', 'title.en = Model', 'card.de = Modell', 'card.en = Model',
    `budget = ${budget}`, `seed = ${seed}`, `heap_check = ${heapCheck ? 'strict' : 'off'}`, '',
    '[test]', 'name = model', ...set.map(([addr, word]) => `set ${addr} = ${word}`), '',
  ].join('\n');
}

/**
 * The end of the code region. The assembler lays out the text segment as player code, a zero word
 * and one invisible `halt`, the trap word, whose address is the symbol `__trap`. The trap word is
 * the last instruction word (docs/ISA.md, "Control-flow check" and "Player and library"), so the
 * region ends 4 bytes after it. Nothing in memory marks this end: the bytes behind it are zero,
 * just like the separator word in front of the trap.
 */
export function codeEnd(symbols) {
  const trap = symbols.find((s) => s.name === '__trap');
  if (!trap) throw new Error('the program has no __trap symbol');
  return trap.value + 4;
}

/**
 * Assembles `source` and starts both machines on the same memory image.
 * `set` is a list of `[address, word]` written to memory before the run (also into the text
 * segment, which is the only way to get an invalid instruction word there).
 * `Model` can be a subclass with a deliberate error, to test the comparison itself.
 */
export function startBoth(vm, source, { seed = 1, budget = 100000, heapCheck = true, set = [], Model = ModelMachine } = {}) {
  const level = vm.loadLevel(levelText({ seed, budget, heapCheck, set }));
  if (!level) throw new Error(`level rejected: ${JSON.stringify(vm.levelDiagnostics)}`);
  const core = vm.newSession(level);
  const pair = {
    core,
    model: null,
    /** Starts both machines again from step 0. */
    reset() {
      core.reset(0);
      pair.model = new Model({ image: core.memory(), codeEnd: pair.codeEnd, seed, budget, heapCheck });
    },
    free() {
      core.free();
      level.free();
    },
  };
  const asm = core.assemble(source);
  if (!asm.ok) {
    pair.free();
    throw new Error(`does not assemble: ${JSON.stringify(asm.diagnostics[0])}`);
  }
  pair.codeEnd = codeEnd(core.symbols());
  pair.reset();
  return pair;
}

const hex = (x, digits = 8) => `0x${x.toString(16).toUpperCase().padStart(digits, '0')}`;
const flagText = (f) => ['Z', 'N', 'C', 'V'].map((name, bit) => ((f >> bit) & 1 ? name : '-')).join('');
const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
const faultText = (f) => (f ? `${f.key} ${JSON.stringify(sorted(f.args))} at pc ${hex(f.pc, 4)}, step ${f.step}` : 'none');

/** One line per register group, for the report. `s` is the core's `state()` or the model. */
function stateLines(s, outLen, fault) {
  return [
    `status ${STATUS_NAMES[s.status] ?? s.status}  pc ${hex(s.pc, 4)}  flags ${flagText(s.flags)}  steps ${s.steps}  cycles ${s.cycles}  output ${outLen}`,
    REGISTERS.map((name, i) => `${name} ${hex(s.regs[i])}`).join('  '),
    `fault ${faultText(fault)}`,
  ];
}

/** Differences visible after a single step: registers, flags, pc, counters, fault, output. */
export function compareStep({ core, model }, outputBefore = model.output.length) {
  const s = core.state();
  const problems = [];
  const check = (what, a, b) => {
    if (a !== b) problems.push(`${what}: core ${a}, model ${b}`);
  };
  check('status', s.status, model.status);
  check('pc', s.pc, model.pc);
  for (let i = 0; i < 10; i++) if (s.regs[i] !== model.regs[i]) check(REGISTERS[i], hex(s.regs[i]), hex(model.regs[i]));
  check('flags', s.flags, model.flags);
  check('steps', s.steps, model.steps);
  check('cycles', s.cycles, model.cycles);
  check('output length', s.outLen, model.output.length);
  if (s.status === STATUS.FAULT || model.status === STATUS.FAULT) check('fault', faultText(core.fault()), faultText(model.fault));
  // `output()` copies the whole tape, so it is only read when the tape has grown.
  if (problems.length === 0 && model.output.length > outputBefore) {
    const tape = core.output();
    for (let i = outputBefore; i < tape.length; i++) {
      check(`output[${i}]`, `${tape[i].kind}/${tape[i].value}`, `${model.output[i].kind}/${model.output[i].value}`);
    }
  }
  return problems;
}

function firstDifference(what, a, b, describe) {
  if (Buffer.compare(a, b) === 0) return [];
  const i = a.findIndex((v, k) => v !== b[k]);
  return [`${what} at ${describe(i)}: core ${hex(a[i], 2)}, model ${hex(b[i], 2)}`];
}

/** Differences in the 64 KiB of memory, the heap shadow and the list of heap blocks, freed ones included. */
export function compareMemory({ core, model }) {
  // Only addr, size and live: the core also lists the source line of the ALLOC, unknown to the model.
  const list = (all) => JSON.stringify(all.map(({ addr, size, live }) => ({ addr, size, live })).sort((x, y) => x.addr - y.addr));
  const blocks = [list(core.heap()), list([...model.blocks.values()])];
  return [
    ...firstDifference('memory', core.memory(), model.memory, (i) => hex(i, 4)),
    ...firstDifference('heap shadow', core.shadow(), model.shadow, (i) => `granule ${hex(0x8000 + 4 * i, 4)}`),
    ...(blocks[0] === blocks[1] ? [] : [`heap blocks: core ${blocks[0]}, model ${blocks[1]}`]),
  ];
}

/** Steps both machines once. Returns null or a report of the difference. */
export function stepBoth(pair, { withMemory = false } = {}) {
  const { core, model } = pair;
  const pc = model.pc;
  const step = model.steps;
  const outputBefore = model.output.length;
  core.step(1);
  model.step();
  const problems = compareStep(pair, outputBefore);
  if (withMemory || model.status !== STATUS.PAUSED) problems.push(...compareMemory(pair));
  if (problems.length === 0) return null;
  const line = pc < 0x10000 ? core.disasm(pc, 1)[0] : null;
  return [
    `step ${step}, instruction ${line ? `${hex(pc, 4)}: ${line.text} (${hex(line.word)})` : `at ${hex(pc)}`}`,
    ...problems.map((p) => `  ${p}`),
    ...stateLines(core.state(), core.state().outLen, core.fault()).map((l) => `  core   ${l}`),
    ...stateLines(model, model.output.length, model.fault).map((l) => `  model  ${l}`),
  ].join('\n');
}

/**
 * Runs both machines to the end. Registers, flags, pc, counters, status, fault and output are
 * compared after every step, memory and heap every `memoryEvery` steps and at the end. A memory
 * difference is therefore reported up to `memoryEvery` − 1 steps after the store that caused it.
 * → `{problem, steps, status}` with `problem` null or the report.
 */
export function runBoth(pair, { memoryEvery = 250 } = {}) {
  const { model } = pair;
  const start = [...compareStep(pair), ...compareMemory(pair)];
  if (start.length) return { problem: `before the first step\n  ${start.join('\n  ')}`, steps: 0, status: model.status };
  let problem = null;
  while (problem === null && model.status === STATUS.PAUSED) {
    problem = stepBoth(pair, { withMemory: (model.steps + 1) % memoryEvery === 0 });
  }
  return { problem, steps: model.steps, status: model.status };
}
