#!/usr/bin/env node
'use strict';
// CLI для ручного запуска задач KILIM AI SEO ENGINE и резервного копирования статей на VPS.
// Примеры:
//   node --env-file=/etc/kilim.env scripts/seo-cli.cjs status
//   node --env-file=/etc/kilim.env scripts/seo-cli.cjs run analytics
//   node --env-file=/etc/kilim.env scripts/seo-cli.cjs run competitors
//   node --env-file=/etc/kilim.env scripts/seo-cli.cjs run article
//   node --env-file=/etc/kilim.env scripts/seo-cli.cjs run improve
//   node --env-file=/etc/kilim.env scripts/seo-cli.cjs report
//   node --env-file=/etc/kilim.env scripts/seo-cli.cjs backup [dir]
const fs = require('node:fs');
const path = require('node:path');
const db = require('../lib/db.cjs');
const seoAgent = require('../lib/seo-agent.cjs');
const journal = require('../lib/journal.cjs');
const { effectivePricing } = require('../api/catalog.js');

async function main() {
  const [cmd = 'status', arg = ''] = process.argv.slice(2);
  const p = await db.db();
  await journal.ensureSeeded(p);
  const ctx = { effectivePricing, env: process.env, fetchImpl: globalThis.fetch };

  if (cmd === 'status') {
    console.log(await seoAgent.handleOwnerCommand(p, '/seo status', ctx));
  } else if (cmd === 'run' && arg) {
    const res = await seoAgent.executeTask(p, arg, {}, ctx);
    console.log(JSON.stringify(res, null, 2));
  } else if (cmd === 'report') {
    const res = await seoAgent.sendWeeklyReport(p, ctx);
    console.log(res.text);
  } else if (cmd === 'backup') {
    const dir = path.resolve(arg || path.join(__dirname, '..', 'backups'));
    fs.mkdirSync(dir, { recursive: true });
    const articles = await journal.all(p, { includeDrafts: true });
    const file = path.join(dir, `journal-backup-${new Date().toISOString().slice(0, 10)}.json`);
    fs.writeFileSync(file, JSON.stringify(articles, null, 2), 'utf8');
    console.log(`Сохранено ${articles.length} статей в ${file}`);
  } else {
    console.error('Использование: seo-cli.cjs <status | run <analytics|competitors|article|improve|weekly-report> | report | backup [dir]>');
    process.exitCode = 1;
  }
  await p.end();
}

main().catch(e => { console.error(e); process.exit(1); });
