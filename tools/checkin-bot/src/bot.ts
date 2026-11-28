import { Bot, InlineKeyboard, Keyboard } from 'grammy';
import { parseStatement, quantityFor } from './statement';
import {
  SEARCH_BUTTON,
  STATS_BUTTON,
  findOpenByTime,
  formatStats,
  markAllPassed,
  markPassedCount,
  parsePassedCount,
  parseTimeQuery,
} from './search';
import type { PaymentRecord, Store } from './store';

/** What the chat is waiting for after a command or a button press. */
type PendingStep =
  | { kind: 'file' }
  | { kind: 'price'; statement: Buffer; fileName: string }
  | { kind: 'passed'; rrn: string };

export interface BotDeps {
  token: string;
  store: Store;
  allowedIds: ReadonlySet<number>;
}

const MENU = new Keyboard().text(SEARCH_BUTTON).text(STATS_BUTTON).resized().persistent();

const HELP = [
  'Введите 4 цифры: часы и минуты оплаты, например 2041.',
  '',
  '/upload — загрузить выписку (CSV или Excel)',
  '/stats — статистика: прошло и осталось',
  '/reset — сбросить отметки «прошли» у всех оплат',
  '/cancel — отменить текущий шаг',
].join('\n');

export function formatPayment(p: PaymentRecord): string {
  const status = p.closed
    ? 'закрыт'
    : `прошло ${p.attended} из ${p.quantity}`;
  const warn = p.needsReview ? ' ⚠️ сумма не делится на цену билета' : '';
  const when = p.paidAt ?? 'дата не указана';
  return `Оплата: ${when}
RRN ${p.rrn}\nСумма ${p.amount} ₼ · билетов ${p.quantity} · ${status}${warn}`;
}

function paymentKeyboard(p: PaymentRecord): InlineKeyboard {
  return new InlineKeyboard()
    .text('Прошли все', `all:${p.rrn}`)
    .text('Прошли не все', `part:${p.rrn}`);
}

async function downloadStatement(bot: Bot, fileId: string): Promise<Buffer> {
  const file = await bot.api.getFile(fileId);
  if (!file.file_path) throw new Error('Telegram не вернул путь к файлу');
  const response = await fetch(`https://api.telegram.org/file/bot${bot.token}/${file.file_path}`);
  if (!response.ok) throw new Error(`Не удалось скачать файл: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

export function createBot({ token, store, allowedIds }: BotDeps): Bot {
  const bot = new Bot(token);
  // Every message the bot sends gets the menu buttons unless it already has its own keyboard,
  // so the Search and Statistics buttons stay on screen after each answer.
  bot.api.config.use(async (prev, method, payload, signal) => {
    if (method === 'sendMessage' && !('reply_markup' in payload && payload.reply_markup)) {
      return prev(method, { ...payload, reply_markup: MENU }, signal);
    }
    return prev(method, payload, signal);
  });
  // One step per chat. Lost on restart, which is fine for a manual workflow.
  const pending = new Map<number, PendingStep>();

  // Ignore everyone not on the list, without replying, so the bot does not reveal itself.
  bot.use(async (ctx, next) => {
    const id = ctx.from?.id;
    if (id === undefined || !allowedIds.has(id)) return;
    await next();
  });

  bot.command(['start', 'help'], ctx => ctx.reply(HELP, { reply_markup: MENU }));

  bot.command('stats', ctx => ctx.reply(formatStats(store.stats()), { reply_markup: MENU }));

  bot.command('reset', ctx =>
    ctx.reply(
      'Сбросить все отметки «прошли»? Журнал отметок сохранится.',
      { reply_markup: new InlineKeyboard().text('Да, сбросить', 'reset:yes').text('Отмена', 'reset:no') },
    ),
  );

  bot.command('cancel', ctx => {
    pending.delete(ctx.chat.id);
    return ctx.reply('Отменено.');
  });

  bot.command('upload', ctx => {
    pending.set(ctx.chat.id, { kind: 'file' });
    return ctx.reply('Пришлите файл выписки (CSV или Excel).');
  });

  bot.on('message:document', async ctx => {
    const step = pending.get(ctx.chat.id);
    if (step?.kind !== 'file') {
      return ctx.reply('Сначала отправьте /upload, потом файл.');
    }
    const doc = ctx.message.document;
    try {
      const statement = await downloadStatement(bot, doc.file_id);
      // Parse once now, so a broken file is rejected before the price is asked.
      parseStatement(statement);
      pending.set(ctx.chat.id, { kind: 'price', statement, fileName: doc.file_name ?? 'выписка' });
      return ctx.reply('Какая цена одного билета, ₼? Например: 20');
    } catch (err) {
      pending.delete(ctx.chat.id);
      return ctx.reply(`Не получилось прочитать файл: ${(err as Error).message}`);
    }
  });

  bot.on('callback_query:data', async ctx => {
    const [action, rrn] = ctx.callbackQuery.data.split(':');
    if (action === 'reset') {
      if (rrn !== 'yes') {
        await ctx.answerCallbackQuery('Отменено');
        return ctx.editMessageText('Сброс отменён.');
      }
      const changed = store.resetAttendance();
      await ctx.answerCallbackQuery('Сброшено');
      return ctx.editMessageText(`Отметки сброшены у оплат: ${changed}. Статистика теперь с нуля.`);
    }
    if (!rrn) return ctx.answerCallbackQuery();
    const tgId = ctx.from.id;

    if (action === 'all') {
      const result = markAllPassed(store, rrn, tgId);
      await ctx.answerCallbackQuery(result.ok ? 'Отмечено: прошли все' : 'Уже закрыто или не найдено');
      if (result.ok) return ctx.reply(`Готово.\n${formatPayment(result.payment)}`);
      return;
    }
    if (action === 'part') {
      const payment = store.getPayment(rrn);
      if (!payment || payment.closed) {
        return ctx.answerCallbackQuery('Уже закрыто или не найдено');
      }
      if (!ctx.chat) return ctx.answerCallbackQuery();
      pending.set(ctx.chat.id, { kind: 'passed', rrn });
      await ctx.answerCallbackQuery();
      return ctx.reply(`Сколько прошло из ${payment.quantity}? Напишите одно число, например: 2`);
    }
    return ctx.answerCallbackQuery();
  });

  bot.on("message:text", async ctx => {
    const text = ctx.message?.text ?? '';
    if (text.startsWith('/')) return;
    if (!ctx.chat) return;
    const chatId = ctx.chat.id;
    const step = pending.get(chatId);

    if (step?.kind === 'price') {
      const price = Number(text.replace(',', '.').trim());
      if (!Number.isFinite(price) || price <= 0) {
        return ctx.reply('Нужна цена числом, больше нуля. Например: 20');
      }
      pending.delete(chatId);
      try {
        const parsed = parseStatement(step.statement);
        const inputs = parsed.rows.map(row => {
          const { quantity, exact } = quantityFor(row.amount, price);
          return { ...row, quantity, needsReview: !exact || quantity === 0 };
        });
        const result = store.upsertPayments(inputs);
        const review = inputs.filter(i => i.needsReview).length;
        return ctx.reply(
          `Загружено из ${step.fileName}: новых ${result.inserted}, обновлено ${result.updated}, пропущено строк без RRN или суммы ${parsed.skipped}, неуспешных и возвратов ${parsed.notPaid}.` +
          (review > 0 ? `\nНа проверку (сумма не делится на цену): ${review}.` : '') +
          '\nТеперь ищите по RRN.',
        );
      } catch (err) {
        return ctx.reply(`Не удалось сохранить выписку: ${(err as Error).message}`);
      }
    }

    if (step?.kind === 'passed') {
      const passed = parsePassedCount(text);
      if (passed === null) return ctx.reply('Напишите одно число, например: 2');
      pending.delete(chatId);
      const result = markPassedCount(store, step.rrn, passed, ctx.from!.id);
      if (result.ok) {
        return ctx.reply(`Записано.
${formatPayment(result.payment)}`);
      }
      if (result.reason === 'passed_out_of_range') {
        return ctx.reply(`Число должно быть от 0 до ${result.payment?.quantity ?? '?'}.`);
      }
      return ctx.reply('Эта запись уже закрыта или не найдена.');
    }

    if (text === SEARCH_BUTTON) {
      return ctx.reply('Введите 4 цифры времени оплаты: часы и минуты, например 2041.', { reply_markup: MENU });
    }
    if (text === STATS_BUTTON) {
      return ctx.reply(formatStats(store.stats()), { reply_markup: MENU });
    }

    const hhmm = parseTimeQuery(text);
    if (!hhmm) return ctx.reply('Нужно 4 цифры: часы и минуты, например 2041.', { reply_markup: MENU });
    const matches = findOpenByTime(store, hhmm);
    if (matches.length === 0) {
      return ctx.reply(`Оплат в ${hhmm} среди открытых нет.`);
    }
    for (const payment of matches) {
      await ctx.reply(formatPayment(payment), { reply_markup: paymentKeyboard(payment) });
    }
    return;
  });

  return bot;
}
