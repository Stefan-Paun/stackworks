// A second implementation of the Stapelwerk machine, written only from the specification
// (docs/ISA.md and the fault list of docs/ERRORS.md) and not from the Rust source. It exists to be
// compared with the real core: tools/model-differential.mjs runs whole programs in both machines,
// test/wasm/model-*.test.mjs single instructions and edge cases. A misunderstanding in the core
// that its native and its WebAssembly build share shows up here as a difference.
//
// Please keep it that way: when the two machines disagree, read docs/ISA.md to decide which one is
// wrong. Do not copy code from crates/core. Clear code matters here, speed does not.
//
// Test mode only: the input is closed and empty, nothing waits. The model takes a memory image and
// the end of the code region, not source text:
//
//   const m = new ModelMachine({ image, codeEnd, seed, budget });
//   m.step();   // one instruction; returns the status
//   m.status, m.pc, m.regs, m.flags, m.steps, m.cycles, m.fault, m.output, m.memory, m.shadow
//
// 32-bit values are kept as unsigned JavaScript numbers (0 … 2^32 − 1); `signed(x)` gives the
// two's complement reading. Section names in the comments refer to docs/ISA.md.

export const STATUS = Object.freeze({ PAUSED: 0, HALTED: 1, FAULT: 2, BUDGET_EXCEEDED: 5 });
export const FLAG = Object.freeze({ Z: 1, N: 2, C: 4, V: 8 });
export const FP = 8;
export const SP = 9;
/** Field B of memory instructions: no base register, absolute address. */
const ABSOLUTE = 15;

const TEXT_START = 0x0100;
const HEAP_START = 0x8000;
const HEAP_END = 0xc000;
const STACK_START = 0xd000;
const STACK_END = 0xf000;
const MEMORY_SIZE = 0x10000;

const GRANULE = 4;
const RED_ZONE = 8;
export const SHADOW = Object.freeze({ FREE: 0, ALLOCATED: 1, FREED: 2, RED_ZONE: 3 });

const MAX_STRING = 4096;
const MAX_OUTPUT = 8192;

const unsigned = (x) => x >>> 0;
const signed = (x) => x | 0;
const signExtend16 = (x) => (x & 0x8000 ? x - 0x10000 : x);
const signExtend20 = (x) => (x & 0x80000 ? x - 0x100000 : x);
const roundUp = (n, to) => Math.ceil(n / to) * to;

/** Thrown inside `step` before anything has changed; becomes `machine.fault`. */
class Fault extends Error {
  constructor(key, args = {}) {
    super(key);
    this.key = key;
    this.args = args;
  }
}

// --- Decoding ("Encoding", "Strict decoding", "Instructions") ------------------------------------

const ALU = ['add', 'sub', 'mul', 'div', 'divu', 'rem', 'remu', 'and', 'or', 'xor', 'shl', 'shr', 'sar', 'cmp', 'tst'];
/** Immediate kind of every ALU operation: s = sign-extended, u = zero-extended, h = shift width. */
const ALU_IMMEDIATE = { add: 's', sub: 's', mul: 's', div: 's', divu: 'u', rem: 's', remu: 'u', and: 'u', or: 'u', xor: 'u', shl: 'h', shr: 'h', sar: 'h', cmp: 's', tst: 'u' };
const DIVISIONS = ['div', 'divu', 'rem', 'remu'];

/**
 * All opcodes. `fields` says what bits 23–0 hold, from left to right:
 *   d, s, t   register (A, B or C by position)      0   must be zero
 *   b         base register or 15 (absolute)        k   jump condition 0…14
 *   s16, u16, sh, sys, mem   16-bit immediate       rel20   signed word distance
 * Register fields are nibbles; R-format words also need bits 11–0 to be zero.
 */
export const OPCODES = new Map([
  [0x01, { name: 'halt', fields: ['0', '0', '0'], cycles: 1 }],
  [0x02, { name: 'nop', fields: ['0', '0', '0'], cycles: 1 }],
  [0x04, { name: 'sys', fields: ['0', '0', 'sys'], cycles: 4 }],
  [0x08, { name: 'ret', fields: ['0', '0', '0'], cycles: 2 }],
  [0x10, { name: 'mov', fields: ['d', 's', '0'], cycles: 1 }],
  [0x11, { name: 'mov', fields: ['d', '0', 's16'], cycles: 1 }],
  [0x12, { name: 'movhi', fields: ['d', '0', 'u16'], cycles: 1 }],
  [0x13, { name: 'lea', fields: ['d', 'b', 'mem'], cycles: 1 }],
  [0x40, { name: 'neg', fields: ['d', 's', '0'], cycles: 1 }],
  [0x41, { name: 'not', fields: ['d', 's', '0'], cycles: 1 }],
  [0x50, { name: 'ld', fields: ['d', 'b', 'mem'], cycles: 2 }],
  [0x51, { name: 'ldb', fields: ['d', 'b', 'mem'], cycles: 2 }],
  [0x52, { name: 'ldbs', fields: ['d', 'b', 'mem'], cycles: 2 }],
  [0x54, { name: 'st', fields: ['d', 'b', 'mem'], cycles: 2 }],
  [0x55, { name: 'stb', fields: ['d', 'b', 'mem'], cycles: 2 }],
  [0x58, { name: 'push', fields: ['d', '0', '0'], cycles: 2 }],
  [0x59, { name: 'pop', fields: ['d', '0', '0'], cycles: 2 }],
  [0x60, { name: 'jmp', fields: ['k', 'rel20'], cycles: 1 }],
  [0x61, { name: 'call', fields: ['0', 'rel20'], cycles: 2 }],
  [0x62, { name: 'jmp', fields: ['d', '0', '0'], cycles: 1 }],
  [0x63, { name: 'call', fields: ['d', '0', '0'], cycles: 2 }],
]);
ALU.forEach((name, nibble) => {
  const cycles = name === 'mul' ? 3 : DIVISIONS.includes(name) ? 8 : 1;
  const target = name === 'cmp' || name === 'tst' ? '0' : 'd'; // these two only set flags
  const immediate = { s: 's16', u: 'u16', h: 'sh' }[ALU_IMMEDIATE[name]];
  OPCODES.set(0x20 + nibble, { name, alu: name, fields: [target, 's', 't'], cycles });
  OPCODES.set(0x30 + nibble, { name, alu: name, fields: [target, 's', immediate], cycles });
});

/**
 * Decodes a word into `{op, name, alu, cycles, a, b, c, imm}` (`imm` already extended), or returns
 * null if the word is not a valid instruction.
 */
export function decode(word) {
  const op = word >>> 24;
  const info = OPCODES.get(op);
  if (!info) return null;
  const a = (word >>> 20) & 15;
  const b = (word >>> 16) & 15;
  const c = (word >>> 12) & 15;
  const low16 = word & 0xffff;
  const { fields } = info;

  const registerFieldValid = (kind, value) => {
    if (kind === '0') return value === 0;
    if (kind === 'k') return value <= 14;
    if (kind === 'b') return value <= SP || value === ABSOLUTE;
    return value <= SP;
  };

  let imm = 0;
  if (fields[1] === 'rel20') {
    if (!registerFieldValid(fields[0], a)) return null;
    imm = signExtend20(word & 0xfffff);
    return { op, ...info, a, b: 0, c: 0, imm };
  }
  if (!registerFieldValid(fields[0], a) || !registerFieldValid(fields[1], b)) return null;
  switch (fields[2]) {
    case 's16': imm = signExtend16(low16); break;
    case 'u16': case 'sys': imm = low16; break;
    case 'mem': imm = b === ABSOLUTE ? low16 : signExtend16(low16); break;
    case 'sh':
      if (low16 > 31) return null;
      imm = low16;
      break;
    default: // R or N format: a register or nothing in C, bits 11–0 unused
      if (!registerFieldValid(fields[2], c) || (word & 0xfff) !== 0) return null;
      return { op, ...info, a, b, c, imm };
  }
  return { op, ...info, a, b, c: 0, imm };
}

// --- Arithmetic ("Flags", "Semantics") -----------------------------------------------------------

/** Computes `x op y`; returns `{result, flags}` or throws `fault.div_zero`. */
export function alu(name, x, y) {
  const sx = signed(x);
  const sy = signed(y);
  const inInt32 = (v) => v >= -0x80000000 && v <= 0x7fffffff;
  const width = y & 31;
  let result;
  let carry = false;
  let overflow = false;
  if (DIVISIONS.includes(name) && y === 0) throw new Fault('fault.div_zero');
  switch (name) {
    case 'add':
      result = unsigned(x + y);
      carry = x + y > 0xffffffff;
      overflow = !inInt32(sx + sy);
      break;
    case 'sub': case 'cmp':
      result = unsigned(x - y);
      carry = x < y; // borrow
      overflow = !inInt32(sx - sy);
      break;
    case 'mul': {
      // The exact products need up to 64 bits.
      const unsignedProduct = BigInt(x) * BigInt(y);
      const signedProduct = BigInt(sx) * BigInt(sy);
      result = Number(unsignedProduct & 0xffffffffn);
      carry = unsignedProduct > 0xffffffffn;
      overflow = !inInt32(signedProduct);
      break;
    }
    case 'div':
      // Rounds toward 0; INT_MIN / −1 = 2^31 wraps to INT_MIN.
      result = unsigned(Math.trunc(sx / sy));
      overflow = sx === -0x80000000 && sy === -1;
      break;
    case 'rem': // the JavaScript % also takes the sign of the dividend
      result = unsigned(sx % sy);
      overflow = sx === -0x80000000 && sy === -1;
      break;
    case 'divu': result = Math.floor(x / y); break;
    case 'remu': result = x % y; break;
    case 'and': case 'tst': result = unsigned(x & y); break;
    case 'or': result = unsigned(x | y); break;
    case 'xor': result = unsigned(x ^ y); break;
    case 'shl':
      result = unsigned(x << width);
      carry = width > 0 && ((x >>> (32 - width)) & 1) === 1;
      break;
    case 'shr':
      result = x >>> width;
      carry = width > 0 && ((x >>> (width - 1)) & 1) === 1;
      break;
    case 'sar':
      result = unsigned(sx >> width);
      carry = width > 0 && ((x >>> (width - 1)) & 1) === 1;
      break;
    default: throw new Error(`unknown ALU operation ${name}`);
  }
  const flags =
    (result === 0 ? FLAG.Z : 0) |
    (result >= 0x80000000 ? FLAG.N : 0) |
    (carry ? FLAG.C : 0) |
    (overflow ? FLAG.V : 0);
  return { result, flags };
}

/** Does condition `code` ("Jump conditions") hold for the flag word? */
export function conditionHolds(code, flags) {
  const z = (flags & FLAG.Z) !== 0;
  const n = (flags & FLAG.N) !== 0;
  const c = (flags & FLAG.C) !== 0;
  const v = (flags & FLAG.V) !== 0;
  return [
    true, z, !z,
    n !== v, n === v, z || n !== v, !z && n === v,
    c, !c, c || z, !c && !z,
    n, !n, v, !v,
  ][code];
}

// --- The machine ---------------------------------------------------------------------------------

export class ModelMachine {
  /**
   * @param {object} config
   * @param {Uint8Array} config.image 65536 bytes of memory at the start (copied)
   * @param {number} config.codeEnd first address after the code region (after the trap word)
   * @param {number} [config.seed] seed of RAND (u32)
   * @param {number} [config.budget] cycle budget
   * @param {boolean} [config.heapCheck] false = `heap_check = off`
   */
  constructor({ image, codeEnd, seed = 0, budget = 200000, heapCheck = true }) {
    if (image.length !== MEMORY_SIZE) throw new Error('the memory image must have 65536 bytes');
    this.memory = Uint8Array.from(image);
    this.codeEnd = codeEnd;
    this.budget = budget;
    this.heapCheck = heapCheck;
    this.random = seed === 0 ? 0x9e3779b9 : unsigned(seed);

    this.regs = new Array(10).fill(0);
    this.regs[SP] = STACK_END;
    this.pc = TEXT_START;
    this.flags = 0;
    this.steps = 0;
    this.cycles = 0;
    this.status = STATUS.PAUSED;
    /** `{key, pc, step, args}` after a fault, like docs/ERRORS.md. */
    this.fault = null;
    /** Output tape: `{kind, value}`, kind 0 = number, 1 = byte. */
    this.output = [];

    /** One state per 4-byte granule of the heap segment. */
    this.shadow = new Uint8Array((HEAP_END - HEAP_START) / GRANULE);
    /** Blocks by start address: `{addr, size, live}`; a freed block stays until its space is reused. */
    this.blocks = new Map();
  }

  /** Runs one instruction and returns the new status. A finished machine does not move. */
  step() {
    if (this.status !== STATUS.PAUSED) return this.status;
    if (this.cycles >= this.budget) {
      this.status = STATUS.BUDGET_EXCEEDED;
      return this.status;
    }
    try {
      const instruction = this.fetch();
      this.execute(instruction);
      this.steps += 1;
      this.cycles += instruction.cycles;
    } catch (error) {
      if (!(error instanceof Fault)) throw error;
      this.status = STATUS.FAULT;
      this.fault = { key: error.key, pc: this.pc, step: this.steps, args: error.args };
    }
    return this.status;
  }

  // Control flow

  /** Is `address` a possible instruction address (a multiple of 4 inside the code region)? */
  isCode(address) {
    return address % 4 === 0 && address >= TEXT_START && address < this.codeEnd;
  }

  fetch() {
    if (!this.isCode(this.pc)) throw new Fault('fault.exec_outside_code');
    const word = this.readWord(this.pc);
    if (word === 0) throw new Fault('fault.zero_instruction');
    const instruction = decode(word);
    if (!instruction) throw new Fault('fault.illegal_instruction', { word });
    return instruction;
  }

  checkJumpTarget(target) {
    if (!this.isCode(target)) throw new Fault('fault.bad_jump_target', { target });
  }

  // Memory ("Memory access checks")

  readWord(address) {
    const m = this.memory;
    return unsigned(m[address] | (m[address + 1] << 8) | (m[address + 2] << 16) | (m[address + 3] << 24));
  }

  writeWord(address, value) {
    for (let i = 0; i < 4; i++) this.memory[address + i] = (value >>> (8 * i)) & 0xff;
  }

  /** Checks a data access of `size` bytes; `access` is 'r' or 'w'. The first failing check wins. */
  checkAccess(addr, size, access) {
    if (addr >= MEMORY_SIZE) throw new Fault('fault.out_of_range', { addr, access });
    if (size === 4 && addr % 4 !== 0) throw new Fault('fault.misaligned', { addr, size });
    if (addr < TEXT_START) throw new Fault('fault.null_access', { addr, access });
    if (addr >= HEAP_END && addr < STACK_START) throw new Fault('fault.guard_page', { addr, access });
    if (access === 'w' && addr < 0x4000) throw new Fault('fault.write_to_code', { addr });
    if (this.heapCheck && addr >= HEAP_START && addr < HEAP_END) {
      switch (this.shadow[this.granule(addr)]) {
        case SHADOW.FREE: throw new Fault('fault.heap_unallocated', { addr });
        case SHADOW.FREED: throw new Fault('fault.use_after_free', { addr });
        case SHADOW.RED_ZONE: throw new Fault('fault.heap_overflow', { addr });
        default: break;
      }
    }
  }

  /** The address of `[m]`: base + offset modulo 2^32. */
  effectiveAddress({ b, imm }) {
    return b === ABSOLUTE ? imm : unsigned(this.regs[b] + imm);
  }

  // Stack ("Stack checks"); both look at sp before the instruction

  checkPush() {
    const sp = this.regs[SP];
    if (sp % 4 !== 0) throw new Fault('fault.stack_misaligned', { sp });
    if (sp - 4 < STACK_START) throw new Fault('fault.stack_overflow', { sp });
    if (sp > STACK_END) throw new Fault('fault.stack_underflow', { sp });
  }

  checkPop() {
    const sp = this.regs[SP];
    if (sp % 4 !== 0) throw new Fault('fault.stack_misaligned', { sp });
    if (sp >= STACK_END) throw new Fault('fault.stack_underflow', { sp });
    if (sp < STACK_START) throw new Fault('fault.stack_overflow', { sp });
  }

  push(value) {
    this.regs[SP] -= 4;
    this.writeWord(this.regs[SP], value);
  }

  // Execution. Faults are precise, so every case makes all its checks before it changes anything.

  execute(i) {
    const { regs } = this;
    let next = this.pc + 4;
    switch (i.op) {
      case 0x01: // halt: pc stays
        this.status = STATUS.HALTED;
        return;
      case 0x02: break;
      case 0x04: this.systemCall(i.imm); break;
      case 0x08: { // ret
        this.checkPop();
        const target = this.readWord(regs[SP]);
        if (!this.isCode(target)) throw new Fault('fault.bad_return_address', { target });
        regs[SP] += 4;
        next = target;
        break;
      }
      case 0x10: regs[i.a] = regs[i.b]; break;
      case 0x11: regs[i.a] = unsigned(i.imm); break;
      case 0x12: regs[i.a] = unsigned((i.imm << 16) | (regs[i.a] & 0xffff)); break;
      case 0x13: regs[i.a] = this.effectiveAddress(i); break;
      case 0x40: { // neg = 0 − x
        const { result, flags } = alu('sub', 0, regs[i.b]);
        regs[i.a] = result;
        this.flags = flags;
        break;
      }
      case 0x41: { // not: Z and N from the result, C = V = 0, like every logic operation
        const { result, flags } = alu('xor', regs[i.b], 0xffffffff);
        regs[i.a] = result;
        this.flags = flags;
        break;
      }
      case 0x50: { // ld
        const address = this.effectiveAddress(i);
        this.checkAccess(address, 4, 'r');
        regs[i.a] = this.readWord(address);
        break;
      }
      case 0x51: case 0x52: { // ldb, ldbs
        const address = this.effectiveAddress(i);
        this.checkAccess(address, 1, 'r');
        const byte = this.memory[address];
        regs[i.a] = i.op === 0x52 && byte >= 0x80 ? unsigned(byte - 0x100) : byte;
        break;
      }
      case 0x54: { // st
        const address = this.effectiveAddress(i);
        this.checkAccess(address, 4, 'w');
        this.writeWord(address, regs[i.a]);
        break;
      }
      case 0x55: { // stb
        const address = this.effectiveAddress(i);
        this.checkAccess(address, 1, 'w');
        this.memory[address] = regs[i.a] & 0xff;
        break;
      }
      case 0x58: // push: `push sp` stores the old value
        this.checkPush();
        this.push(regs[i.a]);
        break;
      case 0x59: { // pop: the register is written last, so `pop sp` ends with the popped value
        this.checkPop();
        const value = this.readWord(regs[SP]);
        regs[SP] += 4;
        regs[i.a] = value;
        break;
      }
      case 0x60: // jmp, j<cc>: a jump that is not taken does not check its target
        if (conditionHolds(i.a, this.flags)) {
          next = unsigned(this.pc + 4 * i.imm);
          this.checkJumpTarget(next);
        }
        break;
      case 0x62: // jmp rs
        next = regs[i.a];
        this.checkJumpTarget(next);
        break;
      case 0x61: case 0x63: { // call: the target is checked before the stack
        const target = i.op === 0x61 ? unsigned(this.pc + 4 * i.imm) : regs[i.a];
        this.checkJumpTarget(target);
        this.checkPush();
        this.push(this.pc + 4);
        next = target;
        break;
      }
      default: { // 0x20–0x2E with a register, 0x30–0x3E with an immediate
        const right = i.op < 0x30 ? regs[i.c] : unsigned(i.imm);
        const { result, flags } = alu(i.alu, regs[i.b], right);
        if (i.alu !== 'cmp' && i.alu !== 'tst') regs[i.a] = result;
        this.flags = flags;
        break;
      }
    }
    this.pc = next;
  }

  // System calls ("System calls"): only r0, the tape, the heap and the random state change

  systemCall(n) {
    const { regs } = this;
    switch (n) {
      case 1: throw new Fault('fault.input_end'); // READ_INT: the input is closed and empty
      case 2: this.write([{ kind: 0, value: signed(regs[0]) }]); break;
      case 3: regs[0] = 0xffffffff; break; // READ_CHAR at the end: −1
      case 4: this.write([{ kind: 1, value: regs[0] & 0xff }]); break;
      case 5: this.write(this.readString(regs[0]).map((value) => ({ kind: 1, value }))); break;
      case 6: regs[0] = this.allocate(regs[0]); break;
      case 7: this.free(regs[0]); break;
      case 8: { // RAND: xorshift32 with shifts 13, 17, 5
        let x = this.random;
        x = unsigned(x ^ (x << 13));
        x = unsigned(x ^ (x >>> 17));
        x = unsigned(x ^ (x << 5));
        this.random = x;
        regs[0] = x;
        break;
      }
      default: throw new Fault('fault.unknown_syscall', { n });
    }
  }

  /** Appends all entries or, if the tape would become too long, none. */
  write(entries) {
    if (this.output.length + entries.length > MAX_OUTPUT) throw new Fault('fault.output_limit');
    this.output.push(...entries);
  }

  /** The bytes before the terminating 0; every byte read is checked like an `ldb`. */
  readString(start) {
    const bytes = [];
    for (let address = start; ; address++) {
      this.checkAccess(address, 1, 'r');
      const byte = this.memory[address];
      if (byte === 0) return bytes;
      if (bytes.length === MAX_STRING) throw new Fault('fault.string_too_long', { addr: start });
      bytes.push(byte);
    }
  }

  // Heap ("Heap")

  granule(address) {
    return Math.floor((address - HEAP_START) / GRANULE);
  }

  markGranules(from, to, state) {
    this.shadow.fill(state, this.granule(from), this.granule(to));
  }

  /** First fit; returns the address, or 0 for size 0 or if there is no space. */
  allocate(size) {
    if (size === 0) return 0;
    const span = roundUp(size, 8) + RED_ZONE;
    for (let addr = HEAP_START; addr + span <= HEAP_END; addr += 8) {
      const granules = this.shadow.subarray(this.granule(addr), this.granule(addr + span));
      if (!granules.every((g) => g === SHADOW.FREE || g === SHADOW.FREED)) continue;
      // Forget freed blocks whose start is reused: that address is no longer the start of a block.
      for (const start of this.blocks.keys()) {
        if (start >= addr && start < addr + span) this.blocks.delete(start);
      }
      const end = addr + roundUp(size, 4);
      this.markGranules(addr, end, SHADOW.ALLOCATED);
      this.markGranules(end, addr + span, SHADOW.RED_ZONE);
      this.memory.fill(0xcd, addr, end);
      this.blocks.set(addr, { addr, size, live: true });
      return addr;
    }
    return 0;
  }

  free(addr) {
    if (addr === 0) return;
    const block = this.blocks.get(addr);
    if (!block) throw new Fault('fault.invalid_free', { addr });
    if (!block.live) throw new Fault('fault.double_free', { addr });
    block.live = false;
    // FREE marks and fills the whole span; ALLOC above only fills the allocated bytes.
    const end = addr + roundUp(block.size, 8) + RED_ZONE;
    this.markGranules(addr, end, SHADOW.FREED);
    this.memory.fill(0xdd, addr, end);
  }

  /** `{addr, size}` of all blocks in use, by address. */
  liveBlocks() {
    return [...this.blocks.values()]
      .filter((b) => b.live)
      .map(({ addr, size }) => ({ addr, size }))
      .sort((x, y) => x.addr - y.addr);
  }
}
