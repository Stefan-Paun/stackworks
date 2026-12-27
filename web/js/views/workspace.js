// The level workspace (and, with sandbox: true, the sandbox): debugger bar,
// task, editor, registers, stack, screen, console and memory tabs. Owns the
// Session and turns user actions into VM calls; the panes only render views.
// Setzwerk mode (setz: true or a level with language = setz): the player writes
// Setzwerk on the left, the compiled assembly appears read-only on the right and
// runs on the same machine; the debugger works on the assembly and mirrors the
// current line into the Setzwerk source.
import { el, mount, setText } from '../dom.js';
import { icon } from '../icons.js';
import { GOAL, STATUS, STATUS_NAME, REG_NAMES, hex, signed } from '../machine.js';
import { diffBytes } from '../hexdump.js';
import { renderMarkup } from '../markup.js';
import { createEditor } from './editor.js';
import { createRegisters } from './registers.js';
import { createStack } from './stack.js';
import { createScreen } from './screen.js';
import { createConsole } from './console.js';
import { createTests } from './tests.js';
import { createHexdump } from './hexdump.js';
import { createHeapmap } from './heapmap.js';
import { createManualTab } from './manual.js';
import { renderResult } from './result.js';
import { createTabs } from './tabs.js';
import { createSandboxPanel, SANDBOX_EXAMPLES, SETZ_EXAMPLES } from './sandbox.js';

const RUN_SLICE = 50000;
const MOBILE_TABS = ['task', 'code', 'regs', 'stack', 'screen', 'console', 'mem'];
const TUTORIAL_ITEMS = ['step', 'breakpoint', 'run', 'back'];
const SETZ_PALETTE = ['var', 'fn', 'if', 'else', 'while', 'return', 'read()', 'print(', 'putc(', '{', '}', '(', ')', ';', ' = ', ' == ', ' != ', ' < ', ' % ', '// '];
// A failed assemble unloads the session's program (Session::assemble); a compile error must
// leave the machine in exactly that state, so the workspace assembles this invalid line.
const UNLOAD = '.unload';
// "; line N:" / "; Zeile N:" comments of the compiler mark the source line of what follows.
const SETZ_LINE = /^\s*;\s*(?:line|Zeile)\s+(\d+):/;

/** Map from assembly line to Setzwerk line, read from the compiler's comments. */
export function setzLineMap(asm) {
  const map = new Map();
  let cur = null;
  asm.split('\n').forEach((text, i) => {
    const m = SETZ_LINE.exec(text);
    if (m) cur = Number(m[1]);
    // A comment in column 1 starts a new function or part; the epilogue belongs to no line.
    else if (/^;/.test(text) || /^\.exit:/.test(text)) cur = null;
    if (cur !== null) map.set(i + 1, cur);
  });
  return map;
}

/** Text of a Setzwerk compile error ({key, line, col, args}) in the UI language. */
export function setzErrorText(t, err) {
  const args = { ...err.args };
  if ('found' in args) {
    const v = args.found;
    args.found = v === '' ? t('setz.found.eof') : /^-?\d+$/.test(v) ? t('setz.found.number', { v }) : t('setz.found.token', { v });
  }
  if ('what' in args) args.what = t(`setz.what.${args.what}`);
  return t(err.key, args);
}

export function faultText(t, fault) {
  const args = { ...fault.args };
  const raw = typeof args.addr === 'number' ? args.addr >>> 0 : null;
  for (const k of ['addr', 'target', 'sp']) if (k in args) args[k] = `0x${hex(args[k], 4)}`;
  if ('word' in args) args.word = `0x${hex(args.word)}`;
  if ('access' in args) args.access = t(`access.${args.access}`);
  let text = t(fault.key, args);
  // An address made of the heap fill patterns points at the real cause: a pointer that was
  // read from freed (DD) or never written (CD) heap memory.
  if (raw !== null && raw >>> 16 === 0xDDDD) text += ` ${t('fill.freed')}`;
  else if (raw !== null && raw >>> 16 === 0xCDCD) text += ` ${t('fill.unwritten')}`;
  return text;
}

function diagText(t, d) {
  const args = { ...d.args };
  let text = t(d.key, args);
  if (d.args?.suggestion) text += ` ${t('asm.suggestion', { suggestion: d.args.suggestion })}`;
  if (d.args?.hint === 'li') text += ` ${t('asm.hint_li')}`;
  return text;
}

export async function renderWorkspace(app, { levelId = null, sandbox = false, initialCode = null, setz = false } = {}) {
  const { t, lang, progress } = app;
  const level = sandbox ? null : await app.levels.load(levelId);
  if (!sandbox && !level) return null;
  const { levels } = await app.levels.index();
  const setzMode = setz || level?.language === 'setz';
  const storeId = sandbox ? (setzMode ? 'setzwerk' : 'sandbox') : level.id;
  const session = app.vm.newSession(level ? level.handle : null);
  const record = () => progress.level(storeId);
  const visibleTests = level ? level.tests.map((x, i) => ({ ...x, index: i })).filter((x) => !x.hidden) : [];

  const ui = {
    assembledSource: null,
    diagnostics: [],
    result: null,
    testIndex: sandbox ? -1 : (visibleTests[0]?.index ?? -1),
    prev: null,
    changedRegs: new Set(),
    changedBytes: new Set(),
    running: false,
    bpLines: new Set(),
    lineToAddr: new Map(),
    addrToLine: new Map(),
    labels: new Map(),
    afterCall: new Map(),
    trapAddr: null,
    hints: 0,
    notice: null,
    raf: 0,
    sliderRaf: 0,
    typedInts: [],
    typedText: '',
    expected: null,
    expectedFor: null,
    hotLine: null,
    compileError: null,
    srcOfAsm: new Map(),
    asmOfSrc: new Map(),
    caretInAsm: false,
  };

  // ------------------------------------------------------------ layout
  const statusChip = el('p', { class: 'status-chip', role: 'status' });
  const titleText = sandbox ? t(setzMode ? 'setz.title' : 'sandbox.title') : level.title[lang] ?? level.title.de;
  const head = el('div', { class: 'ws-head' },
    el('nav', { class: 'crumbs', 'aria-label': t('nav.crumbs') },
      el('a', { href: '#/' }, t('nav.plan')),
      el('span', { 'aria-hidden': 'true' }, '/'),
      el('span', {}, sandbox ? t(setzMode ? 'nav.setzwerk' : 'nav.sandbox') : t('plan.chapter', { n: level.chapter, title: t(`chapter.${level.chapter}`) }))),
    el('h1', { class: 'ws-title', id: 'ws-title', tabindex: '-1' },
      sandbox ? null : el('span', { class: 'ws-num mono' }, `${level.chapter}.${level.order}`),
      titleText),
    statusChip);

  const btn = (action, iconName, label, key, cls = '') => el('button', {
    type: 'button', class: ['btn', 'dbg-btn', cls], dataset: { action },
    'aria-keyshortcuts': key ?? null,
    title: key ? `${label} (${key})` : null,
    onclick: () => act(action),
  }, icon(iconName), el('span', { class: 'btn-label' }, label), key ? el('kbd', { 'aria-hidden': 'true' }, key) : null);
  const runBtn = btn('runPause', 'run', t('dbg.run'), 'L');
  const stepBtn = btn('step', 'step', t('dbg.step'), 'S');
  const overBtn = btn('stepOver', 'stepOver', t('dbg.over'), 'O', 'dbg-extra');
  const outBtn = btn('stepOut', 'stepOut', t('dbg.out'), 'U', 'dbg-extra');
  const toLineBtn = btn('runToLine', 'toLine', t('dbg.toLine'), 'G', 'dbg-extra');
  const backBtn = btn('back', 'back', t('dbg.back'), 'Z');
  const restartBtn = btn('restart', 'restart', t('dbg.restart'), 'R');
  const primary = el('button', {
    type: 'button', class: 'btn btn-primary dbg-primary', dataset: { action: 'assembleTest' },
    'aria-keyshortcuts': 'Control+Enter Meta+Enter',
    onclick: () => act('assembleTest'),
  }, icon(sandbox ? 'assemble' : 'test'), el('span', { class: 'btn-label' }, el('span', { class: 'lbl-long' }, primaryLabel()), el('span', { class: 'lbl-short', 'aria-hidden': 'true' }, sandbox ? t(setzMode ? 'dbg.compileShort' : 'dbg.assembleShort') : t('dbg.testShort'))), el('kbd', { 'aria-hidden': 'true' }, t('dbg.modEnter')));
  function primaryLabel() {
    if (sandbox) return setzMode ? t('dbg.compile') : t('dbg.assemble');
    return setzMode ? t('dbg.compileTest') : t('dbg.assembleTest');
  }
  const slider = el('input', { type: 'range', min: 0, max: 0, value: 0, step: 1, class: 'timeline-range', id: 'timeline', 'aria-describedby': 'timeline-out' });
  const sliderOut = el('output', { class: 'timeline-out mono', id: 'timeline-out', for: 'timeline' });
  const timeline = el('div', { class: 'timeline' },
    el('label', { for: 'timeline', class: 'timeline-label' }, t('dbg.timeline')), slider, sliderOut);
  const testSelect = el('select', { class: 'test-select', 'aria-label': t('dbg.testcase'), onchange: () => { ui.testIndex = Number(testSelect.value); restart(); } },
    visibleTests.map((x) => el('option', { value: x.index }, x.name)));
  const toolbar = el('div', { class: 'dbg', role: 'toolbar', 'aria-label': t('dbg.label') },
    primary,
    el('div', { class: 'dbg-group' }, restartBtn, backBtn, stepBtn, overBtn, outBtn, toLineBtn, runBtn),
    timeline,
    sandbox ? null : el('label', { class: 'test-pick' }, el('span', {}, t('dbg.testcase')), testSelect));

  // Task pane
  const taskBody = el('div', { class: 'task prose' });
  const hintsBody = el('div', { class: 'hints prose' });
  const tests = createTests({ t, num: app.i18n.num, onOpen: (i) => openTest(i), faultText: (f) => faultText(t, f) });
  const resultBody = el('div', { class: 'result-wrap' });
  let taskTabs = null;
  let taskPane;
  if (sandbox) {
    const panel = createSandboxPanel({
      t, lang, getCode: () => playerCode(), onLoad: (code) => { input.value = code; onCode(code); invalidate(); },
      ...(setzMode ? { examples: SETZ_EXAMPLES, texts: 'setz', route: 'setzwerk' } : {}),
    });
    taskPane = el('section', { class: 'pane pane-task', 'aria-label': t(setzMode ? 'setz.title' : 'sandbox.title') }, panel.node);
  } else {
    taskTabs = createTabs({
      label: t('task.tabs'),
      items: [
        { id: 'task', label: t('task.task'), panel: taskBody },
        { id: 'hints', label: t('task.hints'), panel: hintsBody },
        { id: 'tests', label: t('task.tests'), panel: tests.node },
        { id: 'result', label: t('task.result'), panel: resultBody, hidden: true },
      ],
    });
    taskPane = el('section', { class: 'pane pane-task', 'aria-label': t('task.tabs') }, taskTabs.node);
  }

  // Code pane
  const sizeNote = el('span', { class: 'pane-note mono' });
  const notice = el('div', { class: 'notice', role: 'status', hidden: true });
  const saved = record().code;
  const firstExample = setzMode ? SETZ_EXAMPLES[1].code[lang] ?? SETZ_EXAMPLES[1].code.de : SANDBOX_EXAMPLES[0].code;
  const code = initialCode ?? saved ?? (sandbox ? firstExample : level.start);
  let saveTimer = 0;
  const onCode = (value) => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => progress.saveCode(storeId, value), 400);
    renderStatus();
  };
  // `editor` always holds the assembly the machine runs (in Setzwerk mode read-only and
  // generated); `input` is the editor the player types into.
  const editor = createEditor({
    t,
    value: setzMode ? t('setz.asmEmpty') : code,
    label: setzMode ? t('setz.asmLabel') : t('editor.label'),
    onInput: setzMode ? null : onCode,
    onToggleBreakpoint: (line) => toggleBreakpoint(line),
    onEscape: () => stepBtn.focus(),
    palette: setzMode ? null : undefined,
    readonly: setzMode,
  });
  const srcEditor = setzMode ? createEditor({
    t,
    value: code,
    label: t('setz.editorLabel'),
    onInput: onCode,
    onToggleBreakpoint: (line) => toggleSrcBreakpoint(line),
    onEscape: () => stepBtn.focus(),
    palette: SETZ_PALETTE,
  }) : null;
  const input = srcEditor ?? editor;
  // Setzwerk: "Run to line" takes the caret of the side that had the focus last.
  if (srcEditor) {
    editor.textarea.addEventListener('focus', () => { ui.caretInAsm = true; });
    srcEditor.textarea.addEventListener('focus', () => { ui.caretInAsm = false; });
  }
  const playerCode = () => input.value;
  const codePane = setzMode
    ? el('section', { class: 'pane pane-code pane-setz', 'aria-labelledby': 'h-code' },
      el('header', { class: 'pane-head' }, el('h2', { id: 'h-code' }, t('setz.codeTitle')), sizeNote),
      notice,
      el('div', { class: 'setz-split' },
        el('section', { class: 'setz-side', 'aria-labelledby': 'h-setz-src' },
          el('h3', { class: 'setz-head', id: 'h-setz-src' }, t('setz.srcTitle')), srcEditor.node),
        el('section', { class: 'setz-side setz-asm', 'aria-labelledby': 'h-setz-asm' },
          el('h3', { class: 'setz-head', id: 'h-setz-asm' }, t('setz.asmTitle')), editor.node)))
    : el('section', { class: 'pane pane-code', 'aria-labelledby': 'h-code' },
      el('header', { class: 'pane-head' }, el('h2', { id: 'h-code' }, t('editor.title')), sizeNote),
      notice, editor.node);

  // State panes
  const registers = createRegisters({ t, onSetReg: (r, v) => setReg(r, v), onBackToChange: (k, target) => backToChange(k, target) });
  const stack = createStack({ t });
  const screen = createScreen({ t });
  const consoleView = createConsole({
    t,
    interactive: sandbox,
    onInt: (v) => { session.pushInt(v); ui.typedInts.push(v); afterInput(); },
    onText: (s) => { session.pushText(s); ui.typedText += s; afterInput(); },
    onClose: () => { session.closeInput(); afterInput(); },
  });
  const hexdump = createHexdump({ t });
  const heapmap = createHeapmap({ t });
  const manual = createManualTab({ t });
  const memTabs = createTabs({
    label: t('mem.tabs'),
    items: [
      { id: 'hex', label: t('mem.hex'), panel: hexdump.node },
      { id: 'heap', label: t('mem.heap'), panel: heapmap.node },
      { id: 'manual', label: t('mem.manual'), panel: manual.node },
    ],
    onChange: () => refresh(),
  });
  const memPane = el('section', { class: 'pane pane-mem', 'aria-label': t('mem.tabs') }, memTabs.node);

  const mobileTabs = el('div', { class: 'ws-mobile-tabs', role: 'tablist', 'aria-label': t('ws.views') },
    MOBILE_TABS.map((id) => el('button', {
      type: 'button', role: 'tab', class: 'mtab', dataset: { tab: id },
      'aria-selected': id === 'code' ? 'true' : 'false',
      onclick: () => setMobileTab(id),
    }, id === 'task' && sandbox ? t('sandbox.examples') : t(`ws.tab.${id}`))));

  const grid = el('div', { class: 'ws-grid' },
    el('div', { class: 'ws-col ws-col-a' }, taskPane, codePane),
    el('div', { class: 'ws-col ws-col-b' }, registers.node, stack.node),
    el('div', { class: 'ws-col ws-col-c' }, screen.node, consoleView.node, memPane));
  const root = el('div', { class: 'ws', dataset: { mode: sandbox ? 'sandbox' : 'level', mtab: 'code', setz: setzMode ? '1' : '0' } },
    head, toolbar, mobileTabs, grid);

  function setMobileTab(id) {
    root.dataset.mtab = id;
    for (const b of mobileTabs.children) b.setAttribute('aria-selected', b.dataset.tab === id ? 'true' : 'false');
    refresh();
  }

  // ------------------------------------------------------------ task content
  function renderTask() {
    if (sandbox) return;
    const items = [renderMarkup(level.text(lang), { headingLevel: 3 })];
    if (level.kind === 'tutorial') {
      const rec = record();
      items.push(el('div', { class: 'checklist' },
        el('h3', {}, t('tutorial.title')),
        el('ul', {}, TUTORIAL_ITEMS.map((item) => el('li', { class: rec.tutorial[item] ? 'is-done' : '' },
          el('span', { class: 'check-box', 'aria-hidden': 'true' }, rec.tutorial[item] ? icon('check') : null),
          t(`tutorial.${item}`),
          el('span', { class: 'sr-only' }, rec.tutorial[item] ? ` (${t('tutorial.done')})` : ` (${t('tutorial.open')})`))))));
    }
    mount(taskBody, items);
  }

  function renderHints() {
    if (sandbox) return;
    const hints = level.hints(lang);
    const shown = hints.slice(0, ui.hints).map((h, i) => el('section', { class: 'hint' },
      el('h3', {}, t('hints.n', { n: i + 1, total: hints.length })), renderMarkup(h, { headingLevel: 4 })));
    const more = ui.hints < hints.length
      ? el('button', { type: 'button', class: 'btn', onclick: () => { ui.hints += 1; renderHints(); hintsBody.querySelector('.hint:last-of-type h3')?.focus(); } },
        t(ui.hints === 0 ? 'hints.first' : 'hints.next', { n: ui.hints + 1 }))
      : null;
    mount(hintsBody, el('p', { class: 'muted' }, t('hints.intro')), shown, more);
    for (const h of hintsBody.querySelectorAll('.hint h3')) h.tabIndex = -1;
  }

  // ------------------------------------------------------------ machine glue
  function rebuildMaps() {
    ui.lineToAddr.clear();
    ui.addrToLine.clear();
    for (const e of session.lineMap()) {
      if (e.f !== 0) continue;
      if (!ui.lineToAddr.has(e.l)) ui.lineToAddr.set(e.l, e.a);
      ui.addrToLine.set(e.a, e.l);
    }
    ui.labels.clear();
    ui.afterCall.clear();
    ui.trapAddr = null;
    for (const s of session.symbols()) {
      if (s.name === '__trap') ui.trapAddr = s.value;
      else if (!ui.labels.has(s.value)) ui.labels.set(s.value, s.name);
    }
  }

  function applyBreakpoints() {
    session.clearBreakpoints();
    for (const line of ui.bpLines) {
      const a = ui.lineToAddr.get(line);
      if (a !== undefined) session.setBreakpoint(a, true);
    }
  }

  // Setzwerk mode: compile first. Returns the assembly, or null after a compile error (the
  // machine is then unloaded, like after an assembler error).
  function compile() {
    const res = app.vm.compileSetz(playerCode(), lang);
    if (res.ok) {
      ui.compileError = null;
      editor.value = res.asm;
      ui.srcOfAsm = setzLineMap(res.asm);
      return res.asm;
    }
    ui.compileError = res.error;
    session.assemble(UNLOAD);
    return null;
  }

  function mapSourceLines() {
    ui.asmOfSrc.clear();
    for (const [asmLine, srcLine] of ui.srcOfAsm) {
      if (ui.lineToAddr.has(asmLine) && !ui.asmOfSrc.has(srcLine)) ui.asmOfSrc.set(srcLine, asmLine);
    }
  }

  function errorAnnouncement() {
    if (ui.compileError) return t('live.setzError', { line: ui.compileError.line, text: setzErrorText(t, ui.compileError) });
    return t('live.asmErrors', { count: ui.diagnostics.length });
  }

  function assemble() {
    if (setzMode) {
      const asm = compile();
      if (asm === null) {
        ui.assembledSource = playerCode();
        ui.diagnostics = [];
        ui.hotLine = null;
        ui.prev = null;
        ui.result = null;
        ui.changedRegs = new Set();
        ui.changedBytes = new Set();
        ui.lineToAddr.clear();
        ui.addrToLine.clear();
        ui.asmOfSrc.clear();
        const e = ui.compileError;
        setNotice('error', t('setz.summary', { line: e.line }));
        srcEditor.setErrors([{ line: e.line, col: e.col, text: setzErrorText(t, e) }]);
        editor.setErrors([]);
        setText(sizeNote, '');
        return false;
      }
      srcEditor.setErrors([]);
    }
    const res = session.assemble(editor.value);
    ui.assembledSource = playerCode();
    ui.diagnostics = res.diagnostics ?? [];
    ui.hotLine = null;
    ui.prev = null;
    ui.changedRegs = new Set();
    ui.changedBytes = new Set();
    if (res.ok) {
      rebuildMaps();
      if (setzMode) mapSourceLines();
      applyBreakpoints();
      setNotice(null);
      resetMachine();
    } else {
      ui.result = null;
      setNotice('error', t('asm.summary', { count: ui.diagnostics.length }));
    }
    editor.setErrors(ui.diagnostics.filter((d) => d.file === 0).map((d) => ({ line: d.line, col: d.col, text: diagText(t, d) })));
    setText(sizeNote, res.ok ? t('editor.size', { n: res.size }) : '');
    return res.ok;
  }

  function ensureAssembled() {
    if (ui.assembledSource === playerCode() && session.state().status !== STATUS.NOT_ASSEMBLED) return true;
    const ok = assemble();
    refresh();
    if (!ok) app.announce(errorAnnouncement());
    return ok;
  }

  function capture() {
    const st = session.state();
    ui.prev = { regs: [...st.regs], flags: st.flags, mem: session.memory().slice(), pc: st.pc, steps: st.steps };
  }

  function diff() {
    if (!ui.prev) { ui.changedRegs = new Set(); ui.changedBytes = new Set(); return; }
    const st = session.state();
    ui.changedRegs = new Set(st.regs.map((v, i) => (v !== ui.prev.regs[i] ? i : -1)).filter((i) => i >= 0));
    ui.changedBytes = diffBytes(ui.prev.mem, session.memory());
    ui.quietBytes = Boolean(ui.runDiff);
    ui.runDiff = false;
  }

  function invalidate() {
    stop();
    ui.prev = null;
    ui.changedRegs = new Set();
    ui.changedBytes = new Set();
    refresh();
  }

  function setNotice(kind, text) {
    ui.notice = kind ? { kind, text } : null;
    notice.hidden = !kind;
    notice.className = kind ? `notice notice-${kind}` : 'notice';
    if (kind) mount(notice, icon(kind === 'ok' ? 'check' : 'cross'), el('span', {}, text));
  }

  function noticeFromState() {
    const st = session.state();
    if (st.status === STATUS.FAULT) {
      const f = session.fault();
      if (f) setNotice('error', t('notice.fault', { line: ui.addrToLine.get(f.pc) ?? '?', text: faultText(t, f) }));
    } else if (st.status === STATUS.BUDGET_EXCEEDED) {
      const counts = session.lineCounts();
      const hottest = counts.reduce((best, c) => (c[1] > (best?.[1] ?? 0) ? c : best), null);
      ui.hotLine = hottest?.[0] ?? null;
      setNotice('warn', t('notice.budget', { cycles: app.i18n.num(st.cycles), line: hottest?.[0] ?? '?' }));
    } else if (st.status === STATUS.HALTED && ui.notice?.kind !== 'ok' && ui.notice?.kind !== 'error') setNotice(null);
    else if (ui.notice?.kind === 'warn' || (ui.notice?.kind === 'error' && ui.diagnostics.length === 0)) setNotice(null);
  }

  function describeStep(prevPc) {
    const st = session.state();
    const instr = session.disasm(prevPc, 1)[0]?.text ?? '';
    const changes = [];
    for (const i of ui.changedRegs) changes.push(`${REG_NAMES[i]}: ${signed(ui.prev.regs[i])} → ${signed(st.regs[i])}`);
    if (ui.changedBytes.size) changes.push(t('live.bytes', { count: ui.changedBytes.size }));
    return t('live.step', { line: ui.addrToLine.get(prevPc) ?? '?', instr, changes: changes.join(', ') || t('live.noChange') });
  }

  // ------------------------------------------------------------ actions
  // Puts the machine at the start of the selected test. A test whose start already fails
  // (e.g. a function test whose `call` label is missing) comes back as FAULT and is shown
  // like any other fault; an outright error status gets its own message instead of
  // silently leaving the machine in some other state.
  function resetMachine({ quiet = false } = {}) {
    const status = session.reset(ui.testIndex) >>> 0;
    if (status === STATUS.ERROR) {
      if (!quiet) setNotice('error', t('notice.resetFailed'));
    } else if (!quiet) noticeFromState();
    return status;
  }

  function step() {
    if (!ensureAssembled()) return;
    stop();
    const st = session.state();
    if (st.status !== STATUS.PAUSED && st.status !== STATUS.BREAKPOINT) { app.announce(statusText()); return; }
    capture();
    session.step(1);
    diff();
    tutorial('step');
    noticeFromState();
    refresh();
    app.announce(describeStep(ui.prev.pc));
  }

  function back() {
    if (!ensureAssembled()) return;
    stop();
    if (session.state().steps === 0) { app.announce(t('live.atStart')); return; }
    capture();
    session.back(1);
    diff();
    tutorial('back');
    noticeFromState();
    refresh();
    app.announce(t('live.back', { step: session.state().steps, line: ui.addrToLine.get(session.state().pc) ?? '?' }));
  }

  function restart() {
    stop();
    if (!ensureAssembled()) return;
    setNotice(null);
    resetMachine();
    ui.prev = null;
    diff();
    refresh();
    app.announce(t('live.restart'));
  }

  function gotoStep(n) {
    if (!ensureAssembled()) return;
    stop();
    capture();
    session.goto(n);
    diff();
    noticeFromState();
    refresh();
  }

  function stop() {
    if (ui.raf) cancelAnimationFrame(ui.raf);
    ui.raf = 0;
    if (ui.running) { ui.running = false; renderToolbar(); }
  }

  function runPause() {
    if (ui.running) {
      stop();
      app.announce(t('live.paused', { step: session.state().steps }));
      refresh();
      return;
    }
    if (!ensureAssembled()) return;
    const st = session.state();
    if (st.status !== STATUS.PAUSED && st.status !== STATUS.BREAKPOINT) { app.announce(statusText()); return; }
    capture();
    runFrames(() => {
      const status = session.run(RUN_SLICE);
      return { status, pending: status === STATUS.PAUSED };
    }, stoppedText);
  }

  const stoppedText = () => t('live.stopped', { status: statusText(), line: ui.addrToLine.get(session.state().pc) ?? '?' });

  // Runs `slice()` once per animation frame while it reports `pending` (only the time slice
  // ended), then shows where the run stopped and announces `text(status)`.
  function runFrames(slice, text) {
    ui.running = true;
    renderToolbar();
    const frame = () => {
      const { status, pending } = slice();
      if (pending && ui.running) {
        ui.raf = requestAnimationFrame(frame);
        refresh(true);
        return;
      }
      finishRun(status, text);
    };
    ui.raf = requestAnimationFrame(frame);
  }

  function finishRun(status, text) {
    ui.running = false;
    ui.raf = 0;
    ui.runDiff = true;
    diff();
    if (status === STATUS.BREAKPOINT) tutorial('run');
    noticeFromState();
    refresh();
    app.announce(text(status));
  }

  // Step over, step out, run to line: the core follows the goal across time slices
  // (docs/ABI.md "Run goals"). The first slice names the goal and runs at once, so a goal that
  // is only one step (step over on anything but a call) looks and sounds exactly like Step.
  function runGoal(mode, arg, reachedText) {
    stop();
    const st = session.state();
    if (st.status !== STATUS.PAUSED && st.status !== STATUS.BREAKPOINT) { app.announce(statusText()); return; }
    capture();
    const text = (status) => (status === STATUS.PAUSED ? reachedText(session.state()) : stoppedText());
    const first = session.runTo(mode, arg, RUN_SLICE);
    // Cannot happen while the line map matches the program; say so rather than nothing.
    if (first.status === STATUS.ERROR) { refresh(); app.announce(statusText()); return; }
    if (first.pending) {
      runFrames(() => session.runTo(GOAL.CONTINUE, 0, RUN_SLICE), text);
      refresh(true);
    } else if (mode === GOAL.OVER && session.state().steps === st.steps + 1) {
      diff();
      noticeFromState();
      refresh();
      app.announce(describeStep(ui.prev.pc));
    } else finishRun(first.status, text);
  }

  const lineOfPc = (st) => ui.addrToLine.get(st.pc) ?? '?';

  function stepOver() {
    if (!ensureAssembled()) return;
    runGoal(GOAL.OVER, 0, (st) => t('live.over', { line: lineOfPc(st), step: st.steps }));
  }

  function stepOut() {
    if (!ensureAssembled()) return;
    runGoal(GOAL.OUT, 0, (st) => t('live.out', { line: lineOfPc(st), step: st.steps }));
  }

  // Runs to the caret line of the editor. In Setzwerk mode the caret of the source side means
  // the first instruction compiled from that line; `shown` is the line number announced.
  function runToLine() {
    // A fresh compile rewrites the assembly side: its old caret means nothing then.
    const fresh = ui.assembledSource === playerCode();
    if (!ensureAssembled()) return;
    const fromSrc = Boolean(srcEditor) && !(ui.caretInAsm && fresh);
    const shown = (fromSrc ? srcEditor : editor).caretLine();
    const line = fromSrc ? ui.asmOfSrc.get(shown) : shown;
    const addr = line === undefined ? undefined : ui.lineToAddr.get(line);
    if (addr === undefined) { app.announce(t('live.noInstr', { line: shown })); return; }
    runGoal(GOAL.ADDRESS, addr, (st) => t('live.toLine', { line: shown, step: st.steps }));
  }

  function afterInput() {
    refresh();
    if (session.state().status === STATUS.PAUSED && !ui.running && ui.prev) runPause();
  }

  // `shown` is the line number announced (the Setzwerk line when set from the source).
  function toggleBreakpoint(line, shown = line) {
    if (!ensureAssembled()) return;
    if (!ui.lineToAddr.has(line)) { app.announce(t('live.noInstr', { line: shown })); return; }
    if (ui.bpLines.has(line)) ui.bpLines.delete(line); else { ui.bpLines.add(line); tutorial('breakpoint'); }
    applyBreakpoints();
    refresh();
    app.announce(t(ui.bpLines.has(line) ? 'live.bpOn' : 'live.bpOff', { line: shown }));
  }

  // A breakpoint on a Setzwerk line sits on the first instruction compiled from it.
  function toggleSrcBreakpoint(srcLine) {
    if (!ensureAssembled()) return;
    const asmLine = ui.asmOfSrc.get(srcLine);
    if (asmLine === undefined) { app.announce(t('live.noInstr', { line: srcLine })); return; }
    toggleBreakpoint(asmLine, srcLine);
  }

  function setReg(reg, value) {
    if (!ensureAssembled()) return;
    capture();
    session.setReg(reg, value);
    diff();
    refresh();
    app.announce(t('live.regSet', { reg: reg === 10 ? t('regs.flags') : REG_NAMES[reg], value: reg === 10 ? value : signed(value) }));
  }

  function backToChange(kind, target) {
    if (!ensureAssembled()) return;
    stop();
    capture();
    session.backToChange(kind, target);
    diff();
    noticeFromState();
    refresh();
    app.announce(t('live.backToChange', { reg: REG_NAMES[target] ?? '', step: session.state().steps, line: ui.addrToLine.get(session.state().pc) ?? '?' }));
  }

  function openTest(i) {
    ui.testIndex = i;
    if (!level.tests[i].hidden) testSelect.value = String(i);
    restart();
    setMobileTab('code');
    stepBtn.focus();
  }

  function tutorial(item) {
    if (sandbox || level.kind !== 'tutorial') return;
    if (record().tutorial[item]) return;
    progress.markTutorial(level.id, item);
    renderTask();
  }

  function assembleAndTest() {
    stop();
    const ok = assemble();
    if (!ok) {
      refresh();
      app.announce(errorAnnouncement());
      if (ui.compileError) srcEditor.goToLine(ui.compileError.line, ui.compileError.col);
      else editor.goToLine(ui.diagnostics.find((d) => d.file === 0)?.line ?? 1, ui.diagnostics[0]?.col ?? 1);
      return;
    }
    if (sandbox) {
      setNotice('ok', t(setzMode ? 'notice.compiled' : 'notice.assembled'));
      refresh();
      app.announce(t(setzMode ? 'live.compiled' : 'live.assembled'));
      return;
    }
    const result = session.runTests();
    ui.result = result;
    // An endless loop shows up as an exhausted budget: mark the hottest line.
    const spin = result.tests.find((x) => x.mismatch?.key === 'check.not_halted' && x.mismatch.args?.hottest_line);
    ui.hotLine = spin ? spin.mismatch.args.hottest_line : null;
    const resetStatus = resetMachine({ quiet: true });
    const tutorialMissing = level.kind === 'tutorial' && !progress.tutorialDone(level.id);
    if (result.passed && !tutorialMissing) {
      progress.markSolved(level.id, result.metrics, result.reference);
      // Show the solved machine, not an empty one: play the selected test to its end
      // (it passed, so it halts within its budget). Back and the timeline still reach every step.
      if (resetStatus !== STATUS.ERROR) {
        for (let i = 0; i < 200 && session.run(RUN_SLICE) === STATUS.PAUSED; i++);
        ui.prev = null;
        diff();
      }
      setNotice('ok', t('notice.solved'));
      showResult(result, false);
      taskTabs.select('result');
      resultBody.querySelector('h2')?.focus();
      app.announce(t('live.solved', { cycles: result.metrics.cycles_avg, size: result.metrics.size }));
    } else {
      if (result.passed) setNotice('warn', t('result.tutorialMissing'));
      else setNotice('error', t('notice.testsFailed', { failed: result.tests.filter((x) => !x.passed).length, total: result.tests.length }));
      taskTabs.select('tests');
      app.announce(result.passed ? t('result.tutorialMissing') : t('live.testsFailed', { failed: result.tests.filter((x) => !x.passed).length }));
    }
    if (resetStatus === STATUS.ERROR) setNotice('error', t('notice.resetFailed'));
    if (root.dataset.mtab === 'code' || root.dataset.mtab === 'task') setMobileTab('task');
    refresh();
  }

  function showResult(result, tutorialMissing) {
    const idx = levels.findIndex((l) => l.id === level.id);
    const next = levels.slice(idx + 1).find((l) => progress.isUnlocked(levels, l.id)) ?? null;
    taskTabs.setHidden('result', false);
    mount(resultBody, renderResult({
      t, lang, level, result, record: record(), next, tutorialMissing,
      onSaveSlot: (i) => progress.saveSlot(level.id, i, playerCode()),
    }));
  }

  function act(action) {
    try {
      return dispatch(action);
    } catch (err) {
      // vm.js throws after a trap (and has already reloaded the core) or on misuse.
      console.error(err);
      stop();
      setNotice('error', t('boot.internal'));
      refresh();
      app.announce(t('boot.internal'));
      return true;
    }
  }

  function dispatch(action) {
    switch (action) {
      case 'assembleTest': assembleAndTest(); break;
      case 'step': step(); break;
      case 'stepOver': stepOver(); break;
      case 'stepOut': stepOut(); break;
      case 'runToLine': runToLine(); break;
      case 'back': back(); break;
      case 'runPause': runPause(); break;
      case 'restart': restart(); break;
      case 'breakpoint': {
        if (srcEditor && document.activeElement === srcEditor.textarea) { toggleSrcBreakpoint(srcEditor.caretLine()); break; }
        const inEditor = document.activeElement === editor.textarea;
        const pcLine = ui.addrToLine.get(session.state().pc);
        toggleBreakpoint(inEditor ? editor.caretLine() : pcLine ?? editor.caretLine());
        break;
      }
      case 'tests': if (taskTabs) { taskTabs.select('tests'); setMobileTab('task'); } break;
      case 'leaveEditor': stepBtn.focus(); break;
      default: return false;
    }
    return true;
  }

  // ------------------------------------------------------------ rendering
  // A pushed value that points just behind a `call` is a return address, even without a frame
  // (that is exactly what a forgotten pop leaves on top of it).
  function isReturnAddr(a) {
    if (!ui.addrToLine.has(a) || !ui.addrToLine.has(a - 4)) return false;
    if (!ui.afterCall.has(a)) ui.afterCall.set(a, /^call\b/.test(session.disasm(a - 4, 1)[0]?.text ?? ''));
    return ui.afterCall.get(a);
  }

  function statusText() {
    const st = session.state();
    if (st.status === STATUS.NOT_ASSEMBLED || ui.assembledSource === null) return t('status.not_assembled');
    if (ui.running) return t('status.running');
    return t(`status.${STATUS_NAME[st.status] ?? 'paused'}`);
  }

  function renderToolbar() {
    const st = session.state();
    const assembled = st.status !== STATUS.NOT_ASSEMBLED;
    const canGo = assembled && (st.status === STATUS.PAUSED || st.status === STATUS.BREAKPOINT);
    mount(runBtn, icon(ui.running ? 'pause' : 'run'), el('span', { class: 'btn-label' }, ui.running ? t('dbg.pause') : t('dbg.run')), el('kbd', { 'aria-hidden': 'true' }, 'L'));
    runBtn.setAttribute('aria-pressed', ui.running ? 'true' : 'false');
    // After halt, a fault or an exhausted budget only Restart or Back lead on; Run says so by its look.
    runBtn.setAttribute('aria-disabled', ui.running || canGo || !assembled ? 'false' : 'true');
    for (const b of [stepBtn, overBtn, outBtn, toLineBtn]) b.setAttribute('aria-disabled', canGo || !assembled ? 'false' : 'true');
    backBtn.setAttribute('aria-disabled', assembled && st.steps > 0 ? 'false' : 'true');
    const horizon = Math.max(session.horizon?.() ?? st.steps, st.steps);
    slider.max = String(horizon);
    slider.value = String(st.steps);
    slider.disabled = !assembled || horizon === 0;
    slider.setAttribute('aria-valuetext', t('dbg.stepOf', { step: st.steps, total: horizon }));
    mount(sliderOut, el('span', { class: 'tl-step' }, t('dbg.stepOf', { step: app.i18n.num(st.steps), total: app.i18n.num(horizon) })), el('span', { class: 'tl-cyc' }, ` · ${t('dbg.cycles', { cycles: app.i18n.num(st.cycles) })}`));
  }

  function renderStatus() {
    const st = session.state();
    const dirty = ui.assembledSource !== null && ui.assembledSource !== playerCode();
    const kind = ui.running ? 'running' : ui.assembledSource === null || st.status === STATUS.NOT_ASSEMBLED ? 'idle' : STATUS_NAME[st.status];
    statusChip.dataset.kind = kind;
    const parts = [el('span', { class: 'status-dot', 'aria-hidden': 'true' }), el('span', {}, statusText())];
    if (dirty) parts.push(el('span', { class: 'status-dirty' }, ` · ${t('status.dirty')}`));
    if (!sandbox && ui.result) parts.push(el('span', { class: ui.result.passed ? 'status-ok' : 'status-bad' }, ` · ${t('status.tests', { passed: ui.result.tests.filter((x) => x.passed).length, total: ui.result.tests.length })}`));
    mount(statusChip, parts);
  }

  let pending = false;
  function refresh(light = false) {
    if (light) {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; doRefresh(true); });
      return;
    }
    doRefresh(false);
  }

  function doRefresh(light) {
    const st = session.state();
    const assembled = st.status !== STATUS.NOT_ASSEMBLED && ui.assembledSource !== null;
    const mem = session.memory();
    const line = assembled ? ui.addrToLine.get(st.pc) ?? null : null;
    renderToolbar();
    renderStatus();
    const counts = new Map(assembled ? session.lineCounts() : []);
    const current = assembled && st.status !== STATUS.HALTED ? line : null;
    editor.update({ current, hot: ui.hotLine, errors: ui.diagnostics, counts, breakpoints: ui.bpLines, codeLines: new Set(ui.lineToAddr.keys()) });
    if (srcEditor) {
      // The Setzwerk side mirrors the assembly: current line, hottest line, how often a source
      // line ran (its most executed instruction), breakpoints and where one can be set.
      const src = (n) => (n === null ? null : ui.srcOfAsm.get(n) ?? null);
      const srcCounts = new Map();
      for (const [n, c] of counts) {
        const s = src(n);
        if (s !== null && c > (srcCounts.get(s) ?? 0)) srcCounts.set(s, c);
      }
      const e = ui.compileError;
      srcEditor.update({
        current: assembled ? src(current) : null,
        hot: src(ui.hotLine),
        errors: e ? [{ file: 0, line: e.line, col: e.col, len: 1 }] : [],
        counts: srcCounts,
        breakpoints: new Set([...ui.asmOfSrc].filter(([, a]) => ui.bpLines.has(a)).map(([s]) => s)),
        codeLines: new Set(assembled ? ui.asmOfSrc.keys() : []),
      });
    }
    const editable = assembled && !ui.running && (st.status === STATUS.PAUSED || st.status === STATUS.BREAKPOINT);
    registers.update({ regs: st.regs, flags: st.flags, pc: st.pc, line, prevRegs: ui.prev?.regs, prevFlags: ui.prev?.flags, changedRegs: ui.changedRegs, quiet: ui.quietBytes, editable, canTravel: assembled && st.steps > 0 && !ui.running });
    const frames = assembled ? session.frames() : [];
    const mtab = root.dataset.mtab;
    const narrow = matchMedia('(max-width: 759px)').matches;
    const visible = (id) => !narrow || mtab === id;
    if (visible('stack')) stack.update({ mem, regs: st.regs, frames, changedBytes: ui.changedBytes, quiet: ui.quietBytes, assembled, lineOf: (a) => ui.addrToLine.get(a) ?? null, isReturnAddr, trapAddr: ui.trapAddr });
    if (ui.expectedFor !== ui.testIndex) {
      ui.expectedFor = ui.testIndex;
      ui.expected = level && ui.testIndex >= 0 && level.tests[ui.testIndex]?.screen ? session.referenceScreen?.(ui.testIndex) ?? null : null;
    }
    const expected = ui.expected;
    if (visible('screen')) screen.update({ mem, expected });
    if (visible('console')) {
      const test = level && ui.testIndex >= 0 ? level.tests[ui.testIndex] : null;
      const output = session.output();
      consoleView.update({
        state: st,
        output,
        outInts: output.filter((o) => o.kind === 0).map((o) => o.value),
        input: test ? { ints: test.in ?? [], text: test.in_text ?? '' } : { ints: ui.typedInts, text: ui.typedText },
        expectedOut: test?.out ?? null,
        focusInput: sandbox,
      });
    }
    if (!light && visible('mem')) {
      if (memTabs.current === 'hex') hexdump.update({ mem, changedBytes: ui.changedBytes, quiet: ui.quietBytes, labels: ui.labels, pc: st.pc, sp: st.regs[9] });
      if (memTabs.current === 'heap') heapmap.update({ shadow: session.shadow(), heap: assembled ? session.heap() : [] });
    }
    if (!sandbox && !light) tests.update({ level, result: ui.result, current: ui.testIndex });
  }

  // ------------------------------------------------------------ start
  renderTask();
  renderHints();
  slider.addEventListener('input', () => {
    const v = Number(slider.value);
    cancelAnimationFrame(ui.sliderRaf);
    ui.sliderRaf = requestAnimationFrame(() => gotoStep(v));
  });
  refresh();

  return {
    node: root,
    focusTarget: root.querySelector('#ws-title'),
    onAction: act,
    destroy() {
      stop();
      clearTimeout(saveTimer);
      progress.saveCode(storeId, playerCode());
      stack.destroy?.();
      session.free();
    },
  };
}
