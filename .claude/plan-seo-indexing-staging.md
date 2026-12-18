# План: отключить индексацию только на staging.birmanat.band

Цель: staging не индексируется и не находится поиском. SEO-функции (OG, canonical, JSON-LD) сохраняются.
Prod не меняется: robots.txt, sitemap, meta и canonical остаются прежними.

- [x] Backend: переменная SEO_INDEXING_ENABLED (обязательная, без значения по умолчанию)
- [x] Backend: robots-мета `noindex, nofollow` на всех страницах, когда индексация выключена
- [x] Backend: sitemap.xml отдаёт 404, когда индексация выключена
- [x] Backend: заголовок X-Robots-Tag на всех ответах, когда индексация выключена
- [x] Frontend: сборочный скрипт (robots.txt, meta в index.html, заголовок nginx) для staging
- [x] nginx: подключение заголовка X-Robots-Tag в HTML-локациях
- [x] CI/CD: staging = false, production = true, tea-ticket.com (dev) = true (поведение без изменений)
- [x] docker-compose и .env.example: переменная прописана
- [x] Тесты
