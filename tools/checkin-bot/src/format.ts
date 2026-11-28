import type { PaymentRecord } from './store';

/** Telegram HTML needs these escaped in any text that comes from the statement or the user. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** One payment as a card: time first, then amount, tickets and the attendance state. */
export function formatPayment(p: PaymentRecord): string {
  const when = p.paidAt ? escapeHtml(p.paidAt) : 'дата не указана';
  const progress = p.closed
    ? '✅ все прошли'
    : p.attended > 0
      ? `🟡 прошло ${p.attended} из ${p.quantity}, осталось ${p.quantity - p.attended}`
      : `⚪ не отмечено, билетов ${p.quantity}`;
  const warning = p.needsReview ? '\n⚠️ сумма не делится на цену билета, проверьте' : '';
  return [
    `🕒 <b>${when}</b>`,
    `💰 ${p.amount} ₼ · 🎫 ${p.quantity} билет(ов)`,
    progress,
    `RRN: <code>${escapeHtml(p.rrn)}</code>`,
  ].join('\n') + warning;
}

/** Result of a time search: a header with the minute and the count, then the cards. */
export function formatTimeHeader(hhmm: string, count: number): string {
  return count === 0
    ? `Оплат в <b>${hhmm}</b> среди открытых нет.`
    : `🔍 Открытые оплаты в <b>${hhmm}</b>: ${count}`;
}

export interface DoorStats {
  payments: number;
  closedPayments: number;
  tickets: number;
  passed: number;
  remaining: number;
}

export function formatStats(stats: DoorStats): string {
  return [
    '📊 <b>Статистика</b>',
    `Оплат в выписке: ${stats.payments}, из них закрыто: ${stats.closedPayments}`,
    `🎫 Билетов всего: ${stats.tickets}`,
    `✅ Прошло: ${stats.passed}`,
    `⏳ Осталось: ${stats.remaining}`,
  ].join('\n');
}

export function formatHelp(): string {
  return [
    '👋 <b>Сверка оплат на вход</b>',
    '',
    '🔍 Введите 4 цифры времени оплаты, например <b>2041</b> (20:41).',
    'Бот покажет открытые оплаты в эту минуту с суммой и количеством билетов.',
    '',
    '<b>Команды</b>',
    '/upload — загрузить выписку (CSV или Excel)',
    '/stats — статистика: прошло и осталось',
    '/reset — сбросить отметки «прошли» у всех оплат',
    '/cancel — отменить текущий шаг',
  ].join('\n');
}
