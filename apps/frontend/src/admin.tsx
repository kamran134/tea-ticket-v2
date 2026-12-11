import { AdminScanner } from './components/AdminScanner';
import { UpdateBanner } from './components/scanner/UpdateBanner';
import { registerScannerServiceWorker } from './lib/appVersion';
import { renderApp } from './renderApp';

registerScannerServiceWorker();

renderApp(
  <>
    <AdminScanner />
    <UpdateBanner />
  </>,
);
