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

initAnalytics();

if (pathname === '/gift-cards' || pathname === '/gift-cards/') {
  renderApp(<GiftPage />);
} else if (legalPage) {
  renderApp(<LegalPage page={legalPage} />);
} else {
  renderApp(eventMatch ? <RegisterForm slug={decodeURIComponent(eventMatch[1])} /> : <Afisha />);
}
