// The instruction list against the real machine: examples assemble and do what their comments
// say, jump texts match what the CPU does, and every opcode gets a complete meaning line.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ISA } from '../../web/js/isa-data.js';
import { explainInstr, withLabel } from '../../web/js/isa.js';
import isaDe from '../../web/js/texts/isa-de.js';
import isaEn from '../../web/js/texts/isa-en.js';
import { loadVm } from '../../web/js/vm.js';
import { wasmPath } from './helpers.mjs';

const vm = await loadVm(readFileSync(wasmPath()));
const LANGS = [['de', isaDe], ['en', isaEn]];

function withSession(source, fn) {
  const s = vm.newSession(null);
  try {
    const res = s.assemble(source);
    assert.ok(res.ok, `${source}\n${JSON.stringify(res.diagnostics)}`);
    s.reset(-1);
    return fn(s, res);
  } finally {
    s.free();
  }
}

for (const [lang, texts] of LANGS) {
  test(`${lang}: every example assembles, shows its instruction and keeps its promises`, () => {
    let claims = 0;
    for (const [m, { example }] of Object.entries(texts)) {
      withSession(`${example.join('\n')}\n`, (s, res) => {
        assert.equal(res.size, 2, `${m}: one instruction per line`);
        const code = s.disasm(0x100, 2).map((l) => l.text.split(' ')[0]);
        assert.ok(code.includes(m), `${m}: not in its own example (${code})`);
        // "; r1 = 42" is a claim about the register after that line.
        for (const line of example) {
          const claim = /; r(\d) = (-?\d+)$/.exec(line);
          s.step(1);
          // The example of `ret` is the end of a subroutine; here nobody has called it.
          assert.equal(s.state().status === 2, m === 'ret' && line.includes('ret'), `${m}: "${line}" faults`);
          if (!claim) continue;
          claims += 1;
          assert.equal(s.state().regs[Number(claim[1])] | 0, Number(claim[2]), `${m}: ${line}`);
        }
      });
    }
    assert.ok(claims >= 30, `${claims} claims checked`);
  });

  test(`${lang}: what the texts say about jumps after cmp a, b is what the CPU does`, () => {
    const REL = { '=': (a, b) => a === b, '≠': (a, b) => a !== b, '<': (a, b) => a < b, '≥': (a, b) => a >= b, '≤': (a, b) => a <= b, '>': (a, b) => a > b };
    const unsigned = lang === 'de' ? 'ohne Vorzeichen' : 'unsigned';
    const values = [0, 1, 2, -1, -2, 2147483647, -2147483648];
    let checked = 0;
    for (const { mnemonic, when } of ISA) {
      if (when === null) continue;
      const { text, line } = texts[mnemonic];
      const rel = / a ([=≠<≥≤>]) b/.exec(line)?.[1];
      for (const a of values) {
        for (const b of values) {
          const taken = withSession(`li r1, ${a}\nli r2, ${b}\ncmp r1, r2\n${mnemonic} L\nhalt\nL: halt\n`, (s) => {
            s.step(6);
            return s.state().pc === 0x100 + 7 * 4;
          });
          const [x, y] = line.includes(unsigned) ? [a >>> 0, b >>> 0] : [a, b];
          const wrapped = (a - b) | 0;
          const expected = rel ? REL[rel](x, y)
            : { js: wrapped < 0, jns: wrapped >= 0, jo: wrapped !== a - b, jno: wrapped === a - b }[mnemonic];
          assert.equal(taken, expected, `${mnemonic} after cmp ${a}, ${b}`);
          checked += 1;
        }
      }
      // The long text names the same relation and the same signedness as the short line.
      if (rel) assert.ok(text.includes(`a ${rel} b`), mnemonic);
      if (rel && !'=≠'.includes(rel)) assert.match(text, lang === 'de' ? (line.includes(unsigned) ? /, ohne Vorzeichen:/ : /, mit Vorzeichen:/) : (line.includes(unsigned) ? /, unsigned:/ : /, signed:/), mnemonic);
    }
    assert.equal(checked, 14 * values.length ** 2);
  });
}

test('every form of every instruction gets a complete meaning from the real disassembly', () => {
  const OPERAND = { rd: 'r1', rs: 'r2', rs1: 'r2', rs2: 'fp', simm16: '-5', uimm16: '0xFF', sh: '3', '[m]': '[fp - 8]', L: 'ziel', 'NAME|n': 'READ_INT' };
  let count = 0;
  for (const { mnemonic, forms } of ISA) {
    for (const form of forms) {
      const args = form.syntax.split(/,? /).slice(1).map((o) => { assert.ok(o in OPERAND, o); return OPERAND[o]; });
      withSession(`ziel: ${mnemonic} ${args.join(', ')}\n`, (s) => {
        const [line] = s.disasm(0x100, 1);
        assert.equal(line.word >>> 24, form.opcode, form.syntax);
        for (const [lang, texts] of LANGS) {
          const info = explainInstr(withLabel(line.text, new Map([[0x100, 'ziel']])), texts);
          assert.equal(info?.mnemonic, mnemonic, `${lang} ${line.text}`);
          assert.ok(info.meaning !== '' && !/[{}]|undefined/.test(info.meaning), `${lang} ${line.text}: ${info.meaning}`);
          // No operand gets lost; `call`/`jmp` name their register or label as well.
          for (const a of args) assert.ok(info.meaning.includes(a), `${lang} ${line.text}: ${info.meaning}`);
        }
      });
      count += 1;
    }
  }
  assert.equal(count, 65); // 51 opcodes, the jump row once per condition
});

test('the cycles in the data are the cycles of the machine', () => {
  const setup = 'li r1, INPUT\nli r2, 1\nmov r3, 1\n';
  const before = 5;
  const run = { ret: 'call f\nhalt\nf: ret', pop: 'push r1\npop r3', call: 'call f\nf: halt' };
  for (const { mnemonic, forms } of ISA) {
    const args = { sys: 'WRITE_INT', ret: null }[mnemonic]
      ?? forms[0].syntax.split(/,? /).slice(1).map((o) => ({ rd: 'r3', rs: 'r2', rs1: 'r2', rs2: 'r2', simm16: '1', uimm16: '1', sh: '1', '[m]': '[r1]', L: 'f' })[o]).join(', ');
    const code = run[mnemonic] ?? `${mnemonic} ${args}\nf: halt`;
    withSession(`${setup}${code}\n`, (s) => {
      const lead = before + (mnemonic === 'ret' || mnemonic === 'pop' ? 1 : 0);
      s.step(lead);
      const start = s.state().cycles;
      s.step(1);
      assert.equal(s.state().cycles - start, forms[0].cycles, mnemonic);
    });
  }
});
