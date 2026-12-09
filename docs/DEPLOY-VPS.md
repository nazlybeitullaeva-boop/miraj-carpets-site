# Деплой и фоновые задачи на VPS

Сервер владельца: Moscow Server `srv-94638.msk.sh`, тариф VDS-XEON-RU-1, кабинет `https://my.msk.sh/`,
307 ₽/мес, оплачен до 06.01.2027 14:22 МСК. Домен `kilim.site` — REG.RU, до 06.12.2027.

Ниже — безопасный порядок. **Ничего не выполняется автоматически из репозитория**: команды запускает человек
с доступом к серверу.


## 2.0. Один скрипт на все шаги

Все действия ниже собраны в `scripts/deploy-vps.sh` — он останавливается на первой ошибке и не идёт дальше
без успешного бэкапа:

```bash
cd /opt/kilim
sudo -u kilim ./scripts/deploy-vps.sh --dry-run   # сначала посмотреть, что будет сделано
sudo -u kilim ./scripts/deploy-vps.sh             # бэкап → код → npm ci → npm test → миграции → seed → sync → restart → проверка
```

Параметры: `APP_DIR` (по умолчанию `/opt/kilim`), `BRANCH` (`audit/2026-12-09-fixes`), `SERVICE` (`shop`),
`ENV_FILE` (`/etc/kilim.env`), `BACKUP_DIR` (`/var/backups/kilim`). Флаги: `--dry-run`, `--no-seed`.
Откат кода — `git checkout <прежний коммит> && systemctl restart shop`, откат данных — дамп из `BACKUP_DIR`.

## 1. Бэкап перед любыми изменениями (ТЗ §35)

```bash
cd /path/to/kilim
export DATABASE_URL='postgres://…'
node scripts/backup-db.cjs /var/backups/kilim      # pg_dump --format=custom
ls -lh /var/backups/kilim | tail -3                # убедиться, что дамп есть и не пустой
```

Если `pg_dump` не установлен — `apt install postgresql-client`. Без успешного бэкапа дальше не идти.

## 2. Миграции

Все новые таблицы создаются идемпотентно при первом обращении к функциям:

```bash
node -e "require('./lib/db.cjs').db().then(p=>p.query(require('./lib/schema.cjs')).then(()=>console.log('schema ok')))"
```

Таблицы этапа 2: `mirazh_stock_variants`, `mirazh_stock_history`, `mirazh_sync_runs`, `mirazh_restock_subs`,
`mirazh_infra`, `mirazh_infra_payments`, `mirazh_infra_reminders`, `mirazh_ai_thresholds`, `mirazh_notify_buttons`.
Откат: `DROP TABLE` этих таблиц — существующие данные сайта и CRM не затрагиваются, код вернётся к прежнему
поведению (наличие из каталога, подписка как лид).

## 3. Данные владельца и первый склад

```bash
node scripts/seed-infra.cjs          # VPS, домен, StarIMG, AIKeysForYou (даты и суммы — как сообщил владелец)
node scripts/sync-stock-db.cjs       # первая заливка вариантов в PostgreSQL
```

## 4. Переменные окружения (только на сервере, не в git)

| Переменная | Зачем |
|---|---|
| `DATABASE_URL` | PostgreSQL — единый источник правды |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | уведомления владельцу через @carpets_manager_bot |
| `OWNER_TELEGRAM_IDS`, `DEVELOPER_TELEGRAM_IDS` | кто может говорить с ботом как владелец |
| `AI_MONTHLY_TOKENS` | лимит пакета токенов для порогов 30/15/5 % |
| `SITE_URL` | `https://kilim.site` (ссылки в уведомлениях) |

Файл `/etc/kilim.env` с правами `600`, владелец — сервисный пользователь. В логи значения не печатаются.

## 5. Расписание: systemd-таймеры (если cron на сервере вместо GitHub Actions)

`/etc/systemd/system/kilim-stock.service`

```ini
[Unit]
Description=KILIM: синхронизация склада в PostgreSQL
After=network-online.target

[Service]
Type=oneshot
User=kilim
EnvironmentFile=/etc/kilim.env
WorkingDirectory=/opt/kilim
ExecStart=/usr/bin/node scripts/sync-stock-db.cjs
```

`/etc/systemd/system/kilim-stock.timer`

```ini
[Unit]
Description=KILIM: склад каждый день в 06:23 МСК

[Timer]
OnCalendar=*-*-* 06:23:00
Persistent=true

[Install]
WantedBy=timers.target
```

Напоминания о продлении и пороги токенов — те же файлы с `scripts/cron.cjs reminders` / `tokens`,
`OnCalendar=*-*-* 09:07:00` и `*-*-* 18:07:00`.

SLA «заявка без ответа» (`scripts/cron.cjs sla`, порог `SLA_MINUTES`, по умолчанию 15 минут) — запускать часто:

```ini
[Timer]
OnUnitActiveSec=5min
OnBootSec=5min
Persistent=true
```

Одно напоминание на заявку (dedupe в `mirazh_notifications`), покупателю ничего не уходит.

```bash
systemctl daemon-reload
systemctl enable --now kilim-stock.timer kilim-cron.timer
systemctl list-timers 'kilim*'
journalctl -u kilim-stock -n 50 --no-pager     # проверить первый запуск
```

`Persistent=true` — если сервер спал, задача выполнится после включения (напоминания не «потеряются»).

## 6. Проверка после выкладки

1. `systemctl list-timers 'kilim*'` — таймеры активны.
2. `node scripts/sync-stock-db.cjs` вручную — в выводе `{"event":"stock.sync.done",…}`.
3. В CRM → «Инфраструктура»: «Последняя синхронизация склада» и блок «Состояние системы» заполнены.
4. В CRM → «Ожидают поступления»: тестовая подписка с сайта видна в списке.
5. Бот: `/start` у владельца → «когда продлевать сервер» → ответ из `renewals` с датой 06.01.2027.

## 7. Что нельзя делать

- Запускать миграции без бэкапа.
- Хранить токены в репозитории, во фронтенде или в логах.
- Настраивать автосписание за сервер/токены: продление подтверждает владелец кнопкой «Оплачено».
- Массово рассылать покупателям технические и финансовые уведомления: они идут только владельцу.
