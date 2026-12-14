import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { answerConsent, needsConsentAnswer, onConsentSettingsOpen } from '../lib/analytics';

/** Asks visitors from Europe before any analytics is loaded; renders nothing for others. */
export function CookieConsent() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(needsConsentAnswer);

  useEffect(() => onConsentSettingsOpen(() => setOpen(true)), []);

  if (!open) return null;

  const answer = (consent: 'granted' | 'denied') => {
    setOpen(false);
    answerConsent(consent);
  };

  // Both answers look the same on purpose: refusing must be as easy as accepting.
  const buttonClass =
    'flex-1 sm:flex-none px-5 py-2.5 rounded-xl border border-brand text-sm font-semibold text-brand hover:bg-brand/10 transition-colors';

  return (
    <section
      aria-label={t('cookies.title')}
      data-testid="cookie-consent"
      className="fixed inset-x-0 bottom-0 z-40 p-3 sm:p-4"
    >
      <div className="mx-auto max-w-3xl bg-white border border-gray-200 rounded-2xl shadow-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center gap-4">
        <p className="text-sm text-gray-700">
          {t('cookies.text')}{' '}
          <a href="/privacy-policy" className="text-brand underline underline-offset-2">
            {t('cookies.more')}
          </a>
        </p>
        <div className="flex gap-2 shrink-0">
          <button type="button" onClick={() => answer('denied')} className={buttonClass}>
            {t('cookies.decline')}
          </button>
          <button type="button" onClick={() => answer('granted')} className={buttonClass}>
            {t('cookies.accept')}
          </button>
        </div>
      </div>
    </section>
  );
}
