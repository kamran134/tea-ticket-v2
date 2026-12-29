import { downloadGuests } from './services/api';
import { GiftPage } from './components/GiftPage';
import { Afisha } from './components/Afisha';
import { LegalPage } from './components/LegalPage';
import { RegisterForm } from './components/RegisterForm';
import { legalPageByPath } from './legal/pages';
import { initAnalytics } from './lib/analytics';
import { renderApp } from './renderApp';

const pathname = window.location.pathname;
const legalPage = legalPageByPath(pathname);
const eventMatch = pathname.match(/^\/e\/([^/]+)\/?$/);

const guestToken = window.location.hash.match(/^#guests=([a-zA-Z0-9_-]{43})$/)?.[1];
if (!guestToken) initAnalytics();

if (guestToken) {
  const root = document.getElementById('root')!;
  root.textContent = 'Готовим список гостей…';
  document.documentElement.classList.add('app-ready');
  downloadGuests('download', { token: guestToken }).then(() => {
    root.textContent = 'Список гостей передан для скачивания.';
  }).catch(err => { root.textContent = err.message; });
} else if (pathname === '/gift-cards' || pathname === '/gift-cards/') {
  renderApp(<GiftPage />);
} else if (legalPage) {
  renderApp(<LegalPage page={legalPage} />);
} else {
  renderApp(eventMatch ? <RegisterForm slug={decodeURIComponent(eventMatch[1])} /> : <Afisha />);
}
