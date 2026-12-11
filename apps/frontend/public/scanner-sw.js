// Service worker of the installable door scanner (scope /admin).
//
// It deliberately caches nothing: the scanner must always run the latest code and the
// live ticket state, and a stale cached app at the door is worse than none. Its jobs are
// to make the scanner installable and to show a clear page instead of the browser's
// error screen when the phone has no connection. New versions are announced by the
// page itself (it polls /version.json), not by this worker.

const OFFLINE_PAGE = `<!DOCTYPE html>
<html lang="ru"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Нет связи</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
       background:#111827;color:#e5e7eb;font-family:system-ui,sans-serif;text-align:center;padding:24px}
  button{margin-top:20px;padding:14px 28px;border:0;border-radius:12px;background:#d4af37;
         color:#111;font-size:16px;font-weight:600}
</style></head>
<body><div><h1 style="font-size:22px">Нет связи с интернетом</h1>
<p>Сканеру нужен интернет, чтобы проверять билеты.</p>
<button onclick="location.reload()">Повторить</button></div></body></html>`;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(
    fetch(event.request).catch(
      () => new Response(OFFLINE_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    ),
  );
});
