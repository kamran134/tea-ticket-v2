# Оплата по готовым ссылкам (ветка `chill`)

## Context
Эквайринга (Kapital) пока нет, а концерт уже нужно продавать. На ветке `chill` весь сайт
переходит в режим «оплата по готовой ссылке»:
- покупатель выбирает **количество** билетов, от 1 до 10, без конкретных мест;
- вводит имя и телефон, почта не нужна;
- нажимает «Оплатить» и видит **QR-код** ссылки на оплату для N билетов, кнопку «Перейти к оплате»
  и предупреждение: **«Сохраните чек — он и есть билет, покажите его на входе»**;
- 10 ссылок заранее заданы админом: ссылка N оплачивает ровно N билетов.

Брони в базе нет, и места на схеме не блокируются. Сохраняется только **заявка**: имя, телефон,
количество и сумма. Админ видит заявки в отдельной вкладке и сверяет их с чеками. Эквайринг
на ветке выключен целиком.

Сначала в репозитории будет создан `.claude/plan-payment-links.md` с копией этого плана (по
правилу `.claude/CLAUDE.md`). Пункты в нём отмечаются `[x]` по ходу работы.

## Backend

### 1. Выключить эквайринг: `PAYMENT_PROVIDER=none`
- `services/payments/factory.ts`: добавить значение `'none'`. `loadPaymentProviderConfig`
  принимает его, а `createPaymentProvider` в этом режиме не вызывается.
- `app.ts:52-67,81-85,122`: при `none` не создаётся `PaymentService`, не монтируются webhook
  `/api/webhooks/payments/:provider` и `/api/payments`. В `setTicketsPaymentService` передаётся
  `null` (refund-роут уже отвечает 500 без сервиса, `tickets.ts:725`; сообщение сделать понятным:
  «Online payments are disabled»).
  - Тип `AppContext.paymentService` становится `PaymentService | null`.
  - `testRouter` монтируется только при наличии сервиса: тесты и CI идут на `mock`.
- `services/cron.ts:38-68`: без сервиса не ставится `reconcilePendingPayments`. Expiry броней и
  email-outbox остаются.
- `.github/workflows/deploy.yml:126-129`: `PAYMENT_PROVIDER='none'`, Kapital-переменные убираются.
  Деплой запускается пушем в `dev` или вручную, поэтому для деплоя `chill` нужен ручной dispatch.
- `.env.example`: описать значение `none`.

### 2. Схема БД (миграция `20261128000000_payment_links`)
- `Venue`: добавить поля
  - `paymentLinks String[] @default([])` — индекс i означает оплату i+1 билетов, максимум 10;
  - `linkTicketPrice Decimal? @db.Decimal(10,2)` — цена одного билета для показа суммы.
- Новая модель `PaymentRequest`: `id`, `venueId` (FK на `Venue`, `onDelete: Cascade`), `name`,
  `phone`, `quantity Int`, `amount Decimal`, `createdAt`, индекс `(venueId, createdAt)`.

### 3. Ссылки в venue-роутах (`routes/venues.ts`)
- В `patchVenueSchema` (стр. 168-183) добавить:
  - `paymentLinks`: `z.array(z.string().trim().url().max(2000)).max(10)`, только `http(s)`;
  - `linkTicketPrice`: положительное число.
  Оба поля дописать в сообщение `.refine`.
- Публичные ответы (`by-slug` стр. 79-89 и список афиши) **не отдают** `paymentLinks`. Вместо них
  отдаётся `maxTickets = paymentLinks.length`. Ссылку возвращает только сервер после создания
  заявки, и клиент не может подменить N.
- Админский ответ (`all=true`, `PATCH`) возвращает `paymentLinks` полностью.

### 4. Новый роут `routes/payment-requests.ts`
- `POST /api/payment-requests` без auth, с существующим `registerRateLimit`. Тело (zod):
  `{ venueId, name (1-200), phone (7-20), quantity (int 1-10) }`.
  - Проверки: мероприятие существует, `active`, дата не прошла, `quantity <= paymentLinks.length`.
  - Создаёт `PaymentRequest` с `amount = quantity × linkTicketPrice`, или `0`, если цена не задана.
  - Отвечает `{ id, quantity, amount, paymentUrl: paymentLinks[quantity-1] }`.
- `GET /api/payment-requests?venueId=` под `requireAuth` + `requirePermission('tickets.view')`.
  Фильтр «только свои мероприятия» такой же, как в `GET /api/tickets`; Super Admin видит все.
- Смонтировать роут в `app.ts`. Коды ошибок добавить в `i18n/apiErrors.ts`.

## Frontend

### 5. Страница концерта (`RegisterForm.tsx`)
- Новый компонент `components/LinkCheckout.tsx`. Существующий блок корзины, схемы и
  оформления (стр. 409-695 и submit 251-297) в рендере заменяется на `<LinkCheckout venue={venue} />`.
  Шапка (постер, описание, место) остаётся.
- `LinkCheckout`:
  - степпер количества `1..venue.maxTickets` и сумма `qty × linkTicketPrice ₼`;
  - поле имени и поле телефона (`react-phone-number-input`, AZ, `isValidPhoneNumber`, как сейчас
    в стр. 613-628);
  - кнопка «Оплатить» вызывает `api.createPaymentRequest(...)` и переключает экран на результат.
- Экран результата:
  - `QRCodeSVG value={paymentUrl}` в `div.keep-white` (как в `TicketView.tsx:596`);
  - кнопка «Перейти к оплате» (`<a href target="_blank" rel="noopener noreferrer">`);
  - заметный блок-предупреждение: «Обязательно сохраните чек об оплате — он является вашим
    билетом и подтверждением оплаты. Покажите его на входе»;
  - строка «N билетов · сумма · имя».
- Если `maxTickets === 0` (ссылки не заданы), показывается «Продажа скоро откроется».
- `services/api.ts`: метод `createPaymentRequest`. В `types/index.ts` для `Venue` добавить
  `maxTickets`, `linkTicketPrice`, `paymentLinks?`; добавить тип `PaymentRequest`.
- i18n: секция `linkCheckout.*` в `locales/{ru,az,en}.ts`. Ключи во всех трёх файлах
  одинаковые, это проверяет `i18n.test.ts`.

### 6. Админка (`ManagePanel.tsx`)
- В inline-форме редактирования мероприятия (стр. 719-772, `startEditVenue`/`saveVenueEdit`):
  - блок «Ссылки на оплату»: поле «Цена билета» и 10 полей «1 билет … 10 билетов»;
  - при сохранении хвост пустых полей обрезается. Пустое поле в середине — ошибка: нужно
    заполнить подряд, иначе ссылка N уедет.
- Новая вкладка `'requests'` «Заявки» (`Tab`, `TABS` стр. 37-41, permission `tickets.view`):
  - выбор мероприятия;
  - таблица: время, имя, телефон, количество, сумма;
  - итоги: сколько заявок и билетов.
  - Компонент `components/PaymentRequestsTab.tsx` по образцу `StatsTab`/`AuditTab`.

## Что не трогаем
- `POST /api/tickets/register`, `TicketView`, сканер и Kapital-провайдер остаются в коде, но
  фронт их не вызывает. Так проще вернуть эквайринг слиянием с `bmb-tickets`.
- SEO/SSI: изменений нет.

## Риски (в курсе)
- Мест не держим, поэтому возможна перепродажа сверх вместимости. Решение пользователя.
- Заявка ≠ оплата: часть заявок останется неоплаченной. Сверка идёт по чекам на входе.

## Проверка
1. `npx prisma migrate dev` / `prisma generate` в `apps/backend`.
2. `npx tsc --noEmit` в `apps/backend` и `apps/frontend`, затем `npm run build --workspace=apps/frontend`.
3. Backend-тесты: `npm test --workspace=apps/backend` (на `mock`), плюс новые тесты в `tests/payment-requests.test.ts`:
   - создание заявки возвращает ссылку N;
   - `quantity > links.length` даёт 400;
   - неактивное или прошедшее мероприятие даёт 4xx;
   - публичный `by-slug` не содержит `paymentLinks`.
4. Frontend i18n-тест (`i18n.test.ts`).
5. Ручной запуск бэкенда с `PAYMENT_PROVIDER=none`: сервер стартует без Kapital-переменных,
   `/api/payments` отвечает 404.
6. UI проверяет пользователь. Browser pane не запускаю, по `.claude/CLAUDE.md`.
7. Если сборка и тесты зелёные — коммит в `chill` без пуша.

## Статус
- [x] Backend: `PAYMENT_PROVIDER=none` (factory, app, cron, refund guard)
- [x] Схема: `Venue.paymentLinks`, `Venue.linkTicketPrice`, модель `PaymentRequest`, миграция `20261128000000_payment_links`
- [x] Venue: ссылки на запись, публичная выдача только `maxTickets`, порядок ссылок без пропусков
- [x] `POST /api/payment-requests`, `GET /api/payment-requests` (admin)
- [x] Frontend: `LinkCheckout`, `RegisterForm` переведён на него, QR и предупреждение о чеке
- [x] Admin: блок «Оплата по ссылкам» в редактировании, вкладка «Заявки на оплату»
- [x] i18n `linkCheckout.*` (ru/az/en)
- [x] deploy.yml: `PAYMENT_PROVIDER=none`, `.env.example`
- [x] Тесты: `tests/payment-requests.test.ts`; полный backend-набор 241/241; frontend 78/78; `tsc` и `vite build` зелёные
- [x] Проверено: сервер с `PAYMENT_PROVIDER=none` стартует, `/api/payments` и webhook отвечают 404
