// Instruction list: data (generated from the opcode table), texts in both languages, filter,
// and the meaning of the next instruction in the debugger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ISA } from '../../web/js/isa-data.js';
import { ISA_GROUPS, conditionText, explainInstr, filterIsa, isaEntry, withLabel } from '../../web/js/isa.js';
import { createI18n, placeholders } from '../../web/js/i18n.js';
import { parseHash, formatRoute } from '../../web/js/router.js';
import de from '../../web/js/texts/de.js';
import en from '../../web/js/texts/en.js';
import isaDe from '../../web/js/texts/isa-de.js';
import isaEn from '../../web/js/texts/isa-en.js';

const LANGS = [['de', isaDe, de], ['en', isaEn, en]];
const names = ISA.map((e) => e.mnemonic);
const found = (q, texts = isaDe) => [...filterIsa(q, texts)];

test('the data is frozen and lists every mnemonic once', () => {
  assert.equal(names.length, 47);
  assert.equal(new Set(names).size, 47);
  assert.equal(ISA.filter((e) => e.when === null).flatMap((e) => e.forms).length, 51, 'one form per opcode');
  assert.throws(() => { ISA[0].forms[0].cycles = 99; }, TypeError);
  assert.deepEqual(isaEntry('div').forms.map((f) => [f.opcode, f.format, f.imm, f.range, f.cycles, f.flags]), [
    [0x23, 'R', null, null, 8, 'div'],
    [0x33, 'I', 's16', [-32768, 32767], 8, 'div'],
  ]);
  assert.equal(isaEntry('jz').forms[0].syntax, 'jz L');
});

test('every mnemonic has text, line and a two-line example in both languages, nothing extra', () => {
  for (const [lang, texts] of LANGS) {
    assert.deepEqual(Object.keys(texts).sort(), [...names].sort(), lang);
    for (const [m, x] of Object.entries(texts)) {
      assert.deepEqual(Object.keys(x).sort(), ['example', 'line', 'text'], `${lang} ${m}`);
      assert.ok(x.text.trim() && x.line.trim(), `${lang} ${m}`);
      assert.ok(x.text.split(/[.!?] /).length <= 2, `${lang} ${m}: more than two sentences`);
      assert.equal(x.example.length, 2, `${lang} ${m}`);
      assert.ok(x.example.every((l) => l.length <= 44), `${lang} ${m}: example too wide for a phone`);
    }
  }
  for (const m of names) {
    assert.deepEqual(placeholders(isaDe[m].line), placeholders(isaEn[m].line), m);
    const code = (x) => x.example.map((l) => l.split(';')[0].trim().replace(/\b(oben|top|kurz|short|mehr|more)\b/g, 'L').replace(/\s+/g, ' '));
    assert.deepEqual(code(isaDe[m]), code(isaEn[m]), `${m}: same example in both languages`);
  }
});

test('cycles and flags are never typed into the texts', () => {
  for (const [lang, texts] of LANGS) {
    for (const [m, x] of Object.entries(texts)) {
      const all = [x.text, x.line, ...x.example].join('\n');
      assert.doesNotMatch(all, /zykl|cycle|flag/i, `${lang} ${m}`);
      assert.doesNotMatch(all, /(?<!\p{L})[ZNCV](?!\p{L})/u, `${lang} ${m}: flag name`);
    }
  }
});

test('the groups contain every mnemonic exactly once', () => {
  assert.deepEqual(ISA_GROUPS.flatMap((g) => g.mnemonics).sort(), [...names].sort());
  for (const [, , dict] of LANGS) for (const g of ISA_GROUPS) assert.ok(dict[`isa.group.${g.id}`], g.id);
});

test('every fact of the data has a text', () => {
  const forms = ISA.flatMap((e) => e.forms);
  for (const [lang, , dict] of LANGS) {
    for (const f of forms) {
      assert.ok(dict[`isa.flags.${f.flags ?? 'none'}`], `${lang} ${f.syntax}`);
      if (f.imm) assert.equal(placeholders(dict[`isa.imm.${f.imm}`]).length, f.range ? 2 : 0, `${lang} ${f.imm}`);
    }
  }
});

test('filter: mnemonics, aliases and words from the description', () => {
  assert.deepEqual(found('je'), ['jz']);
  assert.deepEqual(found(' JNE '), ['jnz']);
  assert.equal(found('').length, 47);
  assert.equal(found('   ').length, 47);
  assert.deepEqual(found('and'), ['and'], 'an instruction, not a word');
  assert.deepEqual(found('and', isaEn), ['and']);
  assert.deepEqual(found('ld'), ['ld', 'ldb', 'ldbs']);
  assert.deepEqual(found('li'), ['mov', 'movhi'], 'the pseudo-instruction leads to its parts');
  assert.deepEqual(found('ohne Vorzeichen a <').sort(), [], 'every word has to occur');
  assert.ok(found('Rücksprungadresse').includes('ret'));
  assert.ok(found('unsigned', isaEn).includes('jb'));
  assert.deepEqual([...filterIsa('springen', isaDe, (m) => (m === 'ja' ? 'Vergleichen und springen' : ''))], ['ja'], 'group title');
  assert.deepEqual(found('handbuch'), [], 'link targets are not text');
  for (const q of ['xyzzy', '.*', '(', '\\', '{0}', '<b>', 'a'.repeat(100000)]) assert.deepEqual(found(q), [], q.slice(0, 10));
  assert.equal(isaEntry('constructor'), null);
  assert.equal(isaEntry(null), null);
});

test('the filter finds each mnemonic by its own name, first in its group order', () => {
  const order = ISA_GROUPS.flatMap((g) => g.mnemonics);
  for (const m of names) assert.equal(order.find((x) => filterIsa(m, isaDe).has(x)), m);
});

test('conditions are worded with the flags of the data', () => {
  const t = createI18n('de', de).t;
  const when = (m) => conditionText(isaEntry(m).when, t);
  assert.equal(when('jz'), 'Z = 1');
  assert.equal(when('jnz'), 'Z = 0');
  assert.equal(when('jlt'), 'N ≠ V');
  assert.equal(when('jle'), 'Z = 1 oder N ≠ V');
  assert.equal(when('ja'), 'C = 0 und Z = 0');
  assert.equal(conditionText(isaEntry('jgt').when, createI18n('en', en).t), 'Z = 0 and N = V');
});

test('meaning of one instruction of every format', () => {
  const say = (text, lang = 'de') => {
    const [, texts, dict] = LANGS.find(([l]) => l === lang);
    return explainInstr(text, texts, (reg) => createI18n(lang, dict).t('isa.regTarget', { reg }));
  };
  assert.deepEqual(say('halt'), { mnemonic: 'halt', meaning: 'beendet das Programm' }); // N
  assert.deepEqual(say('add r1, r2, r3'), { mnemonic: 'add', meaning: 'r1 = r2 + r3' }); // R
  assert.equal(say('jmp r1').meaning, 'springt zu der Adresse in r1'); // R, target in a register
  assert.equal(say('call r1', 'en').meaning, 'calls the subroutine at the address in r1');
  assert.equal(say('ld r0, [fp - 8]').meaning, 'r0 = Wort im Speicher bei [fp - 8]'); // I
  assert.equal(say('sys WRITE_INT', 'en').meaning, 'system call WRITE_INT, changes at most r0'); // I
  assert.equal(say('jlt loop.next').meaning, 'springt zu loop.next, wenn a < b (mit Vorzeichen)'); // J
  assert.equal(say('jlt 0x0104', 'en').meaning, 'jumps to 0x0104 if a < b (signed)');
  // Not an instruction, and forms the disassembler never prints.
  assert.equal(say('.word 0x00000000'), null);
  assert.equal(say(''), null);
  assert.deepEqual(say('add r1, 5'), { mnemonic: 'add', meaning: '' });
});

test('jump and call targets show their label', () => {
  const labels = new Map([[0x0104, 'loop'], [0x0200, 'f.next'], [5, 'five']]);
  assert.equal(withLabel('jnz 0x0104', labels), 'jnz loop');
  assert.equal(withLabel('call 0x0200', labels), 'call f.next');
  // No label there, not an address of the program, or not a jump: unchanged.
  for (const text of ['jmp 0x0108', 'jmp -2096896', 'jmp r1', 'and r1, r2, 0x0104', 'ld r1, [0x0104]', 'mov r1, 5', 'sys 5', 'ret', '.word 0x00000104']) {
    assert.equal(withLabel(text, labels), text);
  }
});

test('the link to an entry survives the router', () => {
  const route = parseHash(formatRoute('manual', { topic: 'befehlsliste' }, { op: 'jz' }));
  assert.equal(route.params.topic, 'befehlsliste');
  assert.equal(route.query.get('op'), 'jz');
});

test('the topic about instructions links to the list', () => {
  for (const [lang, , dict] of LANGS) assert.match(dict['manual.befehle.body'], /\]\((?:handbuch|manual):befehlsliste\)/, lang);
});
