import { useTranslation } from 'react-i18next';
import { EMAIL, WHATSAPP_DISPLAY, WHATSAPP_URL } from '../lib/site';

/** The single help line of the link checkout: WhatsApp and email together. */
export function CheckoutSupport({ className = '' }: { className?: string }) {
  const { t } = useTranslation();

  return (
    <p className={`text-sm text-gray-500 text-center ${className}`.trim()}>
      {t('linkCheckout.supportHint')}{' '}
      <a href={WHATSAPP_URL} target="_blank" rel="noreferrer" className="font-semibold text-green-400 hover:underline whitespace-nowrap">
        {WHATSAPP_DISPLAY}
      </a>{' '}
      {t('linkCheckout.supportOrEmail')}{' '}
      <a href={`mailto:${EMAIL}`} className="text-brand hover:underline break-all">
        {EMAIL}
      </a>
    </p>
  );
}
