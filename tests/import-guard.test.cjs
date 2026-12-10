// Safety rails of the daily supplier import: credentials and the per-supplier drop guard.
// The guard lives in Python (it runs inside the import), so the test calls it with python3;
// no network, no supplier, no third-party Python packages.
const test = require('node:test'), assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path'), fs = require('node:fs');
const root = path.join(__dirname, '..');

function py(code, input) {
  return execFileSync('python3', ['-c', code], {
    cwd: root, input: JSON.stringify(input || {}), encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: path.join(root, 'scripts'), PYTHONDONTWRITEBYTECODE: '1' }
  });
}

test('import guard: missing supplier secrets stop the run with a plain message, never a password prompt', () => {
  const out = py(`
import json, sys
from import_guard import credentials, require_credentials, ImportSetupError
first = credentials({})
assert first == ('', ''), first
try:
    require_credentials({})
except ImportSetupError as exc:
    print(json.dumps({'error': str(exc)}))
else:
    raise SystemExit('expected ImportSetupError')
`);
  const { error } = JSON.parse(out);
  assert.match(error, /SUPPLIER_LOGIN/); assert.match(error, /SUPPLIER_PASSWORD/);
  assert.match(error, /Каталог не изменён/, 'the owner is told that nothing was touched');
  assert.doesNotMatch(error, /Traceback|input\(/, 'no technical noise, no prompt');
  // The script itself refuses to wait for input when stdin is not a terminal.
  const src = fs.readFileSync(path.join(root, 'scripts/import_suppliers.py'), 'utf8');
  assert.match(src, /sys\.stdin\.isatty\(\)/, 'interactive typing stays possible for a human');
  assert.match(src, /::error::Не заданы секреты поставщика/, 'the scheduled run fails with an annotation');
  assert.match(src, /sys\.exit\(2\)/);
});

test('import guard: a supplier that suddenly returns a fraction of its catalogue stops the import', () => {
  const out = py(`
import json
from import_guard import check_supplier_drops, ImportDropError, supplier_counts
previous = [{'id': f'a{i}', 'supplier': 'kovry-opt.ru'} for i in range(100)]
all_fresh = [{'id': f'a{i}', 'supplier': 'kovry-opt.ru'} for i in range(100)]
fresh = all_fresh[:10]
result = {}
try:
    check_supplier_drops(previous, fresh, ['kovry-opt.ru'])
except ImportDropError as exc:
    result['error'] = str(exc)
# 60% exactly is allowed (the business threshold is "less than 60%"), 59% is not.
check_supplier_drops(previous, all_fresh[:60], ['kovry-opt.ru'])
try:
    check_supplier_drops(previous, all_fresh[:59], ['kovry-opt.ru'])
except ImportDropError:
    result['below'] = True
# An empty scrape is always an error, even for a supplier that was never in the catalog.
try:
    check_supplier_drops([], [], ['carpet.msk.ru'])
except ImportDropError:
    result['empty_new'] = True
# A healthy run passes; suppliers that were not scraped are simply absent from imported_hosts.
check_supplier_drops(previous, all_fresh, ['kovry-opt.ru'])
# Small catalogues may change size freely.
check_supplier_drops([{'id': 'x', 'supplier': 'carpet.msk.ru'}], [{'id': 'y', 'supplier': 'carpet.msk.ru'}], ['carpet.msk.ru'])
result['counts'] = supplier_counts(previous)
print(json.dumps(result))
`);
  const r = JSON.parse(out);
  assert.match(r.error, /kovry-opt\.ru: получено 10 из 100/);
  assert.match(r.error, /Порог безопасности — 60%/);
  assert.match(r.error, /Каталог не изменён/);
  assert.equal(r.below, true, '59 of 100 is below the threshold');
  assert.equal(r.empty_new, true, 'an empty page from a scraped supplier is an error');
  assert.equal(r.counts['kovry-opt.ru'], 100);
});

test('daily sync workflow: secrets are checked first, and a failure reaches the owner in plain words', () => {
  const wf = fs.readFileSync(path.join(root, '.github/workflows/sync-stock.yml'), 'utf8');
  const checkAt = wf.indexOf('name: Check supplier secrets'), importAt = wf.indexOf('name: Import catalog from supplier');
  assert.ok(checkAt > 0 && importAt > checkAt, 'the secret check runs before the import');
  assert.match(wf, /::error::Не заданы секреты/, 'the run explains what is missing');
  assert.match(wf, /if: failure\(\)/, 'failures are reported');
  assert.match(wf, /Не удалось обновить наличие у поставщика/, 'the owner message is short and plain');
  assert.doesNotMatch(wf, /Traceback|SUPPLIER_PASSWORD=/, 'no secrets or stack traces in the message text');
  assert.match(wf, /cron: '0 1 \* \* \*'/, 'the 04:00 MSK schedule is preserved');
});

test('storefront: counters show only carpets that can actually be rendered; no dead interior manifest is fetched', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /const shown = PRODUCTS\.filter\(hasRealPhoto\)/, 'pick counters use renderable products');
  assert.match(html, /shown\.length : shown\.filter\(p => hasPick\(p, k\)\)\.length/, 'the «Все ковры» counter matches the catalogue');
  assert.match(html, /PRODUCTS\.filter\(p => hasRealPhoto\(p\) && \(p\.rooms \|\| \[\]\)\.includes\(room\)\)/, 'room tiles count renderable products only');
  assert.doesNotMatch(html, /assets\/interiors\/manifest\.json/, 'a manifest nobody generates is no longer requested on every page load');
  assert.match(html, /interiorPhotos=dedup\(inside\)\.slice\(0,1\)/, 'exactly one interior per carpet');
  assert.match(html, /\/интерьер\/i\.test\(ph\.label/, 'interiors come only from the owner photo store (generated one by one)');
});
