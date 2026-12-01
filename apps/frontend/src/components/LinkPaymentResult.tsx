import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { QRCodeSVG } from 'qrcode.react';
import { toast } from '../services/toast';
import { api } from '../services/api';
import { translateApiError } from '../i18n/apiErrors';
import type { PaymentRequestResult } from '../types';
import { formatPrice } from '../i18n/format';
import { copyText } from '../lib/clipboard';
import { TRANSFER_CARD_NUMBER, WHATSAPP_DISPLAY, WHATSAPP_URL } from '../lib/site';

/** How long the hint stays after a tap, where there is no cursor to leave the button. */
const TAP_HINT_MS = 3000;

interface Props {
  result: PaymentRequestResult;
  buyerName: string;
  currency: string;
  onReset: () => void;
}

/**
 * Shown after a payment request is created: the QR and link to pay, the receipt reminder,
 * and the buyer's "I paid" claim. The claim only tells the admin to look for the receipt.
 */
export function LinkPaymentResult({ result, buyerName, currency, onReset }: Props) {
  const { t } = useTranslation();
  const [agreed, setAgreed] = useState(false);
  // Shown only while the cursor is over the locked button (or briefly after a tap).
  const [hintVisible, setHintVisible] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmedAt, setConfirmedAt] = useState<string | null>(null);
  const [error, setError] = useState('');

  const hoveringRef = useRef(false);
  const hintTimerRef = useRef<number>();

  useEffect(() => () => window.clearTimeout(hintTimerRef.current), []);

  const showHint = () => {
    window.clearTimeout(hintTimerRef.current);
    setHintVisible(true);
  };

  const hideHint = () => {
    window.clearTimeout(hintTimerRef.current);
    setHintVisible(false);
  };

  const handleCopyCard = async () => {
    if (await copyText(TRANSFER_CARD_NUMBER)) toast.success(t('linkCheckout.cardCopied'));
    else toast.error(t('linkCheckout.cardCopyFailed', { number: TRANSFER_CARD_NUMBER }));
  };

  const handleConfirm = async () => {
    if (confirming || confirmedAt) return;
    if (!agreed) {
      showHint();
      if (!hoveringRef.current) hintTimerRef.current = window.setTimeout(hideHint, TAP_HINT_MS);
      return;
    }
    setConfirming(true);
    setError('');
    try {
      const { buyerConfirmedAt } = await api.confirmPaymentRequest(result.id);
      setConfirmedAt(buyerConfirmedAt);
    } catch (err) {
      setError(translateApiError(err, 'linkCheckout.confirmFailed'));
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div className="space-y-5 text-center">
      <p className="text-sm text-gray-600">
        {t('linkCheckout.summary', {
          count: result.quantity,
          amount: formatPrice(Number(result.amount), currency),
          name: buyerName,
        })}
      </p>

      {!confirmedAt && (
        <div className="keep-white hidden sm:inline-block rounded-xl bg-white p-4">
          <QRCodeSVG value={result.paymentUrl} size={200} />
        </div>
      )}

      {!confirmedAt && (
        <>
        <a
          href={result.paymentUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => {
            // Not awaited: opening the payment page must never wait on our server.
            api.markPaymentLinkOpened(result.id).catch(() => undefined);
          }}
          className="block w-full py-3 bg-green-600 text-white rounded-xl font-semibold hover:bg-green-700 transition-colors"
        >
          {t('linkCheckout.openPayment')}
        </a>

        <div className="rounded-xl border-2 border-amber-400 bg-amber-50 p-4 text-left text-sm font-semibold text-amber-900">
          <p>{t('linkCheckout.pageHint')}</p>
          <button
            type="button"
            onClick={() => void handleCopyCard()}
            className="mt-1 text-left underline underline-offset-2 hover:no-underline"
          >
            {t('linkCheckout.copyCard', { last4: TRANSFER_CARD_NUMBER.slice(-4) })}
          </button>
        </div>
        <p className="-mt-2 text-sm text-gray-500">
          {t('linkCheckout.whatsappHint')}{' '}
          <a href={WHATSAPP_URL} target="_blank" rel="noreferrer" className="font-semibold text-green-400 hover:underline whitespace-nowrap">
            {WHATSAPP_DISPLAY}
          </a>
        </p>
        </>
      )}

      <div role="alert" className="rounded-xl border-2 border-amber-400 bg-amber-50 p-4 text-left text-sm text-amber-900">
        <p className="font-semibold">{t('linkCheckout.keepReceiptTitle')}</p>
        <p className="mt-1">{t('linkCheckout.keepReceiptBody')}</p>
      </div>

      {confirmedAt ? (
        <p role="status" className="rounded-xl bg-green-50 p-4 text-sm text-green-800">
          {t('linkCheckout.confirmedThanks')}
        </p>
      ) : (
        <div className="space-y-3 text-left">
          <label className="flex items-start gap-3 text-sm text-gray-700">
            <input
              type="checkbox"
              className={`mt-1 h-4 w-4 shrink-0 rounded accent-brand ${
                hintVisible ? 'motion-safe:animate-attention-glow motion-reduce:ring-2 motion-reduce:ring-red-500' : ''
              }`}
              checked={agreed}
              onChange={e => {
                setAgreed(e.target.checked);
                hideHint();
              }}
              data-testid="paid-checkbox"
            />
            <span>{t('linkCheckout.paidCheckbox')}</span>
          </label>

          {error && <div className="p-3 bg-red-50 text-red-700 rounded-lg text-sm">{error}</div>}

          {/* aria-disabled instead of disabled: a disabled button gets no clicks, so it could not explain itself. */}
          <div>
            <button
              type="button"
              onClick={() => void handleConfirm()}
              onPointerEnter={e => {
                if (e.pointerType !== 'mouse') return;
                hoveringRef.current = true;
                if (!agreed) showHint();
              }}
              onPointerLeave={e => {
                if (e.pointerType !== 'mouse') return;
                hoveringRef.current = false;
                hideHint();
              }}
              disabled={confirming}
              aria-disabled={!agreed}
              aria-describedby={hintVisible ? 'paid-confirm-hint' : undefined}
              data-testid="paid-button"
              className={`w-full py-3 bg-brand text-neutral-950 rounded-xl font-semibold transition-colors disabled:opacity-50 ${
                agreed ? 'hover:bg-brand-hover' : 'opacity-50 cursor-not-allowed'
              }`}
            >
              {confirming ? t('linkCheckout.confirming') : t('linkCheckout.paidButton')}
            </button>
            {hintVisible && (
              <div
                id="paid-confirm-hint"
                role="alert"
                className="mt-2 rounded-lg border border-brand bg-neutral-900 px-3 py-2 text-center text-sm text-neutral-50 shadow-lg"
              >
                {t('linkCheckout.paidConfirmHint')}
              </div>
            )}
          </div>
        </div>
      )}

      <button type="button" onClick={onReset} className="text-sm text-brand hover:underline">
        {t('linkCheckout.another')}
      </button>
    </div>
  );
}
