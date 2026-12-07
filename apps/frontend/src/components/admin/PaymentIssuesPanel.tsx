import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../services/api';
import { toast } from '../../services/toast';
import { formatPrice } from '../../types';
import type { PaymentIssue } from '../../types';

interface PaymentIssuesPanelProps {
  currency: string;
  /** Whether the admin may refund a payment of this event (null: event unknown). */
  canRefund: (venueId: string | null) => boolean;
  /** Bump to reload, e.g. together with the ticket list. */
  refreshKey: number;
}

const REASONS: Record<string, string> = {
  HOLD_EXPIRED: 'Оплачено после окончания брони — места уже освобождены',
  AMOUNT_MISMATCH: 'Сумма в банке не совпала с суммой заказа',
};

function reasonOf(issue: PaymentIssue): string {
  if (issue.pendingRefund) return 'Возврат отправлен, банк не ответил — сверяется автоматически';
  return (issue.failureCode && REASONS[issue.failureCode])
    ?? 'Оплата пришла, но билеты подтвердить не удалось (места заняты или заказ изменён)';
}

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('ru-RU', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

/**
 * Card payments that took money without a confirmed booking, and refunds stuck on
 * an unknown bank outcome. Without this list such a payment was invisible in the
 * admin: the buyer was charged, had no ticket, and nobody knew.
 */
export function PaymentIssuesPanel({ currency, canRefund, refreshKey }: PaymentIssuesPanelProps) {
  const [issues, setIssues] = useState<PaymentIssue[]>([]);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(() => {
    api.getPaymentIssues()
      .then(setIssues)
      .catch(() => setIssues([]));
  }, []);

  useEffect(load, [load, refreshKey]);

  const refund = async (issue: PaymentIssue) => {
    setBusyId(issue.paymentId);
    try {
      const result = await api.refundReviewPayment(issue.paymentId);
      toast.success(`Возврат ${formatPrice(Number(result.amount), currency)} проведён банком`);
    } catch (err) {
      toast.error(err instanceof ApiError || err instanceof Error ? err.message : 'Не удалось оформить возврат');
    } finally {
      setBusyId(null);
      setConfirmingId(null);
      load();
    }
  };

  if (issues.length === 0) return null;

  return (
    <div className="border border-amber-300 bg-amber-50 rounded-xl p-4 space-y-3" data-testid="payment-issues">
      <div>
        <h3 className="font-semibold text-amber-900">Оплаты, требующие внимания ({issues.length})</h3>
        <p className="text-xs text-amber-800">
          Деньги списаны, но билет не выдан. Свяжитесь с покупателем и верните деньги или продайте места вручную.
        </p>
      </div>

      {issues.map(issue => {
        const remaining = Number(issue.amount) - Number(issue.refundedAmount);
        const refundable = canRefund(issue.venue?.id ?? null) && !issue.pendingRefund && issue.status === 'REQUIRES_REVIEW' && remaining > 0;
        return (
          <div key={issue.paymentId} className="bg-white rounded-lg p-3 text-sm space-y-1" data-testid="payment-issue">
            <div className="flex justify-between gap-2">
              <span className="font-medium text-gray-800">
                {issue.buyer?.name ?? 'Покупатель неизвестен'}
                {issue.venue && <span className="font-normal text-gray-500"> · {issue.venue.name}</span>}
              </span>
              <span className="font-semibold text-gray-800 whitespace-nowrap">
                {formatPrice(Number(issue.amount), currency)}
              </span>
            </div>
            {issue.buyer && (
              <div className="text-xs text-gray-500">
                {issue.buyer.phone}{issue.buyer.email ? ` · ${issue.buyer.email}` : ''}
              </div>
            )}
            <div className="text-xs text-amber-800">{reasonOf(issue)}</div>
            <div className="text-xs text-gray-400">
              Заказ в банке {issue.providerPaymentId ?? '—'} · оплачен {formatTime(issue.paidAt)}
              {Number(issue.refundedAmount) > 0 && ` · возвращено ${formatPrice(Number(issue.refundedAmount), currency)}`}
            </div>

            {refundable && (
              confirmingId === issue.paymentId ? (
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => { void refund(issue); }}
                    className="px-3 py-1.5 text-xs text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-50"
                    data-testid="payment-issue-refund-confirm"
                  >
                    {busyId === issue.paymentId ? 'Отправка…' : `Вернуть ${formatPrice(remaining, currency)}`}
                  </button>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => setConfirmingId(null)}
                    className="px-3 py-1.5 text-xs text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200 disabled:opacity-50"
                  >
                    Отмена
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmingId(issue.paymentId)}
                  className="mt-1 px-3 py-1.5 text-xs text-red-700 bg-red-50 rounded-lg hover:bg-red-100"
                  data-testid="payment-issue-refund"
                >
                  Вернуть деньги
                </button>
              )
            )}
          </div>
        );
      })}
    </div>
  );
}
