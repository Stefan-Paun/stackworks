// Prints a decoded instruction in the canonical text form of docs/ISA.md, so that a test can hand
// any valid instruction word to the assembler. Like machine.mjs it is written from the document
// alone; a test that assembles the text and compares the word also checks the encoding.
import { REGISTERS } from './lockstep.mjs';

const CONDITIONS = ['jmp', 'jz', 'jnz', 'jlt', 'jge', 'jle', 'jgt', 'jb', 'jae', 'jbe', 'ja', 'js', 'jns', 'jo', 'jno'];
const SYSTEM_CALLS = [null, 'READ_INT', 'WRITE_INT', 'READ_CHAR', 'WRITE_CHAR', 'WRITE_STR', 'ALLOC', 'FREE', 'RAND'];

const hex = (x, digits = 1) => `0x${x.toString(16).toUpperCase().padStart(digits, '0')}`;

/** `i` is the result of `decode`, `address` its place in memory (jumps print absolute targets). */
export function instructionText(i, address) {
  const operands = [];
  let { name } = i;
  const [first, second, third] = i.fields;
  if (first === 'd') operands.push(REGISTERS[i.a]);
  if (first === 'k') name = CONDITIONS[i.a];
  if (second === 's') operands.push(REGISTERS[i.b]);
  if (second === 'rel20') {
    const target = address + 4 * i.imm;
    operands.push(target >= 0 && target <= 0xffff ? hex(target, 4) : String(target));
  }
  switch (third) {
    case 't': operands.push(REGISTERS[i.c]); break;
    case 's16': case 'sh': operands.push(String(i.imm)); break;
    case 'u16': operands.push(hex(i.imm)); break;
    case 'sys': operands.push(SYSTEM_CALLS[i.imm] ?? String(i.imm)); break;
    case 'mem':
      if (i.b === 15) operands.push(`[${hex(i.imm, 4)}]`);
      else if (i.imm === 0) operands.push(`[${REGISTERS[i.b]}]`);
      else operands.push(`[${REGISTERS[i.b]} ${i.imm < 0 ? '-' : '+'} ${Math.abs(i.imm)}]`);
      break;
    default: break;
  }
  return operands.length ? `${name} ${operands.join(', ')}` : name;
}
