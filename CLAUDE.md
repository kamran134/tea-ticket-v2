# StolitsArt Ticket v2 — карта проекта

> Стиль работы, язык общения и правила по планам — в [.claude/CLAUDE.md](.claude/CLAUDE.md).
> Известные проблемы и техдолг — в [AUDIT.md](AUDIT.md) (читать перед рефакторингом).

## Что это

Система продажи билетов на чайные церемонии / мероприятия (Баку, валюта — манат `₼`).
Продакшн: https://tickets.birmanat.band, staging: https://staging.birmanat.band (см. «Окружения и релиз»). Хобби-проект одного разработчика, один админ на всю систему.

Поток покупателя: афиша → страница мероприятия `/e/:slug` → выбор мест на схеме зала →
корзина → ввод имени/телефона/email → билет со ссылкой `/ticket?id=...` → админ
подтверждает вручную → на билете появляется QR → на входе админ сканирует QR.

**Онлайн-оплата не подключена.** Билет создаётся в статусе `BOOKED`, дальше организатор
связывается вручную. Загрузка чека (`BOOKED → PENDING`) осталась в API, но в UI покупателя
её больше нет. Из-за этого cron авто-протухания брони отключён (`services/cron.ts` — пустая
заглушка), а статус `EXPIRED` недостижим.

## Стек

- **Монорепо**: npm workspaces, `apps/backend` + `apps/frontend`.
- **Backend**: Express 4 + TypeScript (CommonJS) + Prisma 5 + PostgreSQL 17. Валидация — zod.
  Авторизация админки — `AdminUser` + `AdminRole` с granular permissions, JWT на 24 часа.
- **Frontend**: React 18 + Vite (MPA, 4 точки входа) + Tailwind 3. Роутера нет.
- **Файлы**: загружаются на локальный диск контейнера (`services/storage.ts`), том
  `/opt/tea-ticket-v2/uploads`, раздаются через `express.static('/uploads')`.
  S3 в `.env.example` описан, но **не используется**.
- **Деплой**: GitHub Actions → образы в ghcr.io → SSH на сервер → `docker compose pull/up`.
  Снаружи — системный nginx (`infra/nginx/tea-ticket.com.conf`) + Cloudflare.

## Окружения и релиз

| Ветка | Сайт | Workflow | Тег образов |
|---|---|---|---|
| `bmb-tickets` | staging.birmanat.band | `deploy-staging.yml`, каждый push | `:bmb-staging` |
| `bmb-tickets-PROD` | tickets.birmanat.band | `deploy-production.yml`, мерж PR | `:bmb` |
| `dev` | tea-ticket.com | `deploy.yml` | `:latest` |

- Оба деплоя вызывают общий `_bmb-deploy.yml` (сборка, проверки, деплой); в двух файлах только триггер и
  параметры окружения. Все три файла одинаковы в обеих ветках.
- Работаем в `bmb-tickets`. Релиз: PR `bmb-tickets` → `bmb-tickets-PROD`, обычный merge-коммит, **не squash** (иначе
  ветки разойдутся). Срочная правка: ветка от `bmb-tickets-PROD`, затем влить PROD обратно в `bmb-tickets`.
- Staging и прод стоят на одном сервере в разных папках (`/var/www/staging.birmanatband` и секрет `BMB_DEPLOY_PATH`), у каждого свой
  `.env` и своя база. Деплой останавливается до запуска контейнеров, если в `.env` чужой `PUBLIC_FRONTEND_URL`, чужое имя
  compose-проекта или на staging включён боевой шлюз банка.
- Перед деплоем прода дамп базы пишется в `backups/` папки деплоя (последние 10). Миграции назад не откатываются.
- Индексация поиском: переменная `SEO_INDEXING_ENABLED` задаётся в workflow явно (staging `false`, prod `true`, без значения по умолчанию).
  При `false` все страницы `noindex, nofollow`, sitemap отдаёт 404, на всех ответах `X-Robots-Tag`; сборочный скрипт `apps/frontend/scripts/apply-seo-indexing.sh`
  правит robots.txt и index.html. OG, canonical и JSON-LD сохраняются.

## Точки входа фронта

| URL | HTML | Компонент | Кто |
|---|---|---|---|
| `/` | `index.html` | `Afisha` | все |
| `/e/:slug` | `index.html` (роутинг regex в `main.tsx`) | `RegisterForm` | покупатель |
| `/privacy-policy`, `/terms`, `/refund-policy`, `/about` | `index.html` | `LegalPage` | все |
| `/ticket?id=...` | `ticket.html` | `TicketView` | покупатель |
| `/manage` | `manage.html` | `ManagePanel` | админ |
| `/admin` | `admin.html` | `AdminScanner` | админ на входе или контролёр по ссылке `/admin?pass=…`; устанавливается как PWA |

Публичный `index.html` собирается nginx'ом через SSI: `<head>` и содержимое `#root` приходят
с бэкенда (`/api/seo/...`), поэтому боты без JS видят реальный текст. Языковые версии —
тот же URL с `?lang=az|en` (ru — без параметра): его читают фронтовый i18n (приоритет над
localStorage, при смене языка параметр переписывается), SEO-фрагменты (hreflang, canonical) и
nginx `map` для `<html lang>`. Прошедший концерт (`date < now`) — страница «концерт прошёл»,
noindex, вне sitemap. React при монтировании
заменяет этот HTML своим.

`main.tsx` разводит `/`, `/e/:slug` и юридические URL по `window.location.pathname`. Nginx фронта отдаёт
`index.html` для `/e/` и `/privacy-policy` `/terms` `/refund-policy` `/about`.

## Модель данных (`apps/backend/prisma/schema.prisma`)

```
Venue ──< Zone ──< Seat          (SEATED: 1 клетка сетки = 1 Seat)
      │        └─< ZoneTable     (TABLE:  прямоугольный footprint = 1 стол)
      └──────────< Ticket        (1 билет = 1 человек)
GridTemplate (глобальный, не привязан к Venue)
AdminUser ──< AdminRole          (одна роль на пользователя, permissions String[])
      └────< Venue               (createdById, onDelete SetNull)
AdminAuditLog                    (кто что сделал в админке)
Payment ──1 MetaConversion       (серверное событие Purchase для Meta)
CheckinPass >── Venue            (ссылка контролёра: sha256 секрета, сгорает в полночь дня события)
```

- `Venue.gridLayout: Json` — `{ rows, cols, cells: string[][] }`, **главный источник правды
  по схеме зала**. Значение клетки: `'empty' | 'blocked' | 'stage' | <Zone.id>`.
- `Zone.type`:
  - `SEATED` — каждая закрашенная клетка = реальный `Seat`. Координаты клетки лежат в
    `Seat.row` (grid row) и `Seat.posInSection` (grid col), `sectionIndex` всегда `0`.
  - `GENERAL` — закрашенная область только рисуется; `Seat` нет, продаётся `Zone.capacity`
    штук «в зону».
  - `TABLE` — связная прямоугольная область = один `ZoneTable`
    (`row/col` — якорь, `rows/cols` — размер footprint). Мест за столом — `Zone.tableChairs`.
- `Venue.salesDisabled` — мероприятие «только афиша»: билеты продаёт заведение, страница
  показывает описание с контактами без схемы/корзины/цен, `/register` отвечает 409, SEO без цен.
- `Venue.soon` — анонс без даты: карточка в афише не кликабельна, при наведении подсказка. Схему можно готовить
  заранее, но на `/e/:slug` её и цен не видно, `/register` отвечает 409, пока SOON не снят.
- `Venue.generalAdmission` — продажа без выбора мест: на `/e/:slug` вместо схемы счётчик билетов, дальше обычные
  бронь и оплата. Билеты идут из зоны `GENERAL` `Venue.admissionZoneId` («Входной билет»), её цену и количество
  задают в форме мероприятия (`admission` в POST/PATCH `/api/venues`), редактор зон её не трогает. Какие зоны
  продаются в текущем режиме, решает `services/general-admission.ts` (`sellableZoneWhere`): `GET /zones`, SEO и
  `/register` видят только зоны своего режима. Режим не переключить, если у мероприятия уже есть активные билеты.
- `Venue.venueName` / `venueAddress` — площадка и адрес (город всегда Баку), идут в
  JSON-LD `location` и на страницу концерта.
- `Ticket` — одна строка на человека. Группа = общий `groupId`, равный id первого билета
  («главного»). QR кодирует `groupId ?? id`.
- Активные статусы (занимают место): `BOOKED`, `PENDING`, `CONFIRMED`.

**Легаси-путь**, который ещё жив в коде, но скрыт из UI: генератор мест по рядам/секциям
(`ZoneConfigurator` → `POST /zones/:id/generate-seats`), позиционирование зон поверх
фотографии зала (`Zone.layoutData` + `ZoneMapEditor`/`VenueMap`), генератор столов пачкой
(`generate-tables`, столы с `row/col = null`). Вкладки «Зоны» и «Схема (старая)» в
`ManagePanel` **недоступны** — их нет в списке отрисовки табов (`ManagePanel.tsx:425`).

## API (`apps/backend/src/routes/`)

Формат ответа везде `{ success: boolean, data?: T, error?: string }`.
`requireAuth` проверяет JWT и грузит `req.actor` из БД; `requirePermission('events.edit')`
проверяет право. Super Admin проходит любую проверку прав и видит все мероприятия;
остальные админы — только свои (`Venue.createdById`). Право `events.viewall` открывает
чужие мероприятия только на чтение (список, билеты, чеки, промокоды, проблемные оплаты); менять
их по-прежнему может лишь владелец или Super Admin (`services/venue-access.ts`: `loadOwnedVenue` /
`loadReadableVenue`). Публичная афиша не фильтруется.

| Метод | Путь | Auth | Комментарий |
|---|---|---|---|
| POST | `/api/auth/login` | — | `{ email, password }` → JWT 24ч + user |
| GET | `/api/auth/me` | ✔ | текущий админ и его permissions |
| POST | `/api/auth/logout` | ✔ | инкремент `tokenVersion` |
| POST | `/api/auth/change-password` | ✔ | свой пароль |
| GET/POST/PATCH/DELETE | `/api/admin-users[/:id]` | ✔ | `users.*` |
| GET/POST/PATCH/DELETE | `/api/roles[/:id]` | ✔ | `roles.*` |
| GET | `/api/permissions` | ✔ | каталог прав |
| GET | `/api/audit-log` | ✔ | `audit.view` |
| GET | `/api/venues?all&upcoming` | `all=true` → `events.view` | `all=true` только свои (Super Admin — все); публичные режимы без auth |
| GET | `/api/venues/by-slug/:slug` | — | только `active` |
| GET | `/api/venues/slug-available` | `events.create` | |
| POST/PATCH | `/api/venues[/:id]` | `events.create` / `events.edit` | POST пишет `createdById`; PATCH чужого → 403 |
| PUT | `/api/venues/:id/grid-layout` | `events.edit` | **ключевой**: в одной транзакции синхронизирует `Seat` и `ZoneTable` с сеткой |
| POST | `/api/venues/:id/upload-{floor-plan,poster}` | `events.edit` | только своё мероприятие |
| GET | `/api/zones?venueId` | — | считает `available` по типу зоны |
| POST/PUT/DELETE | `/api/zones[/:id]` | `events.edit` | только зоны своего мероприятия |
| GET | `/api/zones/:id/{seats,tables}` | — | |
| POST | `/api/tickets/register` | — | корзина из нескольких зон → N билетов в одной транзакции |
| GET | `/api/tickets/:id`, `/group/:groupId` | — | публичные, контакты урезаны |
| GET | `/api/tickets/:id/pdf` | — | PDF-билет (`services/ticket-pdf.ts`, pdfkit + DejaVu); только если в заказе есть CONFIRMED. Тот же PDF вкладывается в письмо |
| GET | `/api/tickets?status&venueId` | `tickets.view` | только билеты своих мероприятий |
| PATCH | `/api/tickets/:id/status` | `tickets.edit` | подтверждение/отклонение — **на всю группу**; чужое мероприятие → 403 |
| POST | `/api/tickets/:id/checkin`, `/group/:groupId/checkin` | `tickets.checkin` или `X-Checkin-Pass` | админ — любое мероприятие без проверки владельца; ссылка контролёра — только своё (`middleware/checkin-access.ts`) |
| GET | `/api/checkin/session`, `/api/checkin/stats?venueId` | `tickets.checkin` или `X-Checkin-Pass` | кто сканирует и счётчик куплено/прошло для сканера |
| GET/POST/DELETE | `/api/venues/:venueId/checkin-passes[/:passId]` | `events.edit`, только своё | ссылки контролёров: секрет отдаётся один раз при создании, DELETE = отзыв |
| DELETE | `/api/tickets/:id` | `tickets.delete` | только билеты своих мероприятий |
| GET/POST/DELETE | `/api/grid-templates` | `events.view` / `events.create` / `events.delete` | шаблоны схем залов |
| GET | `/buy` (не под `/api`, nginx фронта проксирует) | — | ссылка «Купить билет» для сторонних сайтов: 302 на `/e/:slug`, если на афише ровно одно мероприятие (SOON считаются), иначе на `/`; query-string сохраняется, `no-store` |
| GET | `/api/seo/{head,body}/<uri>`, `/api/seo/sitemap.xml` | — | SSI-фрагменты для `index.html`: title/meta/canonical/OG/JSON-LD и текст страницы (`services/seo`) |

## Ключевые компоненты фронта

- `GridMapEditor.tsx` (1157 стр.) — редактор сетки в админке: создание/редактирование зон,
  рисование, шаблоны, расчёт ожидаемой выручки. Самый сложный файл проекта.
- `VenueGridMap.tsx` (508 стр.) — та же сетка «для покупателя», полноэкранный оверлей.
  Дублирует значительную часть логики отрисовки из `GridMapEditor` (см. AUDIT A1).
- `RegisterForm.tsx` (589 стр.) — страница мероприятия + корзина + оформление.
- `ManagePanel.tsx` — админка: мероприятия, схема, билеты, статистика, пользователи, роли, журнал.
- `TableIcon.tsx` — SVG мебели и функция `tableFootprint(shape, chairs)` — сколько клеток
  занимает стол. Редактор считает footprint ею, а БД хранит результат в `ZoneTable.rows/cols`.

## Разработка

```bash
docker compose -f docker-compose.dev.yml up -d db   # только БД
npm run dev:backend                                  # :3000
npm run dev:frontend                                 # :5173 (нужен VITE_API_URL=http://localhost:3000)
```

Env — по `.env.example`. Первый Super Admin создаётся при старте из `ADMIN_EMAIL` + `ADMIN_PASSWORD_HASH`
(`node -e "require('bcryptjs').hash('pass',10).then(console.log)"`). Дальше вход по email+паролю.
Миграции: `npm run db:migrate --workspace=apps/backend`. В контейнере `prisma migrate deploy`
выполняется в `CMD` при старте.

Тестов, ESLint и Prettier в проекте **нет** — `// eslint-disable-next-line` в коде ничего не
отключает, конфига не существует.

## Аналитика (Meta Pixel, Conversions API, Clarity)

- Компоненты зовут только `apps/frontend/src/lib/analytics/index.ts`. Воронка: `PageView` → `ViewContent` →
  `AddToCart` → `InitiateCheckout` (бронь) → `AddPaymentInfo` (уход в банк) → `Purchase`.
- ID вшиваются при сборке (`VITE_META_PIXEL_ID`, `VITE_CLARITY_PROJECT_ID`, значения в `deploy-production.yml`; staging собирается без них).
  Пусто = выключено.
- **На `/ticket`, `/manage`, `/admin` скрипты Meta и Clarity не грузить**: в адресе билета его id и `returnToken`,
  на странице контакты и QR. События с `/ticket` уходят отдельным запросом с чистым адресом (`sendDetached`).
  Новые поля с личными данными на публичных страницах помечать `data-clarity-mask="true"`.
- `Purchase` дублирует бэкенд (`services/meta`, таблица `MetaConversion`, cron раз в минуту), чтобы учесть тех, кто
  не вернулся из банка. Общий `event_id` = `Payment.id`, дубли убирает Meta. Включается `META_PIXEL_ID` +
  `META_CAPI_ACCESS_TOKEN` в `.env` сервера. Имя, телефон и email в Meta не передаём.
- Посетителей из ЕЭЗ, Британии и Швейцарии (по часовому поясу устройства, `analytics/consent.ts`) сначала спрашивает
  `CookieConsent`. До «Принять» ничего не загружается и не отправляется; без согласия фронт не передаёт
  `attribution` в `POST /api/payments`, и сервер тоже молчит. Изменить выбор: «Настройки cookie» в футере.
- Суммы в Meta уходят в USD по курсу 1.70 (`AZN_PER_USD`, константа и на фронте, и на бэкенде).

## Сканер на входе и ссылки контролёров

- Владелец мероприятия в `ManagePanel` → «Ссылка контролёру» создаёт ссылку `/admin?pass=<secret>`
  (`CheckinPassesDialog`). Контролёр открывает её — сканер работает без логина, только по этому
  мероприятию. Ссылка многоразовая, сгорает в 00:00 (Asia/Baku) после дня мероприятия
  (`services/checkin-pass.ts: passExpiry`), отзывается в том же окне.
- Сканер хранит секрет в localStorage (`lib/scannerPass.ts`) и шлёт `X-Checkin-Pass`; 401 по ссылке
  не сбрасывает админскую сессию. На iPhone установленное приложение не видит хранилище Safari —
  для этого на экране входа есть поле «Вставьте ссылку от организатора».
- PWA: `public/scanner.webmanifest` (scope `/admin`), `public/scanner-sw.js` (ничего не кэширует,
  только офлайн-заглушка), иконки `public/scanner/`. Новая версия: при сборке пишется
  `dist/version.json`, сканер опрашивает его раз в минуту и показывает «Обновить» (`UpdateBanner`).
