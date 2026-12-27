import { useEffect, useState } from 'react';
import { api } from '../../services/api';
import { toast } from '../../services/toast';
import { bakuDate, cells, columns, csvLine } from '../../lib/adminLogs';
import type { LogEntry } from '../../types';

const categories = {
  all: 'Все события', payments: 'Оплаты', refunds: 'Возвраты', tickets: 'Билеты',
  checkins: 'Проходы', emails: 'Письма', admin: 'Действия администраторов',
};
const field = 'block w-full mt-1 rounded-lg bg-white border border-gray-300 px-3 py-2 text-sm';
const button = 'rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50';
type Cursor = Pick<LogEntry, 'time' | 'key'>;

export function LogsTab() {
  const [filters, setFilters] = useState(() => ({ from: bakuDate(6), to: bakuDate(), category: 'all', search: '', venue: '' }));
  const [draft, setDraft] = useState(filters);
  const [history, setHistory] = useState<Cursor[]>([]);
  const [page, setPage] = useState<{ entries: LogEntry[]; more: boolean }>();
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    let active = true;
    setPage(undefined);
    setError('');
    api.getLogs(filters, history[history.length - 1]).then(result => {
      if (active) setPage(result);
    }).catch(() => {
      if (active) setError('Не удалось загрузить логи. Нажмите «Показать», чтобы повторить.');
    });
    return () => { active = false; };
  }, [filters, history]);

  async function download() {
    setExporting(true);
    try {
      const chunks = ['\uFEFF', csvLine(columns)];
      let cursor: Cursor | undefined;
      while (true) {
        const result = await api.getLogs(draft, cursor, 500);
        chunks.push(result.entries.map(row => csvLine(cells(row))).join(''));
        if (!result.more) break;
        cursor = result.entries[result.entries.length - 1];
      }
      if (chunks.length === 3 && !chunks[2]) return toast.error('Нет записей для выгрузки');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob(chunks, { type: 'text/csv;charset=utf-8' }));
      link.download = 'logs-' + draft.category + '-' + draft.from + '-' + draft.to + '.csv';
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
      <form className="bg-white rounded-xl shadow-sm p-4 flex flex-wrap items-end gap-3 text-sm" onSubmit={e => {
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
        <label className="flex-1 min-w-48">Телефон с кодом страны или ID
          <input type="search" className={field} maxLength={128} placeholder="+994… или ID заказа" value={draft.search}
            onChange={e => setDraft({ ...draft, search: e.target.value })} />
        </label>
        <button disabled={!valid} className={button + ' bg-[#21192e] text-white'}>Показать</button>
        <button type="button" disabled={!valid || exporting} onClick={download} className={button + ' bg-[#ffca79] text-[#21192e]'}>
          {exporting ? 'Выгрузка…' : 'Скачать CSV'}
        </button>
      </form>
      {!valid && <p className="text-sm text-red-700">Проверьте даты начала и конца периода.</p>}
      <p className="text-xs text-gray-600">Время Баку. Период относится к действиям, включая покупки до концерта. Статусы указаны на текущий момент. CSV включает все страницы по выбранным фильтрам.</p>
      {error ? <p role="alert">{error}</p> : !page ? <p>Загрузка…</p> : (
        <>
          {!page.entries.length ? <p>За этот период записей нет.</p> : (
            <div className="overflow-x-auto rounded-xl bg-white shadow-sm">
              <table className="w-full text-left text-sm">
                <thead className="bg-gray-100 text-xs text-gray-600"><tr>{columns.map(c => <th className="p-3" key={c}>{c}</th>)}</tr></thead>
                <tbody className="divide-y divide-gray-100">{page.entries.map(row => (
                  <tr key={row.key} className="align-top hover:bg-gray-50">
                    {cells(row).map((value, index) => (
                      <td key={columns[index]} className={'p-3 ' + (index >= 4 ? 'min-w-36 break-all text-xs text-gray-600' :
                        index === 1 ? 'min-w-44 font-medium' : index === 2 && /FAILED|EXPIRED|CANCELLED|REQUIRES_REVIEW|BOUNCED/.test(value ?? '') ? 'text-red-700' : '')}>
                        {value || '—'}
                      </td>
                    ))}
                  </tr>
                ))}</tbody>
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
