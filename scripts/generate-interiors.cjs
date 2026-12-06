#!/usr/bin/env node
'use strict';
// Resumable, cached, budget-capped batch generator for 5 distinct interior photos per carpet.
// Usage: node --env-file=/opt/kilim/.env scripts/generate-interiors.cjs --limit=50 [--only-low-photos] [--dry-run]
const { db } = require('../lib/db.cjs');
const interiors = require('../lib/interiors.cjs');
const catalog = require('../data/catalog.json');

const args = process.argv.slice(2);
const numArg = (name, def) => {
  const m = args.find(a => a.startsWith(`--${name}=`));
  const v = m ? Number.parseInt(m.split('=')[1], 10) : def;
  return Number.isFinite(v) && v >= 0 ? v : def;
};
const limit = numArg('limit', 50);
const onlyLow = args.includes('--only-low-photos');
const dryRun = args.includes('--dry-run');

(async () => {
  if (!dryRun && !interiors.configured()) {
    console.error('Image generation API is not configured. Set a direct Google AI Studio GEMINI_API_KEY (AIza...) or AI_GATEWAY_API_KEY.');
    process.exit(2);
  }
  const pool = await db();
  const existingRows = (await pool.query('SELECT product_id, label FROM mirazh_photos')).rows;
  const haveById = new Map();
  for (const r of existingRows) {
    if (!haveById.has(r.product_id)) haveById.set(r.product_id, new Set());
    haveById.get(r.product_id).add(r.label);
  }

  // Prioritize carpets with <3 total photos first, then those missing any of 5 interior scenes.
  const queue = [];
  for (const p of catalog) {
    const have = haveById.get(p.id) || new Set();
    const realOrig = (p.photos || []).filter(x => x && x.src && !x.src.startsWith('/assets/')).length;
    const totalNow = realOrig + have.size;
    if (onlyLow && totalNow >= 3) continue;
    const missingRooms = interiors.roomsFor(p).filter(room => !have.has(interiors.ROOMS[room].label));
    if (missingRooms.length) queue.push({ p, totalNow, missingRooms });
  }
  queue.sort((a, b) => a.totalNow - b.totalNow);

  console.log(`Candidates needing interiors: ${queue.length} carpets | budget cap: ${limit} images | dryRun=${dryRun}`);
  if (dryRun) {
    const totalNeeded = queue.reduce((s, q) => s + q.missingRooms.length, 0);
    console.log(`Total missing interior images across queue: ${totalNeeded}`);
    process.exit(0);
  }

  const user = { id: 'batch-interiors', username: 'batch', role: 'owner' };
  let generated = 0, failed = 0;
  for (const item of queue) {
    for (const room of item.missingRooms) {
      if (generated >= limit) break;
      try {
        await interiors.generate(pool, user, { productId: item.p.id, room });
        generated++;
        console.log(`[${generated}/${limit}] OK ${item.p.id} -> ${room}`);
      } catch (e) {
        failed++;
        console.error(`[ERR] ${item.p.id} -> ${room}: ${e.message}`);
        if (e.status === 402 || e.status === 403 || e.status === 409) {
          console.error('Stopping batch due to API quota/config error.');
          process.exit(1);
        }
      }
    }
    if (generated >= limit) break;
  }
  console.log(`DONE generated=${generated} failed=${failed}`);
  process.exit(0);
})().catch(e => { console.error(e.message); process.exit(1); });
