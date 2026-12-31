// Instruction list of the manual: every mnemonic with description, example and the facts from
// the opcode table, grouped and filtered while typing.
import { el, setText } from '../dom.js';
import { ISA_GROUPS, conditionText, filterIsa, isaEntry } from '../isa.js';
import { renderMarkup } from '../markup.js';

const unique = (list) => [...new Set(list)];

function formRow(t, form) {
  const facts = [`0x${form.opcode.toString(16).toUpperCase().padStart(2, '0')}`, t('isa.format', { name: form.format })];
  if (form.imm) facts.push(t(`isa.imm.${form.imm}`, { min: form.range?.[0], max: form.range?.[1] }));
  return el('li', {}, el('code', {}, form.syntax), el('span', { class: 'isa-facts' }, facts.join(' · ')));
}

function entryNode({ t, texts, headingLevel }, mnemonic) {
  const data = isaEntry(mnemonic);
  const text = texts[mnemonic];
  const cycles = unique(data.forms.map((f) => f.cycles));
  const effects = unique(data.forms.map((f) => f.flags ?? 'none'));
  return el('section', { class: 'isa-entry', dataset: { op: mnemonic } },
    el('div', { class: 'isa-head' },
      el(`h${headingLevel}`, { class: 'mono', tabindex: '-1' }, mnemonic),
      data.aliases.length ? el('span', { class: 'isa-facts' }, t('isa.alias', { names: data.aliases.join(', ') })) : null,
      el('span', { class: 'isa-facts isa-cycles' }, cycles.map((n) => t('isa.cycles', { count: n })).join(' / '))),
    renderMarkup(text.text),
    el('pre', {}, el('code', {}, text.example.join('\n'))),
    el('ul', { class: 'isa-forms' }, data.forms.map((f) => formRow(t, f))),
    el('p', { class: 'isa-facts' },
      data.when ? t('isa.when', { when: conditionText(data.when, t) }) : null,
      data.when ? ' ' : null,
      effects.map((f) => t(`isa.flags.${f}`)).join(' ')));
}

/** {node, show(op)}; `show` narrows the list to one instruction and focuses it. */
export function createIsaList({ t, texts, headingLevel = 3, op = null }) {
  const status = el('p', { class: 'isa-count', role: 'status' });
  const input = el('input', {
    type: 'text', class: 'isa-filter', maxlength: 60, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
    placeholder: t('isa.filterHint'),
    oninput: () => apply(),
    onkeydown: (ev) => {
      if (ev.key !== 'Escape' || input.value === '') return;
      ev.preventDefault();
      input.value = '';
      apply();
    },
  });
  const entries = new Map();
  const titles = new Map(ISA_GROUPS.flatMap((g) => g.mnemonics.map((m) => [m, t(`isa.group.${g.id}`)])));
  const groups = ISA_GROUPS.map((g) => {
    const nodes = g.mnemonics.map((m) => {
      const node = entryNode({ t, texts, headingLevel: headingLevel + 1 }, m);
      entries.set(m, node);
      return node;
    });
    return { mnemonics: g.mnemonics, node: el('section', { class: 'isa-group' }, el(`h${headingLevel}`, {}, t(`isa.group.${g.id}`)), nodes) };
  });

  function apply() {
    const found = filterIsa(input.value, texts, (m) => titles.get(m));
    for (const [m, node] of entries) node.hidden = !found.has(m);
    for (const g of groups) g.node.hidden = !g.mnemonics.some((m) => found.has(m));
    setText(status, found.size ? t('isa.count', { count: found.size, total: entries.size }) : t('isa.none', { query: input.value.trim() }));
  }

  /** Puts a known mnemonic into the filter; unknown names (from a link) leave the full list. */
  function narrow(name) {
    const entry = isaEntry(name);
    input.value = entry?.mnemonic ?? '';
    apply();
    return entry;
  }
  narrow(op);

  return {
    node: el('div', { class: 'isa-list' },
      el('div', { class: 'isa-search' }, el('label', { class: 'field-inline' }, t('isa.filter'), input), status),
      groups.map((g) => g.node)),
    show(name) {
      const entry = narrow(name);
      if (entry) entries.get(entry.mnemonic).querySelector('.isa-head > :first-child').focus();
    },
  };
}
