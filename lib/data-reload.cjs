'use strict';
// Обновление данных каталога без перезапуска сервиса.
//
// Каталог и прайс подключены через require(), то есть в памяти лежит разобранный объект.
// После добавления новых моделей файл переписан на диске, но работающий процесс продолжал бы
// отдавать старые данные до перезапуска. Поэтому обновляем тот же самый объект на месте:
// все модули, которые держат ссылку на массив каталога, сразу видят новые товары.

const fs = require('node:fs');
const path = require('node:path');

function reloadJson(file) {
  const resolved = require.resolve(path.resolve(file));
  const fresh = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  const cached = require.cache[resolved];
  if (!cached) return fresh;
  const target = cached.exports;
  if (Array.isArray(target) && Array.isArray(fresh)) {
    target.length = 0;
    target.push(...fresh);
    return target;
  }
  if (target && fresh && typeof target === 'object' && typeof fresh === 'object') {
    for (const k of Object.keys(target)) delete target[k];
    Object.assign(target, fresh);
    return target;
  }
  cached.exports = fresh;
  return fresh;
}

module.exports = { reloadJson };
