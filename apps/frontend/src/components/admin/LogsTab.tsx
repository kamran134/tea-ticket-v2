import { useEffect, useMemo, useState } from 'react';
import { api } from '../../services/api';
import { toast } from '../../services/toast';
import { bakuDate, cells, columns, contactMatch, csvLine, deliveryLabel, exportCells, exportColumns } from '../../lib/adminLogs';
import type { LogEntry } from '../../types';

const categories = {
  all: 'Все события', payments: 'Оплаты', refunds: 'Возвраты', tickets: 'Билеты',
  checkins: 'Проходы', emails: 'Письма', admin: 'Действия администраторов',
};
const field = 'block w-full mt-1 rounded-lg bg-white border border-gray-300 px-3 py-2 text-sm';
const button = 'rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50';
type Cursor = Pick<LogEntry, 'time' | 'key'>;
const tableHeaders = [columns[0], columns[1], 'Покупатель', ...columns.slice(2)];

function BuyerCell({ row, anchor, open }: { row: LogEntry; anchor?: LogEntry; open: () => void }) {
  const buyer = row.buyer;
  if (!buyer) return <>—</>;
  const digits = buyer.phone?.replace(/\D/g, '');
  const label = buyer.name || (buyer.email ? 'Покупатель' : buyer.phone ? 'Контакт' : 'Заказ');
  return (
    <div className="space-y-1 text-xs">
      <button type="button" onClick={open} className="text-left text-sm font-medium underline underline-offset-2 break-words">
        {label}
      </button>
      {anchor && <div className="text-indigo-700">{contactMatch(anchor, row)}</div>}
      {digits && <div>{anchor ? buyer.phone : '••• ' + digits.slice(-4)}</div>}
      {buyer.email && <div className="break-all">{anchor ? buyer.email : buyer.email.replace(/^(.).*@/, '$1•••@')}</div>}
      {buyer.delivery && <div className={buyer.delivery === 'DELIVERED' ? 'text-green-700' : 'text-gray-600'}>
        {deliveryLabel(buyer.delivery)}
      </div>}
      {anchor && buyer.recipient && buyer.recipient !== buyer.email &&
        <div className="break-all">Отправлено на {buyer.recipient}</div>}
      {buyer.flags.map(flag => <div key={flag} className={'rounded px-1.5 py-0.5 ' +
        (flag.startsWith('Оплатил') || flag.startsWith('Позже') ? 'bg-green-50 text-green-800' : 'bg-amber-50 text-amber-900')}>
        {flag}
      </div>)}
    </div>
  );
}

export function LogsTab() {
  const [filters, setFilters] = useState(() => ({ from: bakuDate(6), to: bakuDate(), category: 'all', search: '', venue: '' }));
  const [draft, setDraft] = useState(filters);
  const [history, setHistory] = useState<Cursor[]>([]);
  const [page, setPage] = useState<{ entries: LogEntry[]; more: boolean }>();
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [personal, setPersonal] = useState(false);
  const [anchor, setAnchor] = useState<LogEntry>();
  const [savedHistory, setSavedHistory] = useState<Cursor[]>([]);
  const related = anchor?.checkout;

  function showBuyer(row: LogEntry) {
    if (!anchor) setSavedHistory(history);
    setAnchor(row);
    setHistory([]);
  }

  const buyerFilters = useMemo(() => related ? {
    from: '2017-01-01', to: bakuDate(), category: 'all', search: '', venue: '', related,
  } : undefined, [related]);

  useEffect(() => {
    let active = true;
    setPage(undefined);
    setError('');
    api.getLogs(buyerFilters ?? filters, history[history.length - 1]).then(result => {
      if (active) setPage(result);
    }).catch(() => {
      if (active) setError('Не удалось загрузить логи. Повторите запрос.');
    });
    return () => { active = false; };
  }, [filters, history, buyerFilters]);

  async function download() {
    setExporting(true);
    try {
      const query = buyerFilters ?? draft;
      const chunks = ['\uFEFF', csvLine(exportColumns(personal))];
      let cursor: Cursor | undefined;
      while (true) {
        const result = await api.getLogs(query, cursor, 500);
        chunks.push(result.entries.map(row => csvLine(exportCells(row, personal))).join(''));
        if (!result.more) break;
        cursor = result.entries[result.entries.length - 1];
      }
      if (chunks.length === 3 && !chunks[2]) return toast.error('Нет записей для выгрузки');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob(chunks, { type: 'text/csv;charset=utf-8' }));
      link.download = 'logs-' + (related ? 'buyer' : query.category) + (personal ? '-contacts' : '') +
        '-' + query.from + '-' + query.to + '.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch {
      toast.error('Не удалось выгрузить логи');
    } finally {
      setExporting(false);
    }
  }

  const valid = draft.from && draft.to && draft.from <= draft.to;
  return (
    <section className="space-y-4 min-w-0">
      {anchor ? <div className="rounded-xl bg-white shadow-sm p-4 space-y-2 text-sm break-words">
        <button type="button" className="text-indigo-700" onClick={() => {
          setAnchor(undefined);
          setHistory(savedHistory);
        }}>← Вернуться к логам</button>
        <h3 className="text-lg font-semibold">{anchor.buyer?.name || 'История заказа'}</h3>
        <div>{[anchor.buyer?.phone, anchor.buyer?.email].filter(Boolean).join(' · ')}</div>
        <div>Заказ {anchor.checkout}</div>
        <p className="text-xs text-gray-600">Вся история по совпадению телефона или email. Контакты могут быть общими.
          Отметки о повторных заказах учитывают только одно мероприятие.</p>
        <button type="button" className="underline" onClick={() => setHistory([])}>Обновить</button>
      </div> : <form className="bg-white rounded-xl shadow-sm p-4 flex flex-wrap items-end gap-3 text-sm" onSubmit={e => {
        e.preventDefault();
        setFilters({ ...draft });
        setHistory([]);
      }}>
        <label>С<input type="date" required min="2017-01-01" className={field} value={draft.from}
          onChange={e => setDraft({ ...draft, from: e.target.value })} /></label>
        <label>По включительно<input type="date" required min={draft.from} className={field} value={draft.to}
          onChange={e => setDraft({ ...draft, to: e.target.value })} /></label>
        <label>Категория<select className={field} value={draft.category} onChange={e => setDraft({ ...draft, category: e.target.value })}>
          {Object.entries(categories).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        <label className="flex-1 min-w-48">Мероприятие
          <input type="search" className={field} maxLength={150} placeholder="Название или slug" value={draft.venue}
            onChange={e => setDraft({ ...draft, venue: e.target.value })} />
        </label>
        <label className="flex-1 min-w-48">Телефон, email или ID
          <input type="search" className={field} maxLength={254} placeholder="+994… или email" value={draft.search}
            onChange={e => setDraft({ ...draft, search: e.target.value })} />
        </label>
        <button disabled={!valid} className={button + ' bg-[#21192e] text-white'}>Показать</button>
      </form>}
      <div className="flex flex-wrap items-center justify-end gap-3 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" checked={personal} disabled={exporting}
          onChange={e => setPersonal(e.target.checked)} />Включить имена, телефоны и email в CSV</label>
        <button type="button" disabled={(!anchor && !valid) || exporting} onClick={download} className={button + ' bg-[#ffca79] text-[#21192e]'}>
          {exporting ? 'Выгрузка…' : 'Скачать CSV'}
        </button>
      </div>
      {!anchor && !valid && <p className="text-sm text-red-700">Проверьте даты начала и конца периода.</p>}
      <p className="text-xs text-gray-600">Время Баку. Период относится к действиям, включая покупки до концерта. Статусы указаны на текущий момент. CSV включает все страницы по выбранным фильтрам.</p>
      {error ? <p role="alert">{error}</p> : !page ? <p>Загрузка…</p> : (
        <>
          {!page.entries.length ? <p>За этот период записей нет.</p> : (
            <div className="overflow-x-auto rounded-xl bg-white shadow-sm">
              <table className="w-full text-left text-sm">
                <thead className="bg-gray-100 text-xs text-gray-600"><tr>{tableHeaders.map(c => <th className="p-3" key={c}>{c}</th>)}</tr></thead>
                <tbody className="divide-y divide-gray-100">{page.entries.map(row => {
                  const [time, event, status, amount, ...details] = cells(row);
                  const problem = /FAILED|EXPIRED|CANCELLED|REQUIRES_REVIEW|BOUNCED/.test(status ?? '');
                  return (
                    <tr key={row.key} className="align-top hover:bg-gray-50">
                      <td className="p-3">{time}</td>
                      <td className="p-3 min-w-40 font-medium">{event}</td>
                      <td className="min-w-48 max-w-60 p-3"><BuyerCell row={row} anchor={anchor} open={() => showBuyer(row)} /></td>
                      <td className={problem ? 'p-3 text-red-700' : 'p-3'}>{status || '—'}</td>
                      <td className="p-3">{amount || '—'}</td>
                      {details.map((value, i) => (
                        <td key={columns[i + 4]} className="p-3 min-w-36 break-all text-xs text-gray-600">{value || '—'}</td>
                      ))}
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
          )}
          {(history.length > 0 || page.more) && <div className="flex justify-between items-center text-sm">
            <button className={button + ' bg-gray-100'} disabled={!history.length} onClick={() => setHistory(history.slice(0, -1))}>Назад</button>
            Страница {history.length + 1}
            <button className={button + ' bg-gray-100'} disabled={!page.more} onClick={() => setHistory([...history, page.entries[page.entries.length - 1]])}>Вперёд</button>
          </div>}
        </>
      )}
    </section>
  );
}
