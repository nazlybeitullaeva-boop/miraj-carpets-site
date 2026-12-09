#!/usr/bin/env node
'use strict';
// Бэкап перед изменениями БД (ТЗ §35). Ничего не меняет: только сохраняет дамп и печатает путь.
//
// Запуск: node scripts/backup-db.cjs [папка]
// Требует pg_dump (локально или в образе, где крутится cron). Если pg_dump нет — честно сообщаем и выходим
// с кодом 1: молча «сделать вид, что бэкап есть» нельзя.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const dir = process.argv[2] || process.env.BACKUP_DIR || path.join(process.cwd(), 'backups');
const url = process.env.DATABASE_URL;
if (!url) { console.error(JSON.stringify({ event: 'backup.skipped', reason: 'no-database-url' })); process.exit(1); }
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const file = path.join(dir, `kilim-${stamp}.dump`);
try {
  execFileSync('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--file', file, url], { stdio: ['ignore', 'ignore', 'pipe'] });
  const size = fs.statSync(file).size;
  console.log(JSON.stringify({ event: 'backup.done', file, size }));
} catch (e) {
  const msg = String((e && (e.stderr ? e.stderr.toString() : e.message)) || e).slice(0, 300);
  console.error(JSON.stringify({ event: 'backup.failed', reason: /ENOENT/.test(msg) ? 'pg_dump-not-installed' : msg }));
  process.exit(1);
}
