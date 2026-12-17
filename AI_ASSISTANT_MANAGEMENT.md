# Kilim — консультации покупателей

Только серверная `AI_ASSISTANT_ENABLED=true` включает чат. `false`, отсутствие переменной и все остальные значения отключают его, даже если осталась `CUSTOMER_ASSISTANT=1`. Это заменяет старые инструкции про CUSTOMER_ASSISTANT. Секреты моделей и Telegram не менять. Витрина получает только результат в contacts.assistantEnabled, не настройку для записи. После смены версии обновить страницу.

## Управление

В терминале администратора из чистой папки актуальной production-версии, привязанной к проекту Vercel `uzor-doma` (проверить `.vercel/project.json`), с авторизованным CLI:

```sh
# Отключение
printf %s false | vercel env add AI_ASSISTANT_ENABLED production --force && vercel --prod
```
```sh
# Включение только по решению владельца
printf %s true | vercel env add AI_ASSISTANT_ENABLED production --force && vercel --prod
```

Переменная сохраняется в production; изменения действуют с нового деплоя. Для первого отключения достаточно деплоя без переменной. Не выкатывать устаревшую копию. Для отдельного Node-сервера установить то же значение в постоянном окружении сервиса и перезапустить все экземпляры, включая worker. Пример запуска в foreground вместо старого процесса с уже настроенными остальными переменными:

```sh
AI_ASSISTANT_ENABLED=false node scripts/serve.cjs
# или
AI_ASSISTANT_ENABLED=true node scripts/serve.cjs
```

Перед включением проверить сохранённые задания mirazh_ai_delay_queue: очередь приостановлена, не очищена; старые задания могут возобновиться. Обычный Telegram и Business молчат для покупателей, команды владельца и уведомления сохранены. Чатовые сценарии с фото недоступны вместе с чатом; отдельная примерка в карточке независима.

## Проверка

```sh
npm ci && npm test
curl -fsS https://kilim.site/api/catalog | node -pe 'JSON.parse(require("fs").readFileSync(0)).contacts.assistantEnabled'
for action in chat chat-poll; do
  curl -sS -o /dev/null -w '%{http_code}\n' https://kilim.site/api/catalog -H 'Origin: https://kilim.site' -H 'X-Requested-With: Mirazh' -H 'Content-Type: application/json' -d "{\"action\":\"$action\"}"
done
```

Ожидается false и два 503. Проверить отсутствие загрузки chat.js, ссылку на человека, открытие примерки. Для true проверить чат на стенде с тестовой БД и заглушками провайдеров, затем вернуть false. Сверить журналы по каналу, не по общему ключу.

## Карта для будущего удаления — только по отдельному разрешению

1. Удалить загрузчик и привязки `initMirazhChat`, `openConsultant`, `pm-ask-chat`, `ai-chat-window`, `btn-toggle-ai-chat`, `mirazh-chat-wait`, ветви assistantEnabled в index.html, затем assets/chat.js и assets/chat.css. Сохранить btn-contact-owner, общие стили ai-fab, mc-dock и ссылки на человека.
2. В api/catalog.js убрать только POST /api/catalog с action=chat и chat-poll и привязки к консультанту в contacts/GET. POST /api/catalog?hook=telegram общий: в lib/telegram.cjs убрать вход покупателя, handleBuyer, processDelayQueue и их частные помощники, не удалять webhook, owner, callback, отправку уведомлений и ручные ответы. Убрать только delay worker в scripts/serve.cjs.
3. Отдельные модули консультаций: lib/customer-assistant.cjs, lib/sitechat.cjs, lib/chatmedia.cjs, lib/telegram-inbox.cjs, lib/ai-queue.cjs, lib/semantic-consult.cjs, lib/dialogue.cjs, lib/ai-engine.cjs, lib/ai-tools.cjs, lib/ai-log.cjs, lib/hot.cjs. Сначала разорвать импорты, включая отмену очереди в lib/ai.cjs. Отдельный инструмент scripts/evaluate-semantic.cjs. Удалить флаг из .env.example и пересмотреть tests/customer-contact.test.cjs, tests/sitechat.test.cjs, tests/telegram-multimodal.test.cjs, tests/semantic-pipeline.test.cjs и смешанные тесты по `git grep -nE 'AI_ASSISTANT_ENABLED|ai\.answer|ai-queue|semantic-consult|sitechat'`. Уникальных npm-зависимостей нет.
4. Не удалять целиком lib/ai.cjs (выделить answer и диалоговые промпты отдельно от каталожных функций и ручной переписки), manager, sales, memory, escalation, knowledge, chatpay, chat-policy, vision, ai-usage, gemini, telegram-interior, interiors, room-preview, схему и данные БД. Сохранить /api/assistant (редактор карточек), административные действия, room-preview и генерацию интерьеров. Перед удалением каждого модуля сверить `git grep -n` по его имени, сохранить пересекающиеся функции, проверить npm test и preview до продакшена.
