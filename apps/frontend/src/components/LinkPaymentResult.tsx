import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '../services/toast';
import { api } from '../services/api';
import type { PaymentRequestResult } from '../types';
import { formatPrice } from '../i18n/format';
import { copyText } from '../lib/clipboard';
import { TRANSFER_CARD_NUMBER } from '../lib/site';

/** How long the refresh hint is shown before the payment page opens. */
const PAGE_HINT_MS = 3000;

/** How long the copy button reports success before its usual label returns. */
const COPIED_LABEL_MS = 3000;

/**
 * Opens the payment page in a new tab. Browsers may refuse a tab that opens some time after
 * the click (Safari, in-app browsers), so the fallback is this tab.
 */
function openPaymentPage(url: string) {
  const tab = window.open('about:blank', '_blank');
  if (!tab) {
    window.location.assign(url);
    return;
  }
  tab.opener = null;
  tab.location.href = url;
}

type PaymentMethod = 'bank' | 'transfer';

const PAYMENT_METHODS: { id: PaymentMethod; labelKey: string }[] = [
  { id: 'bank', labelKey: 'linkCheckout.methodBank' },
  { id: 'transfer', labelKey: 'linkCheckout.methodTransfer' },
];

interface Props {
  result: PaymentRequestResult;
  currency: string;
  onReset: () => void;
}

/**
 * Shown after a payment request is created: the receipt reminder and the payment method choice.
 */
export function LinkPaymentResult({ result, currency, onReset }: Props) {
  const { t } = useTranslation();
  const [method, setMethod] = useState<PaymentMethod>('bank');

  const [opening, setOpening] = useState(false);

  // Number of successful copies shown on the button; 0 means the usual label. A repeat copy
  // changes it, which restarts the countdown.
  const [copyCount, setCopyCount] = useState(0);

  useEffect(() => {
    if (copyCount === 0) return;
    const timer = window.setTimeout(() => setCopyCount(0), COPIED_LABEL_MS);
    return () => window.clearTimeout(timer);
  }, [copyCount]);

  // The hint is shown first; the payment page opens when it goes away.
  useEffect(() => {
    if (!opening) return;
    const timer = window.setTimeout(() => {
      setOpening(false);
      openPaymentPage(result.paymentUrl);
    }, PAGE_HINT_MS);
    return () => window.clearTimeout(timer);
  }, [opening, result.paymentUrl]);

  const handlePay = () => {
    setOpening(true);
    // Not awaited: opening the payment page must never wait on our server. Sent on click, as
    // leaving this tab could cancel the request.
    api.markPaymentLinkOpened(result.id).catch(() => undefined);
  };

  const handleMethodChange = (next: PaymentMethod) => {
    setMethod(next);
    setOpening(false);
    setCopyCount(0);
  };

  const handleCopyCard = async () => {
    if (await copyText(TRANSFER_CARD_NUMBER)) setCopyCount(count => count + 1);
    else toast.error(t('linkCheckout.cardCopyFailed'));
  };

  return (
    <div className="space-y-5 text-center">
      <div role="alert" className="rounded-xl border-2 border-amber-400 bg-amber-50 p-4 text-left text-sm text-amber-900">
        <p className="font-semibold">{t('linkCheckout.keepReceiptTitle')}</p>
        <p className="mt-1">{t('linkCheckout.keepReceiptBody')}</p>
      </div>

      <div className="space-y-1">
        <p className="text-base uppercase text-gray-600">
          {t('linkCheckout.summary', {
            count: result.quantity,
            amount: formatPrice(Number(result.amount), currency),
          })}
        </p>
        <button type="button" onClick={onReset} className="text-sm text-brand hover:underline">
          {t('linkCheckout.another')}
        </button>
      </div>

      <fieldset className="space-y-2 text-left">
        <legend className="mb-2 text-sm font-medium text-gray-700">{t('linkCheckout.method')}</legend>
        {PAYMENT_METHODS.map(({ id, labelKey }) => (
          <label
            key={id}
            className="flex cursor-pointer items-center gap-3 py-1 text-sm text-gray-700"
          >
            <input
              type="radio"
              name="payment-method"
              className="h-4 w-4 shrink-0 accent-green-600"
              checked={method === id}
              onChange={() => handleMethodChange(id)}
              data-testid={`method-${id}`}
            />
            <span>{t(labelKey)}</span>
          </label>
        ))}
      </fieldset>

      {method === 'bank' ? (
        <>
          <button
            type="button"
            onClick={handlePay}
            disabled={opening}
            data-testid="open-payment"
            className="block w-full py-3 bg-green-600 text-white rounded-xl font-semibold hover:bg-green-700 disabled:opacity-50 transition-colors"
          >
            {t('linkCheckout.openPayment')}
          </button>
          {opening && (
            // !mt-0: the parent's space-y margin would push the overlay off the top edge.
            <div className="fixed inset-0 z-[80] !mt-0 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]">
              {/* The amber background is translucent in the dark theme, so it needs a solid base. */}
              <div className="w-full max-w-sm rounded-xl bg-white shadow-xl">
                <p role="status" className="rounded-xl border-2 border-amber-400 bg-amber-50 p-5 text-center font-semibold text-amber-900">
                  {t('linkCheckout.pageHint')}
                </p>
              </div>
            </div>
          )}
        </>
      ) : (
        <button
          type="button"
          onClick={() => void handleCopyCard()}
          data-testid="copy-card"
          className="relative block w-full py-3 bg-green-600 text-white rounded-xl font-semibold hover:bg-green-700 transition-colors"
        >
          {copyCount > 0 && (
            // Keyed by the count so that a repeat copy replays the flash.
            <span
              key={copyCount}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-xl bg-white/40 opacity-0 shadow-[0_0_24px_6px_rgb(74_222_128_/_0.8)] motion-safe:animate-copy-flash"
            />
          )}
          <span className="relative" aria-live="polite">{t(copyCount > 0 ? 'linkCheckout.cardCopied' : 'linkCheckout.copyCard')}</span>
        </button>
      )}
    </div>
  );
}
