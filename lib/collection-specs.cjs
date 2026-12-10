'use strict';
// Characteristics of collections: the owner's file (data/collections.json) plus what Kemal confirmed
// in Telegram (mirazh_settings → collection-specs). One shape everywhere: {source, collections}.
const base = require('../data/collections.json');
const KEY = 'collection-specs';
const clean = v => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

async function saved(p) {
  if (!p || typeof p.query !== 'function') return {};
  try { return (await p.query('SELECT value FROM mirazh_settings WHERE key=$1', [KEY])).rows[0]?.value || {}; } catch { return {}; }
}
// Same collection may be written as «VIERE» or «Viere»: merge by the price list's key, keep the file's spelling.
function merge(overrides) {
  const collections = { ...(base.collections || {}) };
  for (const [name, row] of Object.entries(overrides || {})) {
    if (!row || typeof row !== 'object') continue;
    const key = Object.keys(collections).find(k => k.trim().toUpperCase() === String(name).trim().toUpperCase()) || String(name).trim().toUpperCase();
    collections[key] = { ...(collections[key] || {}), ...row };
  }
  return { source: base.source, collections };
}
async function all(p) { return merge(await saved(p)); }
// Adds/updates only the given fields of one collection: other collections are never touched.
async function save(c, collection, specs, user) {
  const name = clean(collection).toUpperCase();
  if (!name) throw Object.assign(new Error('Укажите коллекцию'), { status: 400 });
  const current = { ...(await saved(c)) };
  const patch = {};
  for (const [k, v] of Object.entries(specs || {})) { const value = clean(v); if (value && ['pile', 'density', 'material', 'purpose', 'production', 'design', 'pileType', 'base', 'fringe', 'model'].includes(k)) patch[k] = value; }
  current[name] = { ...(current[name] || {}), ...patch };
  await c.query("INSERT INTO mirazh_settings(key,value,updated_by) VALUES($1,$2,$3) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()", [KEY, JSON.stringify(current), user?.id || 'telegram']);
  return current[name];
}
module.exports = { all, merge, save, KEY };
