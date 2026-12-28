import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import de from '../../web/js/texts/de.js';
import en from '../../web/js/texts/en.js';
import { placeholders } from '../../web/js/i18n.js';

test('every lint.* key of the core has both texts with its arguments', () => {
  const rust = readFileSync(fileURLToPath(new URL('../../crates/core/src/diag.rs', import.meta.url)), 'utf8');
  const list = rust.slice(rust.indexOf('pub const ALL_KEYS'), rust.indexOf('];', rust.indexOf('pub const ALL_KEYS')));
  const keys = [...list.matchAll(/\("(lint\.[a-z_]+)", &\[([^\]]*)\]\)/g)];
  assert.equal(keys.length, 4);
  for (const [, key, args] of keys) {
    // An optional argument (name?) may be missing, so the text must not depend on it.
    const names = [...args.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).sort();
    for (const [lang, texts] of Object.entries({ de, en })) {
      assert.ok(key in texts, `${key} (${lang})`);
      assert.deepEqual([...placeholders(texts[key])].sort(), names, `${key} (${lang})`);
    }
  }
  assert.deepEqual(Object.keys(de).filter((k) => k.startsWith('lint.')).sort(), keys.map((m) => m[1]).sort());
});
