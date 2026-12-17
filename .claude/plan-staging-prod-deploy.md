# План: staging и прод для BirManatBand

Статус: шаги 0 и 2 сделаны, ждём шаг 1 (сервер и секрет), потом шаг 3. Факты проверены 15.12.2026 по репозиторию,
GitHub и публичным ответам сайтов. На сервер по SSH не заходили.

## Цель

| Ветка | Куда деплоится | Тег образов | Аналитика | Когда |
|---|---|---|---|---|
| `bmb-tickets` | staging.birmanat.band | `:bmb-staging` | выключена | каждый push |
| `bmb-tickets-PROD` | tickets.birmanat.band | `:bmb` (как сейчас) | Meta + Clarity | мерж PR из `bmb-tickets` |

`dev` → tea-ticket.com (`deploy.yml`) не трогаем.

## Что уже есть

- Push в `bmb-tickets` сразу деплоит прод (`bmb-deploy.yml`).
- staging.birmanat.band уже работает как отдельный стек: DNS на тот же IP, что и прод, свой сертификат,
  афиша пустая (на проде два мероприятия), сборка другая и без аналитики. Автодеплоя на него нет.
- Прод: compose-проект `ticketsbirmanatband`, порты 3001 / 8080 / 5432.
- Ветки утверждены: `bmb-tickets` — staging, `bmb-tickets-PROD` — прод. `bmb-tickets-STAGE` на GitHub больше нет.
- Локально обе ветки на `bf2a844`. На GitHub `bmb-tickets-PROD` ещё на `da6d668` (−19 коммитов, своих нет); её push
  сейчас ничего не деплоит: старый workflow слушает только `bmb-tickets`.

## Риски, которые закрывает план

1. **Staging затирает прод.** Общий тег `:bmb` или неверный путь деплоя. Решение: свой тег, отдельный
   секрет пути и проверка `.env` перед запуском.
2. **Staging работает с боевыми сервисами**, если его `.env` скопирован с прода: реальные списания,
   письма, Telegram. Решение: шаг 1.
3. **`docker image prune -af` на общем сервере** может удалить образ, который соседний стек скачал, но ещё
   не запустил. Решение: `docker image prune -f`.
4. **Неудачный деплой выглядит успешным**: в SSH-скрипте нет `set -e`, последняя команда `docker compose ps`
   завершается успешно. Решение: `set -euo pipefail` и проверка `/health`.
5. **Staging открыт для поисковиков**: сейчас отдаёт `index, follow`. Решение: заголовок в nginx.
6. **Миграции идут на прод автоматически** при старте контейнера, а пустая база staging не покажет проблем с
   реальными данными. Решение: дамп базы перед деплоем прода.

## Шаг 0. Синхронизация веток

- [x] Локальная `bmb-tickets-PROD` = `bmb-tickets` (`bf2a844`).
- [x] Push `bmb-tickets-PROD` на GitHub (fast-forward).

## Шаг 1. Сервер и GitHub (делает владелец доступа)

- [ ] `docker compose ls`: у staging своё имя проекта, не `ticketsbirmanatband`. Прод не переименовывать:
      от имени зависит том с базой.
- [ ] `.env` staging:
  - `PUBLIC_APP_URL`, `PUBLIC_FRONTEND_URL`, `CORS_ORIGIN` = `https://staging.birmanat.band`;
  - свои `BACKEND_PORT`, `FRONTEND_PORT`, `POSTGRES_PORT`, `UPLOADS_PATH`;
  - свои `JWT_SECRET`, `POSTGRES_PASSWORD`, админ;
  - `KAPITAL_API_BASE_URL=https://txpgtst.kapitalbank.az/api` и тестовые логин/пароль;
  - письма работают: `EMAIL_ENABLED=true`, отдельный `RESEND_API_KEY` (только отправка),
    `EMAIL_FROM="STAGING Bir Manat Band <адрес с прода>"`. Боевую базу на staging не копировать: в ней адреса покупателей;
  - `TELEGRAM_*` и `META_*` пустые;
  - `BACKEND_TAG=bmb-staging`, `FRONTEND_TAG=bmb-staging`.
- [ ] `.env` прода: `PUBLIC_FRONTEND_URL=https://tickets.birmanat.band`, `BACKEND_TAG=bmb`, `FRONTEND_TAG=bmb`.
      Без тегов ручной `docker compose up -d` возьмёт `:latest`, то есть образ tea-ticket.com.
- [ ] SSH-пользователь деплоя может писать в папку staging.
- [ ] В nginx-блок staging: `add_header X-Robots-Tag "noindex, nofollow" always;`. Basic auth не ставить:
      он займёт заголовок `Authorization`, в котором админка передаёт JWT.
- [x] Путь staging `/var/www/staging.birmanatband` вписан в workflow, секрет не нужен. Остальные `BMB_*` общие, сервер один. У аккаунта Chronosvvo
      нет прав администратора репозитория, может понадобиться kamran134.

## Шаг 2. Workflow

Сделано в виде трёх файлов (по просьбе 18.12): `deploy-staging.yml` (push в `bmb-tickets`), `deploy-production.yml`
(push в `bmb-tickets-PROD`) и общий `_bmb-deploy.yml`. Файлы одинаковы в обеих ветках, мерж в прод не конфликтует.
Ручной запуск из чужой ветки пропускается (`if: github.ref`).

- [x] Триггер: `bmb-tickets` и `bmb-tickets-PROD`.
- [x] Первый job `config` по имени ветки выдаёт тег, URL и ID аналитики. Любая другая ветка → ошибка.
- [x] Путь деплоя: прод → `BMB_DEPLOY_PATH`, staging → `/var/www/staging.birmanatband` (в workflow). Пустой путь прода → ошибка до копирования
      файлов, без подстановки прод-пути.
- [x] `concurrency` отдельно на каждую ветку, чтобы push в staging не отменил ожидающий деплой прода.
- [x] SSH-скрипт: `set -euo pipefail`; остановка, если `PUBLIC_FRONTEND_URL` в `.env` не совпал с URL окружения;
      `docker image prune -f`.
- [x] Только прод: `pg_dump` перед `up`, хранить последние 10 дампов в папке деплоя.
- [x] После деплоя: `/health` окружения с повторами, иначе job красный.
- [x] `CLAUDE.md`: таблица окружений и порядок релиза. `.env.example`: теги и ссылка на `deploy-production.yml`.

Дополнительно деплой останавливается, если у прода имя compose-проекта не `ticketsbirmanatband`, у staging оно
такое же, как у прода, или на staging не тестовый шлюз банка. Скрипты проверены локально с подставным docker, на
сервере ещё нет.

## Шаг 3. Переключение (порядок важен)

- [ ] Прогнать локально lint, typecheck, тесты и сборку: на текущем коде `bmb-tickets` CI ещё не запускался.
- [ ] Закоммитить шаг 2 в `bmb-tickets` и запушить. Деплоится только staging, прод остаётся на `bf2a844`.
- [ ] Проверить staging: мероприятие, бронь, тестовая оплата, билет, сканер. На проде `version.json` прежний.
- [ ] Обновить `bmb-tickets-PROD` до `bmb-tickets` (fast-forward) и запушить. Это первый деплой прода по
      новой схеме; код приложения тот же.
- [ ] Проверить прод: `/health`, афиша, аналитика в сборке, дамп создан.
- [ ] Защита `bmb-tickets-PROD`: только через PR, обязательный CI, без force-push (нужен kamran134).

## Как работать потом

1. Изменения → push в `bmb-tickets` → автоматически на staging → проверка.
2. PR `bmb-tickets` → `bmb-tickets-PROD`. На PR запускается `ci.yml` (lint, типы, тесты, сборка).
3. Мерж **обычным merge-коммитом, не squash**, иначе ветки разойдутся → автоматически на прод.

- **Срочная правка:** ветка от `bmb-tickets-PROD` → PR в неё → затем влить `bmb-tickets-PROD` в `bmb-tickets`.
- **Откат:** revert в `bmb-tickets-PROD` или Re-run прошлого успешного деплоя. Миграции назад не откатываются,
  поэтому удаление колонок делать отдельным релизом после того, как код перестал их читать.
