# Meta Pixel на tickets.birmanat.band (ветка `bmb-tickets`)

## Context

Нужно видеть в Meta Ads, какая реклама приводит к продажам билетов. Пикселя сейчас нет.
В `bmb-tickets` есть корзина и оплата Kapital Bank, сервер подтверждает её статус.
Поэтому `Purchase` можно отправлять по подтверждённой оплате с реальной суммой.

## Что нужно от вас

1. Meta Events Manager → Connect data → Web → создать набор данных, скопировать **Pixel ID** (число).
   Код-сниппет копировать не нужно.
2. Pixel ID получен и записан в `bmb-deploy.yml`.
3. В Events Manager отключить Automatic advanced matching и автоматические события.

## Куда ставим

| Место | Событие | Когда |
|---|---|---|
| `/`, `/e/:slug`, юридические страницы | `PageView` | загрузка |
| `/e/:slug` | `ViewContent` | мероприятие загружено и не прошло |
| `/e/:slug` | `InitiateCheckout` | `api.register` успешен; сумма `totalPrice`, число билетов |
| `/ticket` | `Purchase` | вернулись из банка, платёж `SUCCEEDED`; сумма `amount` |
| `/manage`, `/admin` | ничего | админка |

`content_ids: [slug]`, `content_type: 'product'`, `currency: 'AZN'`. Имя, телефон и email не передаём.

## Решения

- **Код не вставляем в `index.html`.** Отдельный модуль с ID из `VITE_META_PIXEL_ID` (сборка).
  Пусто → пиксель выключен: dev, тесты и tea-ticket.com не затронуты.
- **На `/ticket` скрипт Meta не грузим.** Адрес содержит id билета (он же в QR) и `returnToken`, а пиксель
  отправляет полный URL. `Purchase` уходит одним запросом на `facebook.com/tr` с чистым
  `dl = origin + '/ticket'`, `referrerPolicy: 'no-referrer'` и cookie `_fbp`/`_fbc` для атрибуции.
- **Referrer.** При уходе с `/ticket` на афишу пиксель увидел бы адрес билета: в `ticket.html`
  добавляем `<meta name="referrer" content="origin">`.
- **`InitiateCheckout` тем же запросом** (`fetch`, `keepalive`, `no-cors`): сразу после него идёт переход.
- **Без дублей:** `eventID = paymentId` + отметка в `sessionStorage`.
- **`autoConfig: false`**: пиксель не собирает клики и поля сам.
- **Баннера согласия нет** — реклама на Азербайджан. Нужна реклама на ЕС → баннер отдельной задачей.

## Изменения

Работаем в отдельном worktree от `origin/bmb-tickets`; `chill` и незакоммиченный `launch.json` не трогаем.

- [x] `apps/frontend/src/lib/metaPixel.ts` (новый): `initMetaPixel()`, `trackViewContent()`,
      `trackInitiateCheckout()`, `trackPurchase()`. ID проверяем по `/^\d+$/`; ошибки и блокировщики
      никогда не ломают покупку; защита от повторного вызова эффекта в StrictMode.
- [x] `apps/frontend/src/lib/metaPixel.test.ts` (новый, vitest): без ID запросов нет; в URL `Purchase`
      нет id билета и токена; повторный `paymentId` не отправляется.
- [x] `src/main.tsx`: `initMetaPixel()` до `renderApp`.
- [x] `src/components/RegisterForm.tsx`: `ViewContent` в эффекте по `venue`; `InitiateCheckout`
      после `api.register`, перед `window.location.href`.
- [x] `src/components/TicketView.tsx`, `startPaymentPolling`: `Purchase` в ветке успеха и только при
      `status === 'SUCCEEDED'`: `ticketsConfirmed` бывает и от ручного подтверждения. Сумма
      `status.amount`, slug из `fresh.event`.
- [x] `ticket.html`: meta referrer.
- [x] `vite-env.d.ts`: тип `VITE_META_PIXEL_ID`.
- [x] `apps/frontend/Dockerfile`: `ARG`/`ENV VITE_META_PIXEL_ID` перед `npm run build`.
- [x] `.github/workflows/bmb-deploy.yml`, шаг сборки фронта:
      `build-args: VITE_META_PIXEL_ID=${{ env.META_PIXEL_ID }}` (ID прямо в файле, он публичный). `deploy.yml` не меняем.
- [x] `.env.example`: описание переменной.
- [x] `src/legal/documents/privacy-policy.{ru,az,en}.txt`, п. 3–4: сейчас написано «рекламные пиксели мы
      не используем». Заменяем на описание Meta Pixel, cookie и передаваемых данных. Азербайджанский
      текст нужно вычитать.
- [x] Копия плана в `.claude/plan-meta-pixel.md`.

CSP в проекте нет, nginx и backend менять не нужно.

## Проверка

1. `npm run lint`, `npm run typecheck`, тесты и сборка фронта; сборка и с ID, и без него:
   без ID `fbevents.js` не запрашивается.
2. Коммит в `bmb-tickets`. **Push только по отдельной просьбе: он сразу деплоит прод.**
3. После деплоя (вручную): Events Manager → Test Events + расширение Meta Pixel Helper. Проверить
   `PageView` → `ViewContent` → `InitiateCheckout` → `Purchase` на реальной оплате, приём `AZN`
   и что на `/ticket` Pixel Helper не видит скрипта.

## Ограничение

Если покупатель закрыл вкладку банка и не вернулся на `/ticket`, `Purchase` не уйдёт; блокировщики
тоже срежут часть. Точный учёт даёт Conversions API с бэкенда: возможный второй этап с тем же
`eventID`, чтобы Meta убрала дубли.
