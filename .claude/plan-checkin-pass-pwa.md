# Пропуск контролёра по ссылке + PWA-сканер

## Требования (от пользователя)
- Просто: админ создаёт ссылку для контролёра на мероприятие, отправляет, контролёр
  открывает и сразу работает. Без логина/пароля.
- Ссылка сгорает в полночь дня мероприятия (Asia/Baku). Можно отозвать раньше.
- Ссылка многоразовая (простота важнее защиты от пересылки), только своё мероприятие,
  только отметка входа + счётчик куплено/прошло.

## Решения
- Модель `CheckinPass { id, venueId, label?, tokenHash @unique, createdById?, createdAt,
  expiresAt, revokedAt?, lastUsedAt? }`. В БД только sha256 секрета; ссылка показывается
  один раз при создании (потерял — создать новую).
- Ссылка: `<origin>/admin?pass=<secret>` (32 байта base64url). Сканер кладёт секрет в
  localStorage, убирает из URL, шлёт заголовком `X-Checkin-Pass`.
- `expiresAt` = 00:00 Asia/Baku следующего дня после даты мероприятия (SOON без даты — после
  сегодняшнего дня). Если уже прошло — 400.
- Middleware `requireCheckinAccess`: админ (Bearer + `tickets.checkin`) или валидный пропуск
  → `req.checkinScope = { venueId | null }`. Отметка входа по пропуску — только билеты его
  мероприятия.
- Новые эндпоинты: `GET /api/checkin/session`, `GET /api/checkin/stats?venueId`
  (только числа). Сканер берёт счётчик отсюда → не нужен `tickets.view`.
- Управление: `GET/POST /api/venues/:id/checkin-passes`, `DELETE .../:passId` (отзыв) —
  `events.edit` + владелец мероприятия. Аудит create/revoke.

## Шаги
- [x] 1. Prisma: модель + миграция
- [x] 2. Backend: services/checkin-pass.ts (секрет, хэш, срок), middleware, роуты, checkin на scope
- [x] 3. Frontend api + types
- [x] 4. ManagePanel: «Контролёры» — создать ссылку (имя), копировать/поделиться/QR, список, отзыв
- [x] 5. Сканер: режим пропуска (шапка с мероприятием, без «Управление»), счётчик из /checkin/stats,
      полноэкранная вспышка зелёный/красный + вибрация + звук, авто-возврат камеры, «Нет связи»
- [x] 6. PWA: scanner.webmanifest, PNG-иконки, scanner-sw.js, meta для iOS, баннер
      «Новая версия» по /version.json, nginx (no-cache для sw/manifest/version.json)
- [x] 7. CLAUDE.md, tsc + build, коммит
