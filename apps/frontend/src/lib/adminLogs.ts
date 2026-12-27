import type { LogEntry } from '../types';

const baku = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Asia/Baku', dateStyle: 'short', timeStyle: 'medium',
});

export function bakuDate(daysAgo = 0) {
  return new Date(Date.now() + (4 - 24 * daysAgo) * 3600000).toISOString().slice(0, 10);
}

export const columns = ['Время (Баку)', 'Событие', 'Текущий статус', 'Сумма', 'ID записи', 'Заказ', 'Мероприятие', 'Детали'];

export function cells(row: LogEntry) {
  return [baku.format(new Date(row.time)), row.event, row.status, row.amount, row.reference, row.checkout, row.venue, row.detail];
}

export function csvLine(values: (string | null)[]) {
  return values.map(value => {
    const text = value ?? '';
    const safe = /^\s*[=+@-]/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  }).join(';') + '\r\n';
}
