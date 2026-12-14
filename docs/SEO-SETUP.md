# KILIM AI SEO ENGINE — инструкция для владельца

Система уже работает автономно на сервере `kilim.site` (журнал `/journal/`, страница бренда `/o-kilim/`, расширенный `sitemap.xml`, планировщик в `scripts/serve.cjs` и управление через Telegram-бота).

Ниже — пошаговая инструкция, как подключить внешние сервисы Яндекса и Google, чтобы агент получал реальные позиции, показы, клики, CTR и поисковый спрос. **Коды подтверждения и счётчик можно включить прямо из Telegram-бота без входа на сервер.**

---

## 1. Подтверждение прав и счётчики (можно через Telegram-бота за 2 минуты)

### Яндекс Вебмастер
1. Откройте [webmaster.yandex.ru](https://webmaster.yandex.ru/) и добавьте сайт `https://kilim.site`.
2. Выберите способ подтверждения **«Мета-тег»** и скопируйте значение `content="..."` (например, `a1b2c3d4e5f6`).
3. Отправьте боту KILIM в Telegram:
   ```text
   /seo set yandex a1b2c3d4e5f6
   ```
4. Вернитесь в Яндекс Вебмастер и нажмите **«Проверить»**.
5. После подтверждения добавьте Sitemap: `https://kilim.site/sitemap.xml` (Индексирование → Файлы Sitemap) и укажите регион сайта **«Москва и область»** (или «Россия»).

### Google Search Console
1. Откройте [search.google.com/search-console](https://search.google.com/search-console) и добавьте ресурс `https://kilim.site/` (тип «Ресурс с префиксом в URL» или «Домен»).
2. Выберите подтверждение **«HTML-тег»** и скопируйте значение `content="..."`.
3. Отправьте боту KILIM в Telegram:
   ```text
   /seo set google ВАШ_КОД
   ```
4. Нажмите **«Подтвердить»** в Google Search Console и отправьте Sitemap: `https://kilim.site/sitemap.xml`.

### Яндекс Метрика
1. Откройте [metrika.yandex.ru](https://metrika.yandex.ru/), создайте счётчик для `kilim.site` и скопируйте его номер (например, `98765432`).
2. Отправьте боту KILIM в Telegram:
   ```text
   /seo set metrika 98765432
   ```
3. Счётчик автоматически подключится на главной, в журнале, карточках и разделах `/kovry/*`.

### IndexNow (ускоренная индексация новых статей в Яндексе)
1. Придумайте ключ из 16–32 латинских букв и цифр (например, `kilim2026indexnowkey99`).
2. Отправьте боту:
   ```text
   /seo set indexnow kilim2026indexnowkey99
   ```
3. Файл ключа автоматически станет доступен по адресу `https://kilim.site/journal/indexnow.txt`, а агент будет мгновенно отправлять каждую новую статью в Яндекс.

### Яндекс Бизнес (критично для брендовых запросов «KILIM Москва», «Килим ковры»)
1. Откройте [business.yandex.ru](https://business.yandex.ru/) и создайте карточку онлайн-организации:
   - **Название:** `KILIM — интернет-магазин ковров` (не использовать названия конкурентов!).
   - **Сайт:** `https://kilim.site`
   - **Категория:** Интернет-магазин ковров / Магазин ковров.
   - **Зона обслуживания:** Москва, Московская область, доставка по России.
   - **Телефон и Telegram:** те же, что на сайте (`+7 978 798-13-05`, `https://t.me/Kemal_Mark_X`).
2. После публикации карточки пропишите её URL в `/etc/kilim.env`: `YANDEX_BUSINESS_URL=https://yandex.ru/maps/org/...`.

---

## 2. Подключение API для автоматической аналитики (в `/etc/kilim.env` на VPS)

Чтобы еженедельный Telegram-отчёт и модуль улучшения контента получали живые цифры (показы, клики, CTR, позиции, органический трафик и спрос), добавьте в `/etc/kilim.env` на VPS и перезапустите сервис (`systemctl restart kilim`):

| Сервис | Переменные окружения | Где взять |
|---|---|---|
| **Яндекс Вебмастер API** | `YANDEX_WEBMASTER_TOKEN=...` | OAuth-приложение в [oauth.yandex.ru](https://oauth.yandex.ru/) с правами `webmaster:hostinfo`, `webmaster:verify` |
| **Яндекс Метрика API** | `YANDEX_METRIKA_TOKEN=...`<br>`YANDEX_METRIKA_ID=...` | OAuth-токен с правом `metrika:read` |
| **Google Search Console API** | `GSC_SERVICE_ACCOUNT_JSON='{"client_email":...,"private_key":...}'`<br>`GSC_SITE_URL=https://kilim.site/` | Google Cloud → Service Account → добавить его email как пользователя (Restricted) в GSC |
| **Яндекс Wordstat API** | `YANDEX_WORDSTAT_TOKEN=...`<br>*(или `YANDEX_CLOUD_API_KEY` + `YANDEX_CLOUD_FOLDER_ID`)* | Доступ к `api.wordstat.yandex.net` или Yandex Cloud Search API v2 |
| **Бюджет и режимы SEO** | `SEO_AGENT=on` (`off` — отключить)<br>`SEO_AUTO_PUBLISH=true` (`false` — только черновики)<br>`SEO_DAILY_TOKEN_LIMIT=40000`<br>`SEO_MONTHLY_TOKEN_LIMIT=500000` | Опционально, есть безопасные значения по умолчанию |

---

## 3. Управление SEO-агентом из Telegram

Все команды работают только в чате владельца и не влияют на ИИ-менеджера покупателей:

- `/seo status` — текущее состояние, модель GPT, число статей, расход токенов, подключённые теги.
- `/seo report` — прислать компактный SEO-отчёт прямо сейчас.
- `/seo pause` / `/seo resume` — поставить планировщик на паузу или возобновить.
- `/seo autopublish off` / `/seo autopublish on` — переключить режим «черновики на проверку» / «автопубликация».
- `/seo run article` — сгенерировать новую статью вне расписания.
- `/seo run analytics` / `/seo run competitors` / `/seo run improve` — запустить аналитику, скан конкурентов или аудит контента.
- `/seo publish <slug>` — опубликовать черновик.
- `/seo rollback <slug>` — откатить статью к предыдущей версии.
