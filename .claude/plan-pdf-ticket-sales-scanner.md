# План: PDF-билет, мероприятия без продажи, сканер

## Решения
- Venue.salesDisabled (Boolean, default false) — «информационное» мероприятие: страница с
  описанием/контактами, без схемы, корзины и цен; бэкенд отклоняет /register; SEO без цен/offers.
- Ticket.checkedInAt (DateTime?) — время прохода, видно в сканере.
- PDF генерирует бэкенд (pdfkit + DejaVu Sans: кириллица и азербайджанские буквы):
  `GET /api/tickets/:id/pdf` (публичный, как и сам билет; только если есть CONFIRMED),
  тот же PDF вкладывается в письмо TICKET_CONFIRMED. Сбой PDF не блокирует письмо.
- Сканер: список гостей всегда со статусами (прошёл + время / ждёт / возврат / не подтверждён /
  отклонён); «все прошли» считается по действующим (CONFIRMED) гостям — исправляет баг
  «Билет не подтверждён» в группе с возвратом.

## Пункты
- [x] Миграция: Venue.salesDisabled, Ticket.checkedInAt
- [x] Бэкенд venues: create/patch salesDisabled
- [x] Бэкенд tickets: register отклоняет salesDisabled; checkin пишет checkedInAt
- [x] SEO: без цен/offers для salesDisabled
- [x] Фронт admin: галочка при создании и редактировании, бейдж в списке
- [x] Фронт RegisterForm: режим без продажи
- [x] Сканер: статусы гостей, возвраты, «все прошли»
- [x] services/ticket-pdf.ts + GET /api/tickets/:id/pdf
- [x] PDF-вложение в письмо
- [x] TicketView: кнопка «Скачать PDF» + i18n
- [x] typecheck/build/тесты, коммит
