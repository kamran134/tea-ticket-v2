import { useState } from 'react';
import { api, ApiError } from '../../services/api';
import { toast } from '../../services/toast';
import { formatPrice } from '../../types';
import type { Ticket } from '../../types';

interface RefundDialogProps {
  tickets: Ticket[];
  currency: string;
  onClose: () => void;
  onRefunded: () => void;
}

function errMsg(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return err instanceof Error ? err.message : 'Не удалось оформить возврат';
}

export function RefundDialog({ tickets, currency, onClose, onRefunded }: RefundDialogProps) {
  // Guests who already came in can be refunded too, but are never preselected (unless they
  // are all there is) and always need a second, explicit confirmation.
  const refundable = tickets.filter(t => t.status === 'CONFIRMED');
  const [selected, setSelected] = useState<Set<string>>(() => {
    const notUsed = refundable.filter(t => !t.checkedIn);
    return new Set((notUsed.length > 0 ? notUsed : refundable).map(t => t.id));
  });
  const [submitting, setSubmitting] = useState(false);
  const [confirmingCheckedIn, setConfirmingCheckedIn] = useState(false);

  const chosen = refundable.filter(t => selected.has(t.id));
  const chosenCheckedIn = chosen.filter(t => t.checkedIn);
  const amount = chosen.reduce((sum, t) => sum + t.price, 0);
  const leavingSome = tickets.some(t => t.status === 'CONFIRMED' && !selected.has(t.id));

  const toggle = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submit = async () => {
    if (chosen.length === 0 || submitting) return;
    if (chosenCheckedIn.length > 0 && !confirmingCheckedIn) {
      setConfirmingCheckedIn(true);
      return;
    }
    setSubmitting(true);
    try {
      const result = await api.refundTickets(
        tickets[0].id,
        chosen.map(t => t.id),
        chosenCheckedIn.length > 0,
      );
      const shown = formatPrice(Number(result.amount), currency);
      toast.success(
        result.partial
          ? `Возврат ${shown} отправлен в банк. Остальные билеты группы действительны.`
          : `Возврат ${shown} отправлен в банк. Билет больше не действует.`,
      );
      onRefunded();
      onClose();
    } catch (err) {
      toast.error(errMsg(err));
      setSubmitting(false);
      setConfirmingCheckedIn(false);
    }
  };

  if (confirmingCheckedIn) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={submitting ? undefined : onClose} />
        <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-6 space-y-4" data-testid="refund-checked-in-confirm">
          <h3 className="text-lg font-semibold text-gray-800">Гость уже прошёл на концерт</h3>
          <p className="text-sm text-gray-600">
            {chosenCheckedIn.length === 1
              ? `По билету «${chosenCheckedIn[0].name}» уже прошли на вход.`
              : `По ${chosenCheckedIn.length} билетам уже прошли на вход: ${chosenCheckedIn.map(t => t.name).join(', ')}.`}
            {' '}Деньги всё равно вернутся на карту. Отменить возврат потом будет нельзя.
          </p>
          <div className="text-sm font-semibold text-gray-800">К возврату: {formatPrice(amount, currency)}</div>
          <div className="flex gap-3 justify-end pt-1">
            <button
              type="button"
              onClick={() => setConfirmingCheckedIn(false)}
              disabled={submitting}
              className="px-4 py-2 text-sm text-gray-600 bg-gray-100 rounded-xl hover:bg-gray-200 transition-colors disabled:opacity-50"
            >
              Назад
            </button>
            <button
              type="button"
              onClick={() => { void submit(); }}
              data-testid="refund-checked-in-submit"
              disabled={submitting}
              className="px-4 py-2 text-sm text-white rounded-xl transition-colors font-semibold bg-red-600 hover:bg-red-700 disabled:opacity-50"
            >
              {submitting ? 'Отправка…' : 'Да, вернуть деньги'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={submitting ? undefined : onClose} />
      <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm max-h-[calc(100dvh-2rem)] flex flex-col p-6 gap-4" data-testid="refund-dialog">
        <h3 className="text-lg font-semibold text-gray-800">Возврат денег</h3>
        <p className="text-sm text-gray-600">
          Сумма вернётся на карту, которой оплатили заказ.
          {refundable.length > 1 && ' Снимите отметку, чтобы вернуть только часть группы.'}
        </p>

        <div className="space-y-2 min-h-0 overflow-y-auto overscroll-contain -mr-2 pr-2">
          {refundable.map(t => (
            <label key={t.id} className="flex items-start gap-2 text-sm text-gray-800">
              <input
                type="checkbox"
                className="mt-1"
                checked={selected.has(t.id)}
                onChange={() => toggle(t.id)}
                data-testid={`refund-ticket-${t.id}`}
                disabled={submitting || refundable.length === 1}
              />
              <span>
                <span className="font-medium">{t.name}</span>
                <span className="block text-xs text-gray-400">
                  {t.zoneName}
                  {t.seatNumber != null ? ` · ${t.seatNumber}` : ''}
                  {' · '}{formatPrice(t.price, currency)}
                </span>
                {t.checkedIn && (
                  <span className="block text-xs text-amber-700">Уже прошёл на концерт</span>
                )}
              </span>
            </label>
          ))}
        </div>

        <div className="text-sm font-semibold text-gray-800">
          К возврату: {formatPrice(amount, currency)}
          {leavingSome && <span className="font-normal text-gray-500"> · частичный</span>}
        </div>

        <div className="flex gap-3 justify-end pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2 text-sm text-gray-600 bg-gray-100 rounded-xl hover:bg-gray-200 transition-colors disabled:opacity-50"
          >
            Отмена
          </button>
          <button
            type="button"
            onClick={() => { void submit(); }}
            data-testid="refund-submit"
            disabled={submitting || chosen.length === 0}
            className="px-4 py-2 text-sm text-white rounded-xl transition-colors font-semibold bg-red-600 hover:bg-red-700 disabled:opacity-50"
          >
            {submitting ? 'Отправка…' : 'Вернуть'}
          </button>
        </div>
      </div>
    </div>
  );
}
