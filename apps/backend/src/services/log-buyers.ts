import { Prisma } from '@prisma/client';

// The buyer's ticket is inserted first. Group members share its contacts.
// Do not use the name of an arbitrary guest from the current log row.
export const contacts = Prisma.sql`
  SELECT customers.*, nullif(lower(trim(email)), '') AS mail,
    CASE WHEN length(digits) >= 7 THEN digits END AS tel
  FROM (
    SELECT DISTINCT ON (coalesce(t."groupId", t.id))
      coalesce(t."groupId", t.id) AS cid, t."venueId" AS venue_id, t.name, t.phone, t.email,
      regexp_replace(t.phone, '[^0-9]', '', 'g') AS digits, t."createdAt" AS booked
    FROM "Ticket" t ORDER BY coalesce(t."groupId", t.id), t."createdAt", t.id
  ) customers
  UNION ALL
  SELECT id, NULL::text, name, phone, email, digits, "createdAt", nullif(lower(trim(email)), ''),
    CASE WHEN length(digits) >= 7 THEN digits END
  FROM (SELECT *, regexp_replace(phone, '[^0-9]', '', 'g') AS digits FROM "GiftOrder") gifts`;

// Direct contact matches only. Do not follow a chain of shared addresses.
export function relatedOrders(checkout: string) {
  return Prisma.sql`WITH people AS (${contacts}), anchor AS (SELECT * FROM people WHERE cid = ${checkout})
    SELECT cid FROM people WHERE tel IN (SELECT tel FROM anchor) OR mail IN (SELECT mail FROM anchor)
    UNION SELECT ${checkout}::text`;
}

export interface OrderInfo {
  cid: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  recipient: string | null;
  delivery: string | null;
  venue_id: string | null;
  booked: Date | null;
  tel: string | null;
  mail: string | null;
  paid: Date | null;
  failed: Date | null;
  expired: boolean;
  confirmed: boolean;
  active: boolean;
  review: boolean;
}

export function buyerSql(ids: string[]) {
  return Prisma.sql`
    WITH people AS (${contacts}), selected AS (SELECT * FROM people WHERE cid IN (${Prisma.join(ids)})),
    related AS (
      SELECT unnest(ARRAY[${Prisma.join(ids)}]::text[]) AS cid
      UNION SELECT p.cid FROM people p JOIN selected s ON p.venue_id = s.venue_id AND p.mail = s.mail
      UNION SELECT p.cid FROM people p JOIN selected s ON p.venue_id = s.venue_id AND p.tel = s.tel
    ), payments AS (
      SELECT "checkoutId" AS cid,
        max("createdAt") FILTER (WHERE status = 'SUCCEEDED' AND "refundedAmount" < amount) AS paid,
        min("createdAt") FILTER (WHERE status IN ('FAILED','EXPIRED','CANCELLED')) AS failed,
        bool_or(status IN ('CREATED','PROCESSING')) AS active,
        bool_or(status = 'REQUIRES_REVIEW') AS review
      FROM "Payment" WHERE "checkoutId" IN (SELECT cid FROM related) GROUP BY 1
    ), tickets AS (
      SELECT coalesce("groupId", id) AS cid, bool_or(status = 'EXPIRED') AS expired,
        bool_or(status IN ('CONFIRMED','REFUNDED')) AS confirmed
      FROM "Ticket" WHERE coalesce("groupId", id) IN (SELECT cid FROM related) GROUP BY 1
    )
    SELECT r.cid, p.name, p.phone, p.email, p.mail, p.tel, p.booked, p.venue_id,
      m.recipient, m.status::text AS delivery, a.paid, a.failed, a.active, a.review, t.expired, t.confirmed
    FROM related r LEFT JOIN people p USING (cid) LEFT JOIN payments a USING (cid) LEFT JOIN tickets t USING (cid)
    LEFT JOIN "EmailJob" m ON m."checkoutId" = r.cid AND m.type = CASE WHEN left(r.cid, 5) = 'gift_'
      THEN 'GIFT_CERTIFICATE'::"EmailJobType" ELSE 'TICKET_CONFIRMED'::"EmailJobType" END`;
}

export function buyerInfo(order: OrderInfo, orders: OrderInfo[]) {
  const peers = orders.filter(other => other.cid !== order.cid && order.venue_id && other.venue_id === order.venue_id &&
    ((order.mail && order.mail === other.mail) || (order.tel && order.tel === other.tel)));
  const flags: string[] = [];
  const problem = order.failed || order.expired;
  // Use server creation times for sequence. Historic gateway paidAt may predate the checkout.
  const recovered = order.paid && order.failed && order.paid > order.failed;
  const later = peers.some(other => other.paid && order.booked && other.booked && other.booked > order.booked);
  if (peers.length) flags.push('Повторная бронь');
  if (order.review) flags.push('Требуется проверка');
  if (recovered) flags.push('Оплатил после ошибки');
  if (problem && !order.paid && !order.confirmed && !order.review && !order.active) {
    flags.push(later ? 'Позже оплачен другой заказ' : 'Заказ не оплачен');
  }
  if (order.paid && peers.some(other => other.paid)) flags.push('Возможная двойная покупка');
  if (order.delivery === 'BOUNCED' || order.delivery === 'FAILED') flags.push('Письмо не доставлено');
  if (order.delivery === 'COMPLAINED') flags.push('Жалоба на письмо');
  return {
    name: order.name, phone: order.phone, email: order.email, recipient: order.recipient,
    delivery: order.delivery, flags,
  };
}
