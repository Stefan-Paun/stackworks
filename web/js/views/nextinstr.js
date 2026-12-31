// The line below the register title: the instruction the machine executes next, what it does,
// and a link to its entry in the instruction list.
import { el, setText } from '../dom.js';
import { explainInstr } from '../isa.js';
import { formatRoute } from '../router.js';

/** onOpen(mnemonic) shows the entry beside the machine; a modified click opens the page instead. */
export function createNextInstr({ t, texts, onOpen }) {
  let mnemonic = null;
  const code = el('code', {});
  const link = el('a', {
    class: 'next-link', title: t('regs.nextOpen'),
    onclick: (ev) => {
      if (mnemonic === null || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
      ev.preventDefault();
      onOpen(mnemonic);
    },
  }, code);
  const label = el('span', { class: 'next-label' }, t('regs.next'));
  const meaning = el('span', {});
  const node = el('p', { class: 'next-instr' }, label, ' ', link, ' ', meaning);

  return {
    node,
    /** `text` from session.disasm(pc, 1), or null while there is no next instruction to show. */
    update(text) {
      const info = text === null ? null : explainInstr(text, texts, (reg) => t('isa.regTarget', { reg }));
      mnemonic = info?.mnemonic ?? null;
      label.hidden = link.hidden = text === null;
      setText(code, text ?? '');
      if (mnemonic === null) link.removeAttribute('href');
      else link.setAttribute('href', formatRoute('manual', { topic: 'befehlsliste' }, { op: mnemonic }));
      setText(meaning, text === null ? t('regs.nextIdle') : info ? info.meaning : t('regs.nextInvalid'));
    },
  };
}
