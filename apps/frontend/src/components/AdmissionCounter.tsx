import { useTranslation } from 'react-i18next';
import { formatPrice, type Zone } from '../types';

/** Mirrors the backend's per-order cap (services/cart-plan.ts MAX_SLOTS_PER_ORDER). */
const MAX_TICKETS_PER_ORDER = 50;

interface Props {
  zone: Zone;
  limit?: number;
  currency: string;
  quantity: number;
  onChange: (quantity: number) => void;
}

/** Ticket counter of a general-admission event: shown instead of the seat map. */
export function AdmissionCounter({ zone, limit = MAX_TICKETS_PER_ORDER, currency, quantity, onChange }: Props) {
  const { t } = useTranslation();
  const available = Math.max(0, zone.available ?? 0);
  const max = Math.min(available, limit, MAX_TICKETS_PER_ORDER);

  if (max === 0) {
    return (
      <div data-testid="admission-sold-out" className="rounded-xl border-2 border-gray-100 bg-gray-50 px-4 py-3 text-center text-gray-500">
        {t('register.soldOut')}
      </div>
    );
  }

  // The buyer always sees how many tickets are still on sale, not only when stock runs low.
  const hint = quantity >= max
    ? t('quantityModal.maxAvailable', { max })
    : t('quantityModal.available', { max: available });

  return (
    <div>
      <span className="block text-sm font-medium text-gray-700 mb-2">{t('register.ticketCount')}</span>
      <div className="flex items-center justify-between gap-3 rounded-xl border-2 border-gray-200 px-4 py-3">
        <span className="text-sm text-gray-500">
          {t('quantityModal.perTicket', { price: formatPrice(zone.price, currency) })}
        </span>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            data-testid="quantity-minus"
            onClick={() => onChange(Math.max(1, quantity - 1))}
            disabled={quantity <= 1}
            aria-label={t('register.decrease')}
            className="w-10 h-10 rounded-full bg-gray-100 hover:bg-gray-200 text-xl font-bold text-gray-700 disabled:opacity-40 transition-colors"
          >
            −
          </button>
          <span data-testid="quantity-value" className="w-8 text-center text-xl font-bold text-gray-800">
            {quantity}
          </span>
          <button
            type="button"
            data-testid="quantity-plus"
            onClick={() => onChange(Math.min(max, quantity + 1))}
            disabled={quantity >= max}
            aria-label={t('register.increase')}
            className="w-10 h-10 rounded-full bg-gray-100 hover:bg-gray-200 text-xl font-bold text-gray-700 disabled:opacity-40 transition-colors"
          >
            +
          </button>
        </div>
      </div>
      {hint && <p className="text-xs text-gray-400 mt-1">{hint}</p>}
    </div>
  );
}
