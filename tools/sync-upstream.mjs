// Keeps the Russian PortWatch VI in step with the original site.
//
//   node tools/sync-upstream.mjs [--dry-run]
//
// What it does, every run:
//   1. Downloads the upstream data/tracker.json and data/pinned.json from the original repository.
//   2. Turns every English string into Russian using tools/i18n-memory.json (a translation memory
//      keyed by the exact English text), so text that was translated once stays translated for free.
//   3. Strings the memory doesn't know are left in English and listed in data/i18n-pending.json,
//      so they can be translated later and added to the memory without touching anything else.
//   4. Rebuilds the news article pages, the news archive, the RSS feed and the sitemap.
//
// The site itself reads data/tracker.json with a cache-busting parameter every minute, so an open
// browser tab picks up the new data on its next refresh, with no rebuild step on the reader's side.
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const RAW = 'https://raw.githubusercontent.com/4lwayz/portwatch-vi/main';
const MEMORY_FILE = 'tools/i18n-memory.json';
const PENDING_FILE = 'data/i18n-pending.json';
const STATUS_FILE = 'data/i18n-status.json';

const dryRun = process.argv.includes('--dry-run');
const CYRILLIC = /[А-Яа-яЁё]/;
const PROSE = /[A-Za-zА-Яа-яЁё]{2,}/;
// Short identifiers, dates, versions, repo names and technical tokens are left exactly as they are.
const SKIP = /^(?:https?:\/\/\S+|[\w.-]+\/[\w.-]+|[\w.-]+\.(?:js|mjs|json|png|jpg|jpeg|gif|webp|svg|html|md|exe)|v?\d+(?:\.\d+)*|\d{4}-\d{2}-\d{2}T[\d:.]+Z?|[A-Z]{2,5}(?:-[A-Z]{2,5})?)$/;
// Keys whose values are identifiers, proper names, dates or fixed enumerations: never translated, so
// they never land in the "waiting for a translation" queue either.
const NO_TRANSLATE = new Set([
  'id', 'repo', 'name', 'branch', 'tier', 'assessedBy', 'verification', 'readmeSha', 'status',
  'language', 'defaultBranch', 'sources', 'links', 'date', 'via', 'outlet', 'gpu', 'basedOn', 'avatar',
  'leaderId', 'furthest', 'stability', 'category', 'by', 'path', 'url', 'seenAt', 'pushedAt',
  'foundAt', 'createdAt', 'updatedAt', 'publishedAt', 'readmeChangedAt', 'missingStatus', 'members',
  'pattern', 'language', 'substance', 'milestone', 'proof', 'credit', 'file', 'short', 'code',
  'signals', 'queries', 'subreddits', 'hn', 'watchNames', 'x', 'tracked', 'heroImage',
  'substanceScore', 'score', 'fps',
]);
// Whole subtrees that are never shown as prose: the scout's search settings and the ignored-repo log.
const NO_TRANSLATE_TREE = new Set(['scout', 'ignored']);

async function getJson(path, tries = 4) {
  let lastErr;
  for (let i = 1; i <= tries; i += 1) {
    try {
      const res = await fetch(`${RAW}/${path}`, { cache: 'no-store', signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (i < tries) await new Promise((r) => setTimeout(r, i * 4000));
    }
  }
  throw lastErr;
}

// The scout writes "Scout spotted owner/repo (possible effort, substance 88)." — a fixed shape, so it
// is translated by pattern instead of being queued as unknown prose.
function translateChange(text) {
  return String(text)
    .replace(/^Scout spotted (.+) \(possible effort, substance (\d+)\)\.$/, 'Скаут обнаружил $1 (возможный проект, содержательность $2).')
    .replace(/^Scout spotted (.+) \(tool, substance (\d+)\)\.$/, 'Скаут обнаружил $1 (инструмент, содержательность $2).')
    .replace(/^Scout spotted (.+) \(substance (\d+)\)\.$/, 'Скаут обнаружил $1 (содержательность $2).')
    .replace(/^(.+) is no longer reachable on GitHub \(HTTP (\d+)\)\.$/, '$1 больше недоступен на GitHub (HTTP $2).')
    .replace(/^(.+) is back on GitHub\.$/, '$1 снова доступен на GitHub.')
    .replace(/^(.+) is now unreachable\.$/, '$1 теперь недоступен.');
}

const memory = JSON.parse(await readFile(MEMORY_FILE, 'utf8'));
const pending = new Map();
let translatedCount = 0;
let keptCount = 0;
let autoCount = 0;

const autoTranslate = process.argv.includes('--auto') || process.env.AUTO_TRANSLATE === '1';

// Free machine translation, no API key: Google's public endpoint first, MyMemory as a backup.
// Used for strings the memory doesn't know yet, so new upstream text still appears in Russian.
async function freeTranslate(text) {
  const attempts = [
    async () => {
      const res = await fetch('https://translate.googleapis.com/translate_a/single', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: new URLSearchParams({ client: 'gtx', sl: 'en', tl: 'ru', dt: 't', q: text }),
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`google HTTP ${res.status}`);
      const json = await res.json();
      const out = (json?.[0] || []).map((part) => part?.[0] || '').join('').trim();
      if (!out) throw new Error('google: empty');
      return out;
    },
    async () => {
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 500))}&langpair=en|ru`;
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`mymemory HTTP ${res.status}`);
      const json = await res.json();
      const out = String(json?.responseData?.translatedText || '').trim();
      if (!out || /^MYMEMORY WARNING/i.test(out)) throw new Error('mymemory: empty');
      return out;
    },
  ];
  for (const attempt of attempts) {
    try { return await attempt(); } catch { /* next provider */ }
  }
  return null;
}

// Every string the memory can't translate yet, keyed the same way the rebuild uses.
function collectUnknown(node, keyPath = '', keyName = '', into = new Set()) {
  if (typeof node === 'string') {
    if (NO_TRANSLATE.has(keyName)) return into;
    if (keyName === 'kind' && !/^tools\[/.test(keyPath)) return into;
    if (/(^|\.)changes\[\d+\]\.text$/.test(keyPath) && translateChange(node) !== node) return into;
    if (!node.trim() || CYRILLIC.test(node) || SKIP.test(node.trim()) || !PROSE.test(node)) return into;
    if (!memory[node]) into.add(node);
    return into;
  }
  if (Array.isArray(node)) { node.forEach((v) => collectUnknown(v, keyPath, keyName, into)); return into; }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (NO_TRANSLATE_TREE.has(k) && !keyPath) continue;
      collectUnknown(v, keyPath ? `${keyPath}.${k}` : k, k, into);
    }
  }
  return into;
}

async function autoTranslateAll(strings) {
  const list = [...strings].filter((s) => s.length >= 4 && s.length <= 4000);
  let done = 0;
  for (let i = 0; i < list.length; i += 4) {
    const batch = list.slice(i, i + 4);
    const results = await Promise.all(batch.map((s) => freeTranslate(s)));
    results.forEach((ru, n) => {
      if (ru && CYRILLIC.test(ru)) { memory[batch[n]] = ru; autoCount += 1; }
    });
    done += batch.length;
    if (done % 40 === 0) console.log(`  translated ${done}/${list.length}…`);
  }
}

function tr(value) {
  if (typeof value !== 'string') return value;
  const s = value;
  if (!s.trim() || CYRILLIC.test(s) || SKIP.test(s.trim()) || !PROSE.test(s)) return s;
  const hit = memory[s];
  if (hit) { translatedCount += 1; return hit; }
  keptCount += 1;
  if (s.length > 3) pending.set(s, (pending.get(s) || 0) + 1);
  return s;
}

function translateDeep(node, keyPath = '', keyName = '') {
  if (typeof node === 'string') {
    if (NO_TRANSLATE.has(keyName)) return node;
    // `kind` is prose only for toolkit entries ("Archive explorer"); for candidates it's "effort".
    if (keyName === 'kind' && !/^tools\[/.test(keyPath)) return node;
    // Change-feed lines and a few templated fields go through the pattern translator first.
    if (/(^|\.)changes\[\d+\]\.text$/.test(keyPath)) {
      const out = translateChange(node);
      if (out !== node) { translatedCount += 1; return out; }
    }
    return tr(node);
  }
  if (Array.isArray(node)) return node.map((v, i) => translateDeep(v, `${keyPath}[${i}]`, keyName));
  if (node && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (NO_TRANSLATE_TREE.has(k) && !keyPath) { out[k] = v; continue; }
      out[k] = translateDeep(v, keyPath ? `${keyPath}.${k}` : k, k);
    }
    return out;
  }
  return node;
}

const startedAt = new Date().toISOString();
const upstreamTracker = await getJson('data/tracker.json');
const upstreamPinned = await getJson('data/pinned.json').catch(() => null);

// Fast path for the every-5-minutes schedule: if the original hasn't touched its data since the last
// run, stop here in a second instead of translating and rebuilding the whole site.
const force = process.argv.includes('--force');
if (!force && !dryRun) {
  let localTracker = null;
  let localPinned = null;
  try { localTracker = JSON.parse(await readFile('data/tracker.json', 'utf8')); } catch { /* first run */ }
  try { localPinned = JSON.parse(await readFile('data/pinned.json', 'utf8')); } catch { /* none yet */ }
  const sameTracker = localTracker && localTracker.updated === upstreamTracker.updated;
  const samePinned = !upstreamPinned || (localPinned && localPinned.updated === upstreamPinned.updated);
  if (sameTracker && samePinned) {
    console.log(JSON.stringify({ unchanged: true, upstreamUpdated: upstreamTracker.updated }, null, 2));
    process.exit(0);
  }
}

if (autoTranslate) {
  const unknown = collectUnknown(upstreamTracker);
  if (upstreamPinned) collectUnknown(upstreamPinned, '', '', unknown);
  if (unknown.size) {
    console.log(`Auto-translating ${unknown.size} new strings…`);
    await autoTranslateAll(unknown);
    if (!dryRun) await writeFile(MEMORY_FILE, JSON.stringify(memory, null, 1), 'utf8');
  }
}

const tracker = translateDeep(upstreamTracker);
const pinned = upstreamPinned ? translateDeep(upstreamPinned) : null;

if (!dryRun) {
  await writeFile('data/tracker.json', JSON.stringify(tracker, null, 2), 'utf8');
  if (pinned) await writeFile('data/pinned.json', JSON.stringify(pinned, null, 2), 'utf8');
  // Merge the new unknowns into the pending queue, newest first, so nothing is lost between runs.
  // Entries translated since (added to the memory by hand) drop out on the next run.
  let queue = [];
  try { queue = JSON.parse(await readFile(PENDING_FILE, 'utf8')); } catch { /* first run */ }
  queue = queue.filter((q) => q?.en && !memory[q.en]);
  const known = new Set(queue.map((q) => q.en));
  for (const [en, count] of pending) {
    if (!known.has(en)) queue.unshift({ en, count, seenAt: startedAt.slice(0, 10) });
  }
  await writeFile(PENDING_FILE, JSON.stringify(queue.slice(0, 3000), null, 2), 'utf8');

  await writeFile(STATUS_FILE, JSON.stringify({
    lastSync: startedAt,
    upstreamUpdated: upstreamTracker.updated || null,
    stringsTranslated: translatedCount,
    stringsLeftInEnglish: keptCount,
    autoTranslated: autoCount,
    pendingTotal: queue.length,
    pendingThisRun: pending.size,
  }, null, 2), 'utf8');

  // Article pages, the archive, the RSS feed and the sitemap come from the same data.
  execFileSync(process.execPath, ['scripts/build-site.mjs', '.'], { stdio: 'inherit' });
}

console.log(JSON.stringify({
  dryRun,
  upstreamUpdated: upstreamTracker.updated,
  efforts: (tracker.efforts || []).length,
  news: (tracker.news || []).length,
  stringsTranslated: translatedCount,
  stringsLeftInEnglish: keptCount,
  autoTranslated: autoCount,
  pendingThisRun: pending.size,
}, null, 2));
