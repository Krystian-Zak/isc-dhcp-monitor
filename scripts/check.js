import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const root = new URL('../', import.meta.url);
const sourceFiles = ['src', 'public', 'test', 'scripts'].flatMap(folder =>
  readdirSync(new URL(folder + '/', root), { recursive: true })
    .filter(file => file.endsWith('.js')).map(file => join(folder, file)));
for (const file of sourceFiles) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  assert.equal(result.status, 0, 'Invalid JavaScript: ' + file);
}
const path = new URL('public/locales/', root);
const read = file => JSON.parse(readFileSync(new URL(file, path), 'utf8'));
const base = read('en-US.json');
const placeholders = value => [...new Set([...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]))].sort();
let packs = 0;
for (const file of readdirSync(path).filter(file => file.endsWith('.json'))) {
  const code = file.slice(0, -5);
  assert.match(code, /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/);
  assert.ok(Intl.DateTimeFormat.supportedLocalesOf(code).length, 'Unsupported locale: ' + code);
  const locale = read(file);
  assert.deepEqual(Object.keys(locale).sort(), Object.keys(base).sort(), 'Locale keys: ' + code);
  for (const [key, entry] of Object.entries(locale)) {
    const original = base[key];
    if (typeof original === 'string') {
      assert.ok(typeof entry === 'string' && entry.trim(), code + ': ' + key);
      assert.deepEqual(placeholders(entry), placeholders(original), code + ': ' + key);
    } else {
      const categories = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
      assert.deepEqual(Object.keys(entry).sort(), categories.sort(), code + ': ' + key);
      for (const text of Object.values(entry)) {
        assert.ok(typeof text === 'string' && text.trim(), code + ': ' + key);
        assert.deepEqual(placeholders(text), placeholders(original.other), code + ': ' + key);
      }
    }
  }
  packs++;
}
for (const file of ['public/app.js', 'public/client.js', 'public/views.js']) {
  const text = readFileSync(new URL(file, root), 'utf8');
  for (const match of text.matchAll(/\b(?:t|panel|field|fieldSelect|actionLink)\('([A-Za-z_][\w-]*)'(?!\s*\+)/g)) {
    assert.ok(Object.hasOwn(base, match[1]), file + ': unknown translation ' + match[1]);
  }
}
console.log('Syntax checked in ' + sourceFiles.length + ' files. Locale keys, placeholders and plurals verified for ' + packs + ' packs.');
