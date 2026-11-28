import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import PhoneInput, { isValidPhoneNumber } from 'react-phone-number-input';
import 'react-phone-number-input/style.css';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../services/api';
import { translateApiError } from '../i18n/apiErrors';
import { formatPrice } from '../i18n/format';
import type { PaymentRequestResult, Venue } from '../types';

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
  const [name, setName] = useState('');
  const [phone, setPhone] = useState<string | undefined>();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<PaymentRequestResult | null>(null);

  const maxTickets = venue.maxTickets ?? 0;
  const unitPrice = venue.linkTicketPrice ? Number(venue.linkTicketPrice) : null;
  const currency = venue.currency;

  if (maxTickets === 0) {
    return <p className="text-center text-gray-500 py-6">{t('linkCheckout.notOpen')}</p>;
  }

  const canSubmit = !!name.trim() && !!phone && isValidPhoneNumber(phone) && !submitting;
  const total = unitPrice !== null ? unitPrice * quantity : null;

  const setQty = (next: number) => setQuantity(Math.min(maxTickets, Math.max(1, next)));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || !phone) return;
    setSubmitting(true);
    setError('');
    try {
      const created = await api.createPaymentRequest({
        venueId: venue.id,
        name: name.trim(),
        phone,
        quantity,
      });
      setResult(created);
    } catch (err) {
      setError(translateApiError(err, 'linkCheckout.failed'));
    } finally {
      setSubmitting(false);
    }
  };

  if (result) {
    return (
      <div className="space-y-5 text-center">
        <p className="text-sm text-gray-600">
          {t('linkCheckout.summary', { count: result.quantity, name: name.trim() })}
        </p>

        <div className="keep-white inline-block rounded-xl bg-white p-4">
          <QRCodeSVG value={result.paymentUrl} size={200} />
        </div>

        <a
          href={result.paymentUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="block w-full py-3 bg-brand text-neutral-950 rounded-xl font-semibold hover:bg-brand-hover transition-colors"
        >
          {t('linkCheckout.openPayment')}
        </a>

        <div role="alert" className="rounded-xl border-2 border-amber-400 bg-amber-50 p-4 text-left text-sm text-amber-900">
          <p className="font-semibold">{t('linkCheckout.keepReceiptTitle')}</p>
          <p className="mt-1">{t('linkCheckout.keepReceiptBody')}</p>
        </div>

        <button
          type="button"
          onClick={() => setResult(null)}
          className="text-sm text-brand hover:underline"
        >
          {t('linkCheckout.another')}
        </button>
      </div>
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

      <div>
        <label htmlFor="link-name" className="block text-sm font-medium text-gray-700 mb-1">{t('register.yourName')}</label>
        <input
          id="link-name"
          data-testid="register-name"
          type="text"
          className="w-full border border-gray-300 rounded-lg px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
          value={name}
          onChange={e => setName(e.target.value)}
          required
        />
      </div>

      <div>
        <label htmlFor="link-phone" className="block text-sm font-medium text-gray-700 mb-1">{t('register.phoneLabel')}</label>
        <PhoneInput
          international
          defaultCountry="AZ"
          placeholder="XX XXX XX XX"
          value={phone}
          onChange={setPhone}
          limitMaxLength
          numberInputProps={{ id: 'link-phone', 'data-testid': 'register-phone' }}
          required
        />
        {!!phone && !isValidPhoneNumber(phone) && (
          <p className="text-xs text-red-500 mt-1">{t('register.phoneInvalid')}</p>
        )}
      </div>

      <button
        type="submit"
        data-testid="register-submit"
        disabled={!canSubmit}
        className="w-full py-3 bg-brand text-neutral-950 rounded-xl font-semibold hover:bg-brand-hover disabled:opacity-50 transition-colors"
      >
        {submitting ? t('linkCheckout.creating') : t('linkCheckout.pay')}
      </button>
    </form>
  );
}
