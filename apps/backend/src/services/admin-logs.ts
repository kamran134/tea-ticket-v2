import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { describePmoResultCode } from './payments/pmo-decline-codes';
import { relatedOrders } from './log-buyers';

// Baku has observed UTC+4 year-round since 2016.
const date = z.string().date().refine(value => value >= '2017-01-01');
export const logQuery = z.object({
  from: date,
  search: z.string().trim().max(254).default(''),
  related: z.string().min(1).max(128).optional(),
  venue: z.string().trim().max(150).default(''),
  to: date,
  category: z.enum(['all', 'payments', 'refunds', 'tickets', 'checkins', 'emails', 'admin']).default('all'),
  before: z.string().datetime().optional(),
  key: z.string().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
}).refine(q => q.from <= q.to && Boolean(q.before) === Boolean(q.key));

export interface LogRow {
  time: Date;
  key: string;
  event: string;
  status: string | null;
  amount: string | null;
  reference: string;
  checkout: string | null;
  detail: string | null;
  venue: string | null;
}

export function explainResult(row: LogRow): LogRow {
  if (!/^[pxsb]:/.test(row.key)) return row;
  const code = row.detail?.match(/ · pmo:(\d+)$/)?.[1];
  const description = code && describePmoResultCode(code);
  return description ? { ...row, detail: row.detail + ' · ' + description } : row;
}

// Only project fields intended for display. Never include tokens, webhook bodies or raw errors.
const sources = {
  payments: Prisma.sql`
    SELECT "createdAt", 'p:' || id, 'Создан платёж', status::text, amount::text, id, "checkoutId",
      concat_ws(' · ', provider, "providerPaymentId", "failureCode") FROM "Payment"
    UNION ALL
    SELECT "paidAt", 's:' || id, 'Получена оплата', status::text, amount::text, id, "checkoutId",
      concat_ws(' · ', provider, "providerPaymentId", "failureCode") FROM "Payment"
    UNION ALL
    SELECT "updatedAt", 'x:' || id,
      CASE status WHEN 'FAILED' THEN 'Ошибка оплаты' WHEN 'CANCELLED' THEN 'Оплата отменена'
        WHEN 'EXPIRED' THEN 'Срок оплаты истёк' ELSE 'Требуется проверка оплаты' END,
      status::text, amount::text, id, "checkoutId", concat_ws(' · ', provider, "providerPaymentId", "failureCode")
    FROM "Payment" WHERE status IN ('FAILED','CANCELLED','EXPIRED','REQUIRES_REVIEW')
      AND NOT EXISTS (SELECT 1 FROM "PaymentDiagnostic" d WHERE d."paymentId" = "Payment".id AND d.event = 'Изменён статус платежа')
    UNION ALL
    SELECT d."createdAt", 'b:' || d.id, d.event, p.status::text, p.amount::text, p.id, p."checkoutId",
      concat_ws(' · ', p.provider, p."providerPaymentId", d.detail)
    FROM "PaymentDiagnostic" d JOIN "Payment" p ON p.id = d."paymentId"`,
  refunds: Prisma.sql`
    SELECT r."createdAt", 'r:' || r.id, 'Запрошен возврат', r.status::text, r.amount::text,
      r.id, p."checkoutId", concat_ws(' · ', r."paymentId", r."pmoResultCode")
    FROM "PaymentRefund" r JOIN "Payment" p ON p.id = r."paymentId"
    UNION ALL
    SELECT r."resolvedAt", 'f:' || r.id, 'Результат возврата', r.status::text, r.amount::text,
      r.id, p."checkoutId", concat_ws(' · ', r."paymentId", r."pmoResultCode")
    FROM "PaymentRefund" r JOIN "Payment" p ON p.id = r."paymentId"`,
  tickets: Prisma.sql`
    SELECT "createdAt", 't:' || id, 'Создан билет', status::text, price::text, id, coalesce("groupId", id), "zoneName" FROM "Ticket"
    UNION ALL
    SELECT "confirmedAt", 'c:' || id, 'Подтверждён билет', status::text, price::text, id, coalesce("groupId", id), "confirmationSource"::text FROM "Ticket"
    UNION ALL
    SELECT "expiresAt", 'h:' || id, 'Истёк срок брони', status::text, price::text, id, coalesce("groupId", id), "zoneName"
    FROM "Ticket" WHERE status = 'EXPIRED'
    UNION ALL
    SELECT "createdAt", 'o:' || id, event, NULL::text, NULL::text, "checkoutId", "checkoutId", detail
    FROM "PaymentDiagnostic" WHERE "checkoutId" IS NOT NULL AND "paymentId" IS NULL`,
  checkins: Prisma.sql`
    SELECT "checkedInAt", 'i:' || id, 'Проход', status::text, NULL::text, id, coalesce("groupId", id), "zoneName" FROM "Ticket"`,
  emails: Prisma.sql`
    SELECT "createdAt", 'e:' || id, 'Письмо в очереди', status::text, NULL::text, id, "checkoutId", type::text FROM "EmailJob"
    UNION ALL
    SELECT "deliveredAt", 'd:' || id, 'Письмо доставлено', status::text, NULL::text, id, "checkoutId", type::text FROM "EmailJob"
    UNION ALL
    SELECT "acceptedAt", 'm:' || id, 'Письмо принято к отправке', status::text, NULL::text, id, "checkoutId", type::text FROM "EmailJob"
    UNION ALL
    SELECT "updatedAt", 'z:' || id, 'Проблема с доставкой письма', status::text, NULL::text, id, "checkoutId",
      'Попыток: ' || attempts FROM "EmailJob" WHERE status IN ('FAILED','BOUNCED','COMPLAINED')`,
  admin: Prisma.sql`
    SELECT "createdAt", 'a:' || id, action, NULL::text, NULL::text, coalesce("resourceId", id), NULL::text, "actorEmail" FROM "AdminAuditLog"`,
};

export function logSql(q: z.infer<typeof logQuery>) {
  const start = new Date(q.from + 'T00:00:00+04:00');
  const end = new Date(Date.parse(q.to + 'T00:00:00+04:00') + 86400000);
  const events = q.category === 'all' ? Prisma.join(Object.values(sources), ' UNION ALL ') : sources[q.category];
  const cursor = q.before ? Prisma.sql`AND ("time", "key") < (${new Date(q.before)}::timestamp, ${q.key})` : Prisma.empty;
  const digits = q.search.replace(/\D/g, '');
  const phone = /^[+\d ()-]+$/.test(q.search) && digits.length >= 7
    ? Prisma.sql`OR regexp_replace(phone, '[^0-9]', '', 'g') = ${digits}` : Prisma.empty;
  const search = q.search ? Prisma.sql`AND (reference = ${q.search} OR checkout = ${q.search}
    OR checkout IN (SELECT coalesce("groupId", id) FROM "Ticket" WHERE id = ${q.search} ${phone}
      OR lower(trim(email)) = lower(${q.search})
      UNION SELECT id FROM "GiftOrder" WHERE lower(trim(email)) = lower(${q.search}) ${phone}
      UNION SELECT "checkoutId" FROM "EmailJob" WHERE lower(trim(recipient)) = lower(${q.search})
      UNION SELECT "checkoutId" FROM "Payment" WHERE id = ${q.search} OR "providerPaymentId" = ${q.search}))` : Prisma.empty;
  const related = q.related ? Prisma.sql`AND checkout IN (${relatedOrders(q.related)})` : Prisma.empty;
  const venue = q.venue ? Prisma.sql`AND checkout IN (
    SELECT coalesce(t."groupId", t.id) FROM "Ticket" t JOIN "Venue" v ON v.id = t."venueId"
    WHERE v.slug = ${q.venue} OR strpos(lower(v.name), lower(${q.venue})) > 0)` : Prisma.empty;
  return Prisma.sql`
    SELECT logs.*, (SELECT v.name FROM "Ticket" t JOIN "Venue" v ON v.id = t."venueId"
      WHERE t."groupId" = logs.checkout OR t.id = logs.checkout LIMIT 1) AS venue
    FROM (${events}) AS logs("time", "key", event, status, amount, reference, checkout, detail)
    WHERE "time" >= ${start}::timestamp AND "time" < ${end}::timestamp ${cursor} ${search} ${venue} ${related}
    ORDER BY "time" DESC, "key" DESC LIMIT ${q.limit + 1}`;
}
