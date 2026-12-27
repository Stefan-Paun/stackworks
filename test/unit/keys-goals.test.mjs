// Keys of the run goals: O = step over, U = step out, G = run to line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionForKey, SHORTCUTS } from '../../web/js/keys.js';
import de from '../../web/js/texts/de.js';
import en from '../../web/js/texts/en.js';

const GOAL_KEYS = [['o', 'stepOver'], ['u', 'stepOut'], ['g', 'runToLine']];

test('O, U and G act outside text fields, in either case', () => {
  for (const [key, action] of GOAL_KEYS) {
    assert.equal(actionForKey({ key }), action);
    assert.equal(actionForKey({ key: key.toUpperCase() }), action);
    assert.equal(actionForKey({ key: key.toUpperCase(), shiftKey: true }), action);
  }
});

test('O, U and G rest while typing and never take a Ctrl/⌘/Alt combination', () => {
  for (const [key] of GOAL_KEYS) {
    assert.equal(actionForKey({ key }, { typing: true }), null, key);
    // Ctrl+O opens a file, Ctrl+U shows the page source, Ctrl+G finds the next match.
    for (const typing of [false, true]) {
      assert.equal(actionForKey({ key, ctrlKey: true }, { typing }), null, key);
      assert.equal(actionForKey({ key, metaKey: true }, { typing }), null, key);
      assert.equal(actionForKey({ key, altKey: true }, { typing }), null, key);
    }
  }
});

test('the shortcut table lists the new keys once, with a help text in both languages', () => {
  for (const [key, action] of GOAL_KEYS) {
    assert.deepEqual(SHORTCUTS.filter((s) => s.key === key), [{ key, action }]);
    assert.equal(SHORTCUTS.filter((s) => s.action === action).length, 1);
    for (const texts of [de, en]) assert.equal(typeof texts[`help.${action}`], 'string', `help.${action}`);
  }
  assert.equal(new Set(SHORTCUTS.map((s) => s.key)).size, SHORTCUTS.length);
});
