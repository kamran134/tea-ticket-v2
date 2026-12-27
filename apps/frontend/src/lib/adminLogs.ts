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

const deliveryLabels: Record<string, string> = {
  PENDING: 'В очереди', PROCESSING: 'Отправляется', ACCEPTED: 'Принято к отправке',
  DELIVERED: 'Доставлено', BOUNCED: 'Отклонено почтовым сервером', FAILED: 'Ошибка отправки',
  COMPLAINED: 'Жалоба на письмо',
};

export function deliveryLabel(status?: string | null) {
  return status ? deliveryLabels[status] ?? status : '';
}

export function exportColumns(personal: boolean) {
  return [...columns, 'Отметки заказа', 'Доставка письма',
    ...(personal ? ['Имя покупателя', 'Телефон', 'Email покупателя', 'Адрес доставки письма'] : [])];
}

export function exportCells(row: LogEntry, personal: boolean) {
  const values = cells(row);
  if (!personal && row.key.startsWith('a:')) values[7] = null;
  const buyer = row.buyer;
  return [...values, buyer?.flags.join(' · ') ?? '', deliveryLabel(buyer?.delivery),
    ...(personal ? [buyer?.name ?? null, buyer?.phone ?? null, buyer?.email ?? null, buyer?.recipient ?? null] : [])];
}

export function contactMatch(anchor: LogEntry, row: LogEntry) {
  if (anchor.checkout === row.checkout) return 'Выбранный заказ';
  const phone = anchor.buyer?.phone?.replace(/\D/g, '');
  const mail = anchor.buyer?.email?.trim().toLowerCase();
  return [phone && phone === row.buyer?.phone?.replace(/\D/g, '') && 'телефон',
    mail && mail === row.buyer?.email?.trim().toLowerCase() && 'email'].filter(Boolean).join(' и ');
}

export function csvLine(values: (string | null)[]) {
  return values.map(value => {
    const text = value ?? '';
    const safe = /^\s*[=+@-]/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  }).join(';') + '\r\n';
}
