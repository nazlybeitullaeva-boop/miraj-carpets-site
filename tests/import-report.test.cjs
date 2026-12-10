'use strict';
// The daily supplier import describes collections by the supplier's own property and never stores prices.
const test = require('node:test'), assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path');
const root = path.join(__dirname, '..');

function python(code) {
  try {
    return execFileSync('python3', ['-c', `import sys,json;sys.path.insert(0,${JSON.stringify(path.join(root, 'scripts'))});import import_report as r;${code}`], { encoding: 'utf8' });
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

test('new collections are compared with the previous catalog, collection comes from the supplier property', t => {
  const out = python(`
prev=[{"collection":"OLD","name":"OLD 1"}]
now=[{"collection":"OLD","name":"OLD 2"},{"collection":"FRESH","name":"OLD LOOKALIKE FRESH","photos":[{"src":"x"}]},{"collection":"","name":"FRESH GUESS"}]
stats,unassigned=r.collection_stats(now)
print(json.dumps({"new":r.new_collections(prev,now),"stats":stats,"unassigned":unassigned}))
`);
  if (out === null) return t.skip('python3 is not installed');
  const data = JSON.parse(out);
  assert.deepEqual(data.new, [{ name: 'FRESH', models: 1, photos: 1 }], 'only the genuinely new collection; a name is never used');
  assert.deepEqual(data.stats, { OLD: { models: 1, photos: 0 }, FRESH: { models: 1, photos: 1 } });
  assert.equal(data.unassigned, 1, 'a product without the supplier property stays unassigned');
});

test('the importer takes the collection from the supplier and writes no prices into the report', () => {
  const src = fs.readFileSync(path.join(root, 'scripts/import_suppliers.py'), 'utf8');
  assert.match(src, /pr\.get\('KOLLEKTSIYA'/, 'collection = the supplier property');
  assert.doesNotMatch(src, /['"]name['"]\s*\]?\s*\.split\(/, 'the name never decides the collection');
  assert.match(src, /newCollections/, 'the report carries the new collections');
  const report = JSON.parse(fs.readFileSync(path.join(root, 'data/import-report.json'), 'utf8'));
  assert.equal(report.pricesIncluded, false, 'no supplier or purchase prices in the report');
  const keys = [];
  (function walk(value) { if (Array.isArray(value)) value.forEach(walk); else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { keys.push(k); walk(v); } })(report);
  assert.deepEqual(keys.filter(k => /price|цен/i.test(k) && k !== 'pricesIncluded'), [], 'the report has no price fields at all');
  assert.doesNotMatch(JSON.stringify(report), /₽|закуп/i, 'no money in the report');
});
