# План: аудит и исправление оплаты Kapital TXPG (Birbank), ветка bmb-tickets

## Context
В ветке `bmb-tickets` (worktree `G:\Site\tea-ticket-v2-pixel`) интеграция с Kapital TXPG уже есть.
Ручная проверка (прогоны 1–2 на локальном стенде и прямые запросы к тестовому шлюзу) показала,
что обмен с банком соответствует документации, но логика подтверждения оплаты местами ошибочна:
- у `FullyPaid` нет `finishTime` → `paidAt` = время опроса;
- время банка в UTC, а код дописывает `+04:00`;
- после частичного возврата статус `PartPaid`, код его не знает;
- поздняя оплата после `EXPIRED` нигде не подхватывается;
- возврат вызывает банк внутри транзакции БД.

Пользователь хочет полный цикл: аудит → отчёт 1 → исправления → перепроверка → отчёт 2 →
повторная проверка по отчёту 2 → отчёт 3 → автотесты.
Ограничения:
- один коммит в конце, без push;
- отчёты в `.claude/`;
- Playwright-тесты в отдельной папке и **не в git**;
- UI проверяется не через Browser pane (CLAUDE.md), а Playwright-скриптами;
- пишем на английском в коде и на русском в отчётах.

Документация: Notion-копия (выгружена в `scratchpad\notion\kapital-docs.md`, перенесу в
`.claude/context-kapital-payments-audit.md` как опорный конспект).

## Стенд (уже поднят, переиспользуем)
- БД `teaticket-e2e-db` (postgres:17, порт **5434**). Для vitest в том же контейнере создать БД
  `teaticket_test`.
- Бэкенд `:3000` (`PAYMENT_PROVIDER=kapital`, `TEST_MODE=true`) и фронт `:5173` во вкладках
  терминала; запуск через `scratchpad\e2e\run-backend.ps1` / `run-frontend.ps1`.
- Для сценариев с истечением брони бэкенд перезапускается с коротким TTL
  (`BOOKING_TTL_SECONDS=120`, `PAYMENT_TTL_SECONDS=120`).
- Для сценариев ошибок шлюза — перезапуск с неверным паролем / недоступным
  `KAPITAL_API_BASE_URL` / `KAPITAL_TIMEOUT_MS=1`.
- Данные: `POST /api/test/reset` + `/api/test/seed` (QA Test Event: 20 мест по 15, 50 входных
  по 10, стол на 8 по 20).
- Страница банка проходится Playwright-скриптом с тестовой картой
  (4169741330151778 06/27 591; неверный CVV для отказа). 3DS-шаг тестового ACS, если появится,
  разбираю на первом прогоне.
- `scratchpad\e2e\inspect.sh` — снимок `Payment`/`Ticket`/`PaymentRefund`/`EmailJob`.
  Сверка с банком — `GET /order/{id}?tranDetailLevel=2&orderDetailLevel=2`.

## Этап 1. Аудит без изменений кода → `.claude/report-kapital-payments-1.md`
План-файл задачи: `.claude/plan-kapital-payments-audit.md` (чек-лист с `[x]`).

**1.1 Соответствие документации (статически + живыми запросами).**
Для каждого пункта отметить «соответствует / расхождение / не используется», с доказательством:
- base URL, Basic Auth;
- `POST /order`: поля и формат суммы;
- HPP URL;
- `hppRedirectUrl` и `?ID&STATUS`;
- `GET /order` с параметрами детализации;
- 13 статусов + фактический `PartPaid`;
- таблица ошибок (+ фактический `ServiceError`);
- PmoDecline, включая коды-одобрения 96/90–92 и «Postponed» 4;
- Refund и Reversal (`voidKind`), Clearing/DMS (не используется);
- формат времени (UTC).

**1.2 Живые сценарии через наш сайт** (каждый: шаги, ожидание, факт, БД vs банк, вердикт):
1. Успех: одно место / группа / стол / входной.
2. Отказ (неверный CVV) → повтор → успех; идемпотентность повторного «Оплатить».
3. Cancel order на HPP → статус банка (ожидаю `Refused`) → `CANCELLED`, можно ли повторить.
4. Брошенная оплата (закрыть HPP без оплаты) → истечение платежа/брони, `Expired` в банке через
   10 мин, поведение крона.
5. Оплата в последнюю минуту: короткий TTL, оплата за секунды до конца и сразу после.
   Ожидание — `REQUIRES_REVIEW/HOLD_EXPIRED`; проверяю, нет ли «деньги списаны, а нет ни билета,
   ни пометки».
6. Оплатил, но не вернулся на сайт (Playwright блокирует редирект на `localhost`).
   Проверить подтверждение через опрос/крон и корректность `paidAt` против `regTime` банка.
7. Подделка возврата: `/api/payments/return/<token>?ID=..&STATUS=FullyPaid` без оплаты;
   статус без `token`.
8. Возвраты из админки:
   - одно место из группы → остаток;
   - сверх суммы;
   - прошедший вход;
   - двойной клик / два параллельных запроса;
   - статус банка после частичного (`PartPaid`) и последующий опрос.
9. Ошибки шлюза: неверные креды, таймаут, недоступный хост — при создании оплаты и при возврате.
   Что видит покупатель/админ, в каком состоянии платёж и билет.
10. Расхождения по времени: `paidAt`, `createdAt`, `expiresAt` против `createTime`/`regTime`
    во всех прогонах.
11. Ключевой вопрос: **может ли пользователь оплатить, а билет не подтвердиться без следа** —
    итог по сценариям 4–6, 9.

**1.3 Автоматические проверки:**
- `tsc --noEmit` и `lint` бэкенда и фронта;
- backend vitest (полный, на `teaticket_test`);
- frontend vitest;
- `playwright e2e/smoke.spec.ts` на mock-провайдере.

## Этап 2. Исправления (окончательный список — по отчёту 1)
Ожидаемые правки, файлы в `apps/backend/src/services/payments/` если не указано иное:

1. **Время оплаты** — `kapital-provider.ts`:
   - `paidAt` = `regTime` последней одобренной транзакции `Purchase` (через `isPmoApproval`),
     запасной вариант — `finishTime`;
   - время банка парсить как UTC; смещение вынести в конфиг `KAPITAL_TIME_OFFSET`
     (по умолчанию `+00:00`) на случай другого поведения прода, отразить в `loadKapitalConfig` и
     `.env.example`.
2. **Поздняя оплата** — `payment-service.ts`, `services/cron.ts`, `booking-expiry.ts`:
   - `reconcilePendingPayments` и `syncFromProvider` опрашивают также `EXPIRED`-платежи с
     `providerPaymentId` в окне грейса (жизнь HPP 10 мин + запас, константа);
   - успех ведёт в уже существующую ветку late-success → `REQUIRES_REVIEW / HOLD_EXPIRED`;
   - сверка — каждую минуту, а не раз в 10;
   - для провайдера без вебхуков перед пометкой платежа `EXPIRED` — финальный опрос банка.
3. **`PartPaid`** → `SUCCEEDED` в `mapStatus`, исправить неверный комментарий.
4. **Возврат без двойного списания** — `refundTickets` + миграция `PaymentRefund.status`
   (`PENDING | SUCCEEDED | FAILED`, старые строки = `SUCCEEDED`):
   - транзакция 1: блокировка, проверки, резерв суммы, строка `PENDING`;
   - вызов банка вне транзакции;
   - транзакция 2: `SUCCEEDED` + билеты `REFUNDED`, или `FAILED` + снятие резерва;
   - неоднозначный исход (таймаут, `4 Postponed`) оставляет `PENDING` и блокирует повтор;
     разрешается сверкой с `trans[]` (`type: Refund`) через `GET /order`.
   - `96 Approved frictionless` считать одобрением (`pmo-decline-codes.ts`).
5. **Детали ошибок**: `KapitalApiError` сохраняет `errorDetails` (`pmoResultCode`,
   `declineReason`) для логов, без паролей и URL оплаты.
6. **Лог** `payments/create`: различать «created» и «reused» (`routes/payments.ts`).
7. **Статус без token** (`routes/payments.ts`): требовать `token`, если фронт всегда его
   передаёт (проверить `TicketView.tsx` / `api.ts`).
8. **Фронт** `TicketView.tsx` + i18n ru/en/az: отдельное сообщение для `CANCELLED`
   (сейчас как «не прошла»).
9. Прочее из отчёта 1.

Тесты на исправления — в существующие backend-тесты (коммитятся):
- `tests/kapital-provider.test.ts`: `regTime`/UTC/offset, `PartPaid`, pmo 4/96, `errorDetails`;
- `tests/payments.test.ts`: late success после `EXPIRED`, окно reconcile, `paidAt` в проверке брони;
- `tests/refunds.test.ts`: отказ банка, таймаут → `PENDING`, повтор не списывает дважды,
  параллельные запросы.

Используем `FakeSyncProvider`, `seedSuperAdmin`, `registerTicket`, `createPayment` из
`tests/helpers.ts`.

## Этап 3. Перепроверка → `.claude/report-kapital-payments-2.md`
- Полностью повторить 1.1–1.3 на исправленном коде.
- Для каждой находки отчёта 1: статус «исправлено / не воспроизводится / осталось» с
  доказательством.

## Этап 4. Проверка по отчёту 2 → `.claude/report-kapital-payments-3.md`
- Пройти чек-лист отчёта 2 пункт за пунктом заново: живые сценарии + все автотесты.
- Зафиксировать итог и оставшиеся риски / открытые вопросы к банку: таймзона прода, IP,
  регистрация redirect URL.

## Этап 5. Playwright-автотесты (папка `e2e-payments/`, вне git)
- Папка в корне worktree, исключена через `.git/info/exclude` (tracked `.gitignore` не трогаю).
- Свой `playwright.config.ts`, два проекта:
  - **mock** — детерминированный, бэкенд с `PAYMENT_PROVIDER=mock` на отдельных портах
    `:3100`/`:5174`;
  - **kapital-sandbox** — живой тестовый шлюз, opt-in через `E2E_KAPITAL=1`.
- Спеки:
  - `seat-map.spec.ts` — выбор/снятие мест, занятые места, стол, входные через
    `QuantityModal`, корзина и сумма. Селекторы `seat-*`, `table-*`, `cart*`, `quantity-*`.
  - `purchase.spec.ts` — успех (одно место, группа), отказ → повтор, отмена, бронь истекла,
    подделка return-URL.
  - `refund.spec.ts` — вход в `/manage`, возврат одного места из группы, остатка, запреты
    (сверх суммы, после входа).
  - `hold-expiry.spec.ts` — короткий TTL, оплата после истечения → `REQUIRES_REVIEW`.
- Хелперы: reset/seed через `/api/test`, вход админа через API, страница банка
  (тестовая карта), снимок БД через API.

## Финал
- `tsc` / `lint` / `build` бэкенда и фронта, все backend и frontend тесты зелёные.
- **Один коммит** в `bmb-tickets` (worktree `tea-ticket-v2-pixel`): исправления, миграция,
  backend-тесты, `.env.example`, отчёты 1–3, план/контекст в `.claude/`.
- Без `e2e-payments/`. Без push.

## Verification
- Каждый живой сценарий: состояние БД (`inspect.sh`) против
  `GET /order/{id}?tranDetailLevel=2&orderDetailLevel=2`.
- Автоматические проверки:
  - `npx tsc --noEmit` и `npm run lint` в `apps/backend` и `apps/frontend`;
  - `DATABASE_URL=...5434/teaticket_test npm test` в `apps/backend`;
  - `npm test` в `apps/frontend`;
  - `npx playwright test -c e2e-payments` (mock), `E2E_KAPITAL=1 npx playwright test -c e2e-payments --project=kapital-sandbox`.

## Прогресс
- [x] Этап 1: аудит, отчёт 1 (`report-kapital-payments-1.md`)
- [x] Этап 2: исправления + backend-тесты (269/269)
- [x] Этап 3: перепроверка, отчёт 2
- [x] Этап 4: проверка по отчёту 2, отчёт 3
- [x] Этап 5: Playwright e2e-payments (вне git)
- [x] Финал: сборка, тесты, один коммит без push

### Этап 2 — пункты
- [x] B3 paidAt из regTime, UTC, KAPITAL_TIME_OFFSET
- [x] B1 поздняя оплата: окно грейса EXPIRED, финальный опрос, reconcile каждую минуту
- [x] B4 PartPaid
- [x] B2+B6 двухфазный возврат, PaymentRefund.status, pmo 96/4
- [x] B5 бесплатный заказ без банка
- [x] B7 paidAt только для успеха
- [x] B8 REQUIRES_REVIEW в админке + возврат
- [x] B9 token обязателен, B10 errorDetails, B11 лог, B12 CANCELLED на фронте
- [x] B13 даты фикстур, B14 конфиг

## Дополнительно по итогам проверки 3
- [x] B17: страница билета сообщает о поздней оплате (`paymentReview`), ru/en/az, тест
- [x] B18: CSP страницы банка-заглушки (form-action на фронт)
- [x] B19: частый крон истечения только для коротких тестовых броней
- [x] Бронь 10 мин + продление на время страницы банка (решение пользователя), тесты
- [x] Тёмная тема: text-amber-800
- [ ] (следующий шаг, не в этой задаче) Order_DMS — двухстадийная оплата, запрос в банк
