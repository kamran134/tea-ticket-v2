# Аналитика на tickets.birmanat.band: Meta Pixel + Conversions API + Clarity

Ветка `bmb-tickets`. Pixel ID `762788216464998`, Clarity Project ID `zswddtf7qs`.

## Context

Нужно видеть, какая реклама приводит к продажам и на каком шаге люди бросают покупку.
Пиксель здесь уже был (`debd49d`) и в тот же день откачен (`a878300`); из `chill` он удалён сегодня (`d79cc2c`).
Старый код безопасно обращался с адресом билета, берём его за основу. Чего в нём не хватало: нет шагов
«выбрал место» и «пошёл платить», покупка теряется, если человек не вернулся из банка, смена языка могла
давать лишний `PageView`.

Решено: покупки шлют браузер **и** сервер; email и телефон в Meta не передаём, даже хешем;
поведение на странице смотрим в Microsoft Clarity.

## Воронка

| Событие Meta | Где и когда | Данные |
|---|---|---|
| `PageView` | `/`, `/e/:slug`, юридические страницы | нет |
| `ViewContent` | `/e/:slug` загружен и не прошёл | slug |
| `AddToCart` | корзина впервые стала непустой (раз за загрузку страницы) | slug |
| `InitiateCheckout` | `api.register` успешен: бронь создана | сумма, число билетов |
| `AddPaymentInfo` | `/ticket`: платёж создан, перед уходом в банк | сумма, число билетов |
| `Purchase` | оплата подтверждена банком (`SUCCEEDED`) | сумма, число билетов, `event_id = payment.id` |

`content_type: 'product'`, `content_ids: [slug]`, `currency: 'AZN'`. Бесплатные заказы (промокод 100 %) и
ручное подтверждение админом покупкой не считаются. `/manage` и `/admin` не отслеживаются.

В Clarity уходят те же имена шагов (`ViewContent`, `AddToCart`, `InitiateCheckout`), чтобы фильтровать
записи: например, «выбрал место, но не забронировал».

## Правила безопасности

- **На `/ticket` не грузим ни `fbevents.js`, ни Clarity**: в адресе id билета (он же QR) и `returnToken`, на
  странице имя, телефон и QR. События оттуда уходят одним запросом на `facebook.com/tr` с чистым
  `dl = origin + '/ticket'` и `referrerPolicy: 'no-referrer'`.
- В `ticket.html` добавить `<meta name="referrer" content="origin">`: следующая страница не увидит адрес билета.
- `autoConfig: false` (без автосбора кликов и полей) и `disablePushState: true` (без лишнего `PageView` при смене `?lang`).
- В Clarity блок с именами, телефоном и email помечаем `data-clarity-mask="true"`.
- Аналитика никогда не ломает покупку: всё в `try/catch`, без ID выключено (dev, тесты, tea-ticket.com).

## Фронт (`apps/frontend`)

- [x] `src/lib/analytics/metaPixel.ts` + тест: восстановить из `debd49d`, добавить `trackAddToCart`,
      `trackAddPaymentInfo`, `disablePushState` (образец: `d79cc2c^`), экспорт чтения `_fbp`/`_fbc`.
      `InitiateCheckout` и `AddPaymentInfo` идут через `fetch` с `keepalive`: сразу за ними переход.
- [x] `src/lib/analytics/clarity.ts`: загрузчик и `clarityEvent(name)`, ID из `VITE_CLARITY_PROJECT_ID`.
      Официальный сниппет переносим в модуль, а не в HTML: так он не попадёт на `/ticket` и в админку.
- [x] `src/lib/analytics/index.ts`: единственная точка входа для компонентов, рассылает событие в Meta и Clarity.
- [x] `src/main.tsx`: `initAnalytics()` до `renderApp`. `ticket.tsx`, `manage`, `admin` не трогаем.
- [x] `RegisterForm.tsx`: `ViewContent` в эффекте по `venue`; `AddToCart` в эффекте по `cartCount` (0 → больше 0);
      `InitiateCheckout` после `api.register`; маска на форме.
- [x] `TicketView.tsx`: `AddPaymentInfo` в `handlePay` после `api.createPayment`; `Purchase` в
      `startPaymentPolling` только при `status === 'SUCCEEDED'`, сумма `status.amount`, slug из `fresh.event`.
- [x] `services/api.ts`: `createPayment(ticketId, attribution?)` передаёт `_fbp`/`_fbc`.
- [x] `vite-env.d.ts`, `Dockerfile` (`ARG`/`ENV` обеих переменных), `bmb-deploy.yml` (`build-args`; оба ID
      публичные, лежат прямо в файле). Другие workflow не меняем.

## Бэкенд (`apps/backend`): покупка через Conversions API

- [x] Миграция, модель `MetaConversion`: `paymentId` (unique, FK, cascade), `fbp`, `fbc`, `clientIp`,
      `clientUserAgent`, `status` (`WAITING → PENDING → PROCESSING → SENT | FAILED`), `attempts`,
      `nextAttemptAt`, `lockedAt`, `lastError`, даты. Отдельная таблица, `Payment` не раздуваем.
- [x] `src/services/meta/config.ts`: `META_PIXEL_ID`, `META_CAPI_ACCESS_TOKEN`, `META_TEST_EVENT_CODE`,
      `META_GRAPH_API_VERSION`. Нет ID или токена → выключено, ничего не сохраняем. Актуальную версию
      Graph API сверить с документацией Meta при реализации.
- [x] `src/services/meta/conversions.ts`:
  - `recordAttribution()` вызывается в `POST /api/payments` после создания платежа, создаёт `WAITING`.
    IP из `req.ip`, браузер из `User-Agent`. Неверные `fbp`/`fbc` отбрасываем, ошибка не мешает оплате.
  - `enqueuePurchase(tx, paymentId)`: `WAITING → PENDING`. Вызывается в
    `PaymentService.confirmCheckoutOnSuccess` рядом с `enqueueTicketConfirmedEmail`, в той же транзакции.
    Покрывает и cron-сверку, когда покупатель не вернулся из банка. `REQUIRES_REVIEW` сюда не попадает.
- [x] `src/services/meta/conversion-processor.ts`: захват строк, повторы и снятие зависших блокировок по образцу
      `services/email/email-job-processor.ts`. Отправка: `event_id = payment.id`, `event_time = paidAt`,
      `action_source: 'website'`, `event_source_url = <сайт>/e/<slug>`. Таймаут запроса; токен и тело запроса не
      логируем. Ошибки 4xx, кроме лимита запросов, окончательные; события старше 7 дней Meta не принимает.
- [x] После `SENT`/`FAILED` обнуляем `fbp`, `fbc`, IP и User-Agent; `WAITING` старше суток удаляем.
- [x] `services/cron.ts`: запуск раз в минуту.
- [x] `docker-compose.yml`, `docker-compose.dev.yml`, `.env.example`: новые переменные, по умолчанию пустые.
- [x] `tests/meta-conversions.test.ts`: выключено без токена; оплата ставит ровно одно событие в очередь;
      проверка платежа, бесплатный заказ и ручное подтверждение не ставят; сбой Meta не влияет на билет;
      повтор и окончательная ошибка; в теле нет имени, телефона, email и id билета; данные очищаются.

## Тексты и документация

- [x] `privacy-policy.{ru,az,en}.txt`: добавляем кратко, остальное не трогаем. Русский вариант, az и en по нему:
  - п. 3: «Для оценки рекламы и удобства сайта мы используем Meta Pixel и Microsoft Clarity. Они получают данные
    о посещении: страницы, действия, IP-адрес, браузер и cookie, а Meta ещё и сумму заказа. Имя, телефон и email
    мы им не передаём.»
  - п. 4: «Meta и Clarity сохраняют cookie. Их можно удалить или заблокировать в настройках браузера.»
  - заодно опечатка в az: «Sayt dildə və» → «Sayt dili və».
- [x] `CLAUDE.md`: короткий раздел «Аналитика»; копия плана в `.claude/plan-analytics.md` с отметками.

## Что нужно от вас

1. **Токен**: Events Manager → набор данных → Settings → Conversions API → Generate access token. Впишите сами в
   `.env` на сервере: `META_PIXEL_ID=762788216464998`, `META_CAPI_ACCESS_TOKEN=…`. В чат не присылайте.
2. В Events Manager выключить автоматические события и Automatic advanced matching.

Clarity Project ID уже получен. Код можно выкатить и до этих шагов: без токена работает браузерная часть и Clarity.

## Проверка

1. Фронт и бэкенд: `lint`, `typecheck`, `test`, `build` (тестам бэкенда нужна локальная Postgres). Сборка фронта с ID
   и без: без ID в страницу не добавляются скрипты Meta и Clarity.
2. Коммит в `bmb-tickets`. **Push только по отдельной просьбе: он сразу деплоит сайт.** Вместе с ним уйдёт
   незапушенный коммит с юридическими текстами.
3. После деплоя, вручную: Events Manager → Test Events. Пройти воронку с реальной оплатой и увидеть `Purchase`
   из браузера и с сервера с пометкой о дедупликации. На сервере для этого временно задать `META_TEST_EVENT_CODE`.
   На `/ticket` в Network нет `fbevents.js` и `clarity`.
4. Отдельно проверить, что Meta принимает `AZN`. Если нет, пересчитываем сумму в USD по фиксированному курсу.

## Ограничения

- Без email и телефона Meta свяжет с рекламой не все продажи. Точная выручка по-прежнему в админке.
- Возврат билета не отменяет `Purchase` в Meta.
- Баннера согласия нет: расчёт на рекламу в Азербайджане. Для рекламы на ЕС нужен отдельной задачей.
