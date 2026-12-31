// Instruction reference: groups, filter and the meaning of one disassembled instruction.
// Pure: facts come from isa-data.js (generated from the opcode table), prose from texts/isa-*.js.
import { ISA } from './isa-data.js';
import { format, placeholders } from './i18n.js';

/** Order of the reference page. Every mnemonic belongs to exactly one group (a test checks it). */
export const ISA_GROUPS = [
  { id: 'move', mnemonics: ['mov', 'movhi', 'lea'] },
  { id: 'arith', mnemonics: ['add', 'sub', 'mul', 'div', 'divu', 'rem', 'remu', 'neg'] },
  { id: 'bits', mnemonics: ['and', 'or', 'xor', 'not', 'shl', 'shr', 'sar'] },
  { id: 'jump', mnemonics: ['cmp', 'tst', 'jmp', 'jz', 'jnz', 'jlt', 'jge', 'jle', 'jgt', 'jb', 'jbe', 'ja', 'jae', 'js', 'jns', 'jo', 'jno'] },
  { id: 'memory', mnemonics: ['ld', 'ldb', 'ldbs', 'st', 'stb'] },
  { id: 'stack', mnemonics: ['push', 'pop', 'call', 'ret'] },
  { id: 'other', mnemonics: ['sys', 'nop', 'halt'] },
];

const BY_NAME = new Map(ISA.flatMap((e) => [e.mnemonic, ...e.aliases].map((name) => [name, e])));
const REGISTER = /^(?:r[0-7]|fp|sp)$/;
const LINK = /\[([^\]]*)\]\([^)]*\)/g;

/** Data entry of a mnemonic or alias (case ignored), or null. */
export function isaEntry(name) {
  return BY_NAME.get(String(name ?? '').trim().toLowerCase()) ?? null;
}

/**
 * Mnemonics that match a filter text. A mnemonic or alias (`je`) finds what starts with it and
 * nothing else, so `and` or `not` are instructions, not words. Anything else also searches the
 * descriptions and the group title (`titleOf`): all words must occur; words of one or two
 * letters only as whole words (`li`).
 */
export function filterIsa(query, texts, titleOf = () => '') {
  const q = String(query ?? '').trim().toLowerCase();
  const names = (e) => [e.mnemonic, ...e.aliases];
  if (q === '') return new Set(ISA.map((e) => e.mnemonic));
  const byName = ISA.filter((e) => names(e).some((n) => n.startsWith(q)));
  const words = q.split(/\s+/);
  const byText = BY_NAME.has(q) ? [] : ISA.filter((e) => {
    const text = `${titleOf(e.mnemonic)} ${texts[e.mnemonic]?.text ?? ''}`.replace(LINK, '$1').toLowerCase();
    const parts = new Set(text.split(/[^\p{L}\p{N}]+/u));
    return words.every((w) => (w.length < 3 ? parts.has(w) : text.includes(w)));
  });
  return new Set([...byName, ...byText].map((e) => e.mnemonic));
}

/** `jnz 0x0104` → `jnz loop`: the target of a jump or call by its label, if it has one. */
export function withLabel(text, labels) {
  const m = /^(j[a-z]+|call) 0x([0-9A-F]{4})$/.exec(text);
  const label = m && labels.get(Number.parseInt(m[2], 16));
  return label ? `${m[1]} ${label}` : text;
}

/** The flag condition of a jump in words: "Z or N ≠ V" → "Z = 1 oder N ≠ V". */
export function conditionText(when, t) {
  return when.split(/ (or|and) /).map((part, i) => {
    if (i % 2 === 1) return t(`isa.${part}`);
    if (part.length === 1) return `${part} = 1`;
    return part.startsWith('!') ? `${part.slice(1)} = 0` : part;
  }).join(' ');
}

/**
 * What one line of `session.disasm()` does: {mnemonic, meaning}, or null for a word that is no
 * instruction. `regTarget(reg)` words the target of `jmp r1` / `call r1`.
 */
export function explainInstr(text, texts, regTarget = (reg) => reg) {
  const m = /^(\S+)(?:\s+(.*))?$/.exec(String(text ?? '').trim());
  const entry = m && isaEntry(m[1]);
  const line = entry && texts[entry.mnemonic]?.line;
  if (!line) return null;
  const operands = m[2] ? m[2].split(/\s*,\s*/) : [];
  const params = { ...operands };
  if (operands.length === 1) params.target = REGISTER.test(operands[0]) ? regTarget(operands[0]) : operands[0];
  // The disassembler always prints the full form; anything else gets no half-filled sentence.
  const complete = placeholders(line).every((name) => name in params);
  return { mnemonic: entry.mnemonic, meaning: complete ? format(line, params) : '' };
}
