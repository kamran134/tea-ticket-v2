import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../services/api';
import { toast } from '../../services/toast';
import { formatPrice } from '../../types';
import type { PaymentRequestRow, Venue } from '../../types';

interface Props {
  venues: Venue[];
}

/**
 * Buyer requests made through the link checkout (PAYMENT_PROVIDER=none). Nothing is
 * reserved in the database, so this list is what the admin matches against receipts at the door.
 */
export function PaymentRequestsTab({ venues }: Props) {
  const [venueId, setVenueId] = useState('');
  const [rows, setRows] = useState<PaymentRequestRow[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!venueId && venues.length > 0) setVenueId(venues[0].id);
  }, [venues, venueId]);

  const load = useCallback(async (id: string) => {
    if (!id) return;
    setLoading(true);
    try {
      setRows(await api.getPaymentRequests(id));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Не удалось загрузить заявки');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(venueId);
  }, [venueId, load]);

  const venue = venues.find(v => v.id === venueId);
  const currency = venue?.currency ?? '₼';
  // Contacts are no longer collected; the columns appear only for events with older requests.
  const hasContacts = rows.some(r => r.name || r.phone);
  // Buyers no longer confirm the payment on the site; the column appears only for older claims.
  const hasClaims = rows.some(r => r.buyerConfirmedAt);
  const totals = useMemo(() => rows.reduce(
    (acc, r) => ({
      tickets: acc.tickets + r.quantity,
      amount: acc.amount + Number(r.amount),
    }),
    { tickets: 0, amount: 0 },
  ), [rows]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <select
          className="border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/40"
          value={venueId}
          onChange={e => setVenueId(e.target.value)}
          aria-label="Мероприятие"
        >
          {venues.map(v => (
            <option key={v.id} value={v.id}>{v.name}</option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => void load(venueId)}
          disabled={loading || !venueId}
          className="px-3 py-2 text-sm rounded-lg border border-gray-300 hover:border-brand disabled:opacity-50"
        >
          {loading ? 'Загрузка…' : 'Обновить'}
        </button>
      </div>

      <p className="text-sm text-gray-600">
        Заявок: <b>{rows.length}</b> · Билетов: <b>{totals.tickets}</b> · Сумма:{' '}
        <b>{formatPrice(totals.amount, currency)}</b>
      </p>

      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="text-left text-gray-500 border-b">
              <th className="py-2 pr-4 font-medium">Время</th>
              {hasContacts && <th className="py-2 pr-4 font-medium">Имя</th>}
              {hasContacts && <th className="py-2 pr-4 font-medium">Телефон</th>}
              <th className="py-2 pr-4 font-medium">Билетов</th>
              <th className="py-2 pr-4 font-medium">Сумма</th>
              <th className="py-2 pr-4 font-medium">Открыл оплату</th>
              {hasClaims && <th className="py-2 pr-4 font-medium">Подтвердил оплату</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id} className="border-b last:border-0">
                <td className="py-2 pr-4 whitespace-nowrap">{new Date(r.createdAt).toLocaleString('ru-RU')}</td>
                {hasContacts && <td className="py-2 pr-4">{r.name ?? '—'}</td>}
                {hasContacts && <td className="py-2 pr-4 whitespace-nowrap">{r.phone ?? '—'}</td>}
                <td className="py-2 pr-4">{r.quantity}</td>
                <td className="py-2 pr-4 whitespace-nowrap">{formatPrice(Number(r.amount), currency)}</td>
                <td className="py-2 pr-4 whitespace-nowrap">
                  {r.linkOpenedAt
                    ? <span>{new Date(r.linkOpenedAt).toLocaleString('ru-RU')}</span>
                    : <span className="text-gray-400">—</span>}
                </td>
                {hasClaims && (
                  <td className="py-2 pr-4 whitespace-nowrap">
                    {r.buyerConfirmedAt
                      ? <span className="text-green-700">{new Date(r.buyerConfirmedAt).toLocaleString('ru-RU')}</span>
                      : <span className="text-gray-400">—</span>}
                  </td>
                )}
              </tr>
            ))}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={4 + (hasContacts ? 2 : 0) + (hasClaims ? 1 : 0)} className="py-6 text-center text-gray-400">Заявок пока нет</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
