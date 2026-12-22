import type { AdmissionSettings, Zone } from '../types';

/** Form state of the "no seat selection" block; numbers stay strings while typed. */
export interface GeneralAdmissionForm {
  enabled: boolean;
  price: string;
  capacity: string;
}

export const emptyGeneralAdmission = (): GeneralAdmissionForm => ({ enabled: false, price: '', capacity: '' });

/** Fills the form from the venue's admission zone (GET /zones returns only it in this mode). */
export function generalAdmissionFromZone(enabled: boolean, zone: Zone | undefined): GeneralAdmissionForm {
  return {
    enabled,
    price: zone ? String(zone.price) : '',
    capacity: zone ? String(zone.capacity) : '',
  };
}

export type GeneralAdmissionPayload =
  | { ok: true; value: { generalAdmission: boolean; admission?: AdmissionSettings } }
  | { ok: false; error: string };

/** Validates the block; price and count are sent only while the mode is on. */
export function generalAdmissionPayload(form: GeneralAdmissionForm): GeneralAdmissionPayload {
  if (!form.enabled) return { ok: true, value: { generalAdmission: false } };
  const price = Number(form.price.replace(',', '.'));
  const capacity = Number(form.capacity);
  if (!Number.isFinite(price) || price <= 0) {
    return { ok: false, error: 'Укажите цену билета больше нуля' };
  }
  if (!Number.isInteger(capacity) || capacity <= 0) {
    return { ok: false, error: 'Укажите количество билетов — целое число больше нуля' };
  }
  return { ok: true, value: { generalAdmission: true, admission: { price, capacity } } };
}

interface Props {
  value: GeneralAdmissionForm;
  onChange: (value: GeneralAdmissionForm) => void;
  currency: string;
  /** Tickets already booked or sold: the count cannot go below it. */
  sold?: number;
  compact?: boolean;
  hideToggle?: boolean;
}

/**
 * "No seat selection" checkbox for the event form. When ticked, the event page shows a
 * ticket counter instead of the seat map; the price and total count are set here.
 */
export function GeneralAdmissionFields({ value, onChange, currency, sold = 0, compact = false, hideToggle }: Props) {
  const inputClass = compact
    ? 'border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm w-full focus:outline-none focus:ring-1 focus:ring-brand/40'
    : 'w-full border border-gray-300 rounded-lg px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand';

  return (
    <div className="space-y-2">
      {!hideToggle && <label className="flex items-start gap-2 text-sm text-gray-700">
        <input
          type="checkbox"
          className="h-4 w-4 mt-0.5"
          checked={value.enabled}
          onChange={e => onChange({ ...value, enabled: e.target.checked })}
        />
        <span>
          Без выбора мест: покупатель выбирает только количество билетов
          {!compact && (
            <span className="block text-xs text-gray-400">
              Вместо схемы зала на странице счётчик. Оплата и бронь — как обычно. Схема зала для этого мероприятия не используется.
            </span>
          )}
        </span>
      </label>}
      {value.enabled && (
        <div className="grid grid-cols-2 gap-2 pl-6">
          <label className="block">
            <span className="block text-xs text-gray-400 mb-1">Цена билета, {currency}</span>
            <input
              type="number"
              inputMode="decimal"
              min="0.01"
              step="0.01"
              required
              className={inputClass}
              value={value.price}
              onChange={e => onChange({ ...value, price: e.target.value })}
            />
          </label>
          <label className="block">
            <span className="block text-xs text-gray-400 mb-1">Всего билетов</span>
            <input
              type="number"
              inputMode="numeric"
              min={Math.max(1, sold)}
              step="1"
              required
              className={inputClass}
              value={value.capacity}
              onChange={e => onChange({ ...value, capacity: e.target.value })}
            />
          </label>
          {sold > 0 && (
            <p className="col-span-2 text-xs text-gray-400">Уже продано и забронировано: {sold}</p>
          )}
        </div>
      )}
    </div>
  );
}
