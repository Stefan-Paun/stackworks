// Manual: short reference topics. Used as a tab in the workspace and as the
// #/manual route (a reading page with the topic list beside it).
import { el, mount } from '../dom.js';
import { renderMarkup } from '../markup.js';
import { createIsaList } from './isalist.js';

/** The topic with the searchable instruction list below its text. */
export const ISA_TOPIC = 'befehlsliste';
export const MANUAL_TOPICS = ['register', 'befehle', ISA_TOPIC, 'flags', 'zweierkomplement', 'speicher', 'stack', 'aufruf', 'heap', 'bildschirm', 'systemaufrufe', 'debugger', 'setzwerk'];

export function topicContent(t, topic, headingLevel = 2, list = null) {
  const id = MANUAL_TOPICS.includes(topic) ? topic : MANUAL_TOPICS[0];
  return el('article', { class: 'prose manual-article' },
    el(`h${headingLevel}`, {}, t(`manual.${id}.title`)),
    renderMarkup(t(`manual.${id}.body`), { headingLevel: headingLevel + 1 }),
    list?.node);
}

/** Compact manual for the workspace tab: a topic picker and the article. */
export function createManualTab({ t, isaTexts }) {
  let topic = MANUAL_TOPICS[0];
  const select = el('select', { 'aria-label': t('manual.pick'), onchange: () => { topic = select.value; render(); } },
    MANUAL_TOPICS.map((id) => el('option', { value: id }, t(`manual.${id}.title`))));
  const body = el('div', { class: 'manual-body' });
  const node = el('div', { class: 'manual-tab' }, el('label', { class: 'field-inline' }, t('manual.topic'), select), body);
  let list = null;
  function render() {
    list = topic === ISA_TOPIC ? createIsaList({ t, texts: isaTexts, headingLevel: 4 }) : null;
    mount(body, topicContent(t, topic, 3, list));
  }
  // Links between topics stay inside the tab: leaving the workspace would end the run.
  body.addEventListener('click', (ev) => {
    const topicId = /^#\/manual\/([a-z0-9-]+)$/.exec(ev.target.closest?.('a')?.getAttribute('href') ?? '')?.[1];
    if (!MANUAL_TOPICS.includes(topicId) || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
    ev.preventDefault();
    show(topicId);
    const heading = body.querySelector('h3');
    heading.tabIndex = -1;
    heading.focus();
  });
  /** Opens a topic; for the instruction list, `op` narrows it to one instruction. */
  function show(id, op = null) {
    if (!MANUAL_TOPICS.includes(id)) return;
    topic = id;
    select.value = id;
    render();
    if (op) list?.show(op);
  }
  render();
  return {
    node,
    show,
  };
}

/** #/manual[/<topic>] page; `op` preselects an entry of the instruction list. */
export function renderManualPage(app, topic, op = null) {
  const { t } = app;
  const current = MANUAL_TOPICS.includes(topic) ? topic : MANUAL_TOPICS[0];
  return el('div', { class: 'page page-manual' },
    el('nav', { class: 'toc', 'aria-label': t('manual.toc') },
      el('h1', { class: 'toc-title' }, t('nav.manual')),
      el('ol', {}, MANUAL_TOPICS.map((id) => el('li', {}, el('a', {
        href: `#/manual/${id}`,
        'aria-current': id === current ? 'page' : null,
      }, t(`manual.${id}.title`)))))),
    topicContent(t, current, 2, current === ISA_TOPIC ? createIsaList({ t, texts: app.isaTexts, headingLevel: 3, op }) : null));
}
