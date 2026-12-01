import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../services/api';
import { translateApiError } from '../i18n/apiErrors';
import { formatPrice } from '../i18n/format';
import type { PaymentRequestResult, Venue } from '../types';
import { LinkPaymentResult } from './LinkPaymentResult';

interface Props {
  venue: Venue;
}

/**
 * Checkout for PAYMENT_PROVIDER=none. The buyer picks how many tickets (1..maxTickets),
 * the server returns the static link that pays for exactly that many, and the receipt
 * the buyer saves afterwards is the ticket itself.
 */
export function LinkCheckout({ venue }: Props) {
  const { t } = useTranslation();
  const [quantity, setQuantity] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<PaymentRequestResult | null>(null);

  const maxTickets = venue.maxTickets ?? 0;
  const unitPrice = venue.linkTicketPrice ? Number(venue.linkTicketPrice) : null;
  const currency = venue.currency;

  if (maxTickets === 0) {
    return <p className="text-center text-gray-500 py-6">{t('linkCheckout.notOpen')}</p>;
  }

  const total = unitPrice !== null ? unitPrice * quantity : null;

  const setQty = (next: number) => setQuantity(Math.min(maxTickets, Math.max(1, next)));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const created = await api.createPaymentRequest({ venueId: venue.id, quantity });
      setResult(created);
    } catch (err) {
      setError(translateApiError(err, 'linkCheckout.failed'));
    } finally {
      setSubmitting(false);
    }
  };

  if (result) {
    return (
      <LinkPaymentResult
        result={result}
        currency={currency}
        onReset={() => setResult(null)}
      />
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && <div className="p-3 bg-red-50 text-red-700 rounded-lg text-sm">{error}</div>}

      <div>
        <span className="block text-sm font-medium text-gray-700 mb-2">{t('linkCheckout.quantity')}</span>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setQty(quantity - 1)}
            disabled={quantity <= 1}
            aria-label={t('linkCheckout.decrease')}
            className="w-10 h-10 rounded-lg border border-gray-300 text-lg disabled:opacity-40"
          >
            −
          </button>
          <span className="w-8 text-center text-lg font-semibold" data-testid="link-quantity">
            {quantity}
          </span>
          <button
            type="button"
            onClick={() => setQty(quantity + 1)}
            disabled={quantity >= maxTickets}
            aria-label={t('linkCheckout.increase')}
            className="w-10 h-10 rounded-lg border border-gray-300 text-lg disabled:opacity-40"
          >
            +
          </button>
          <span className="text-xs text-gray-500">{t('linkCheckout.maxHint', { count: maxTickets })}</span>
        </div>
      </div>

      {total !== null && (
        <div className="flex justify-between items-center border-t pt-3">
          <span className="text-gray-600">{t('linkCheckout.total')}</span>
          <span className="text-2xl font-bold text-brand">{formatPrice(total, currency)}</span>
        </div>
      )}

      <button
        type="submit"
        data-testid="register-submit"
        disabled={submitting}
        className="w-full py-3 bg-green-600 text-white rounded-xl font-semibold hover:bg-green-700 disabled:opacity-50 transition-colors"
      >
        {submitting ? t('linkCheckout.creating') : t('linkCheckout.pay')}
      </button>
    </form>
  );
}
