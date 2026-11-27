// Builds tools/i18n-memory.json: an English → Russian translation memory, by diffing the original
// (English) tracker.json from git HEAD against the translated one on disk. Every translated string is
// remembered, so a later sync can translate unchanged text for free and only flag what's new.
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';

const original = JSON.parse(execFileSync('git', ['show', 'HEAD:data/tracker.json'], { maxBuffer: 1 << 28 }).toString('utf8'));
const translated = JSON.parse(await readFile('data/tracker.json', 'utf8'));
const pinnedEn = JSON.parse(execFileSync('git', ['show', 'HEAD:data/pinned.json'], { maxBuffer: 1 << 28 }).toString('utf8'));
const pinnedRu = JSON.parse(await readFile('data/pinned.json', 'utf8'));

const memory = {};
const CYRILLIC = /[А-Яа-яЁё]/;
const PROSE = /[A-Za-zА-Яа-яЁё]{2,}/;

function walk(en, ru, path = '') {
  if (typeof en === 'string' && typeof ru === 'string') {
    if (en !== ru && CYRILLIC.test(ru) && PROSE.test(en) && en.length > 2) memory[en] = ru;
    return;
  }
  if (Array.isArray(en) && Array.isArray(ru) && en.length === ru.length) {
    en.forEach((v, i) => walk(v, ru[i], `${path}[${i}]`));
    return;
  }
  if (en && ru && typeof en === 'object' && typeof ru === 'object') {
    for (const k of Object.keys(en)) if (k in ru) walk(en[k], ru[k], `${path}.${k}`);
  }
}

walk(original, translated);
walk(pinnedEn, pinnedRu);
await writeFile('tools/i18n-memory.json', JSON.stringify(memory, null, 1), 'utf8');
console.log(`Translation memory: ${Object.keys(memory).length} strings.`);
