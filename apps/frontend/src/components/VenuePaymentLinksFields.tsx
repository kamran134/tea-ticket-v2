export const PAYMENT_LINK_SLOTS = 10;

/** Ticket count label for the admin form: 1 билет, 2 билета, 5 билетов. */
export function ticketsLabelRu(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} билет`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} билета`;
  return `${count} билетов`;
}

export interface PaymentLinksDraft {
  /** Ticket price as typed; empty string clears it. */
  price: string;
  /** Always PAYMENT_LINK_SLOTS long. Slot i is the link for i+1 tickets. */
  links: string[];
}

export function emptyPaymentLinksDraft(): PaymentLinksDraft {
  return { price: '', links: Array.from({ length: PAYMENT_LINK_SLOTS }, () => '') };
}

/** Builds the draft from a venue row (admin responses include the links and the price). */
export function paymentLinksDraftFromVenue(venue: {
  paymentLinks?: string[];
  linkTicketPrice?: string | null;
}): PaymentLinksDraft {
  const stored = venue.paymentLinks ?? [];
  return {
    price: venue.linkTicketPrice ?? '',
    links: Array.from({ length: PAYMENT_LINK_SLOTS }, (_, i) => stored[i] ?? ''),
  };
}

/** Payload for PATCH /api/venues/:id. Blank price clears it; blank trailing links are dropped by the server. */
export function paymentLinksPayload(draft: PaymentLinksDraft): {
  paymentLinks: string[];
  linkTicketPrice: number | null;
} {
  const normalizedPrice = draft.price.trim().replace(',', '.');
  return {
    paymentLinks: draft.links.map(link => link.trim()),
    linkTicketPrice: normalizedPrice === '' ? null : Number(normalizedPrice),
  };
}

interface Props {
  value: PaymentLinksDraft;
  onChange: (next: PaymentLinksDraft) => void;
  compact?: boolean;
}

/**
 * Static payment links for the link-based checkout. Fill them from the first slot without
 * gaps: link N pays for exactly N tickets, so a gap would send the wrong amount.
 */
export function VenuePaymentLinksFields({ value, onChange, compact = false }: Props) {
  const inputClass = compact
    ? 'border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm w-full focus:outline-none focus:ring-1 focus:ring-brand/40 bg-white'
    : 'w-full border border-gray-300 rounded-lg px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand bg-white';
  const labelClass = 'block text-xs text-gray-400 mb-1';

  const setLink = (index: number, url: string) => {
    const links = value.links.slice();
    links[index] = url;
    onChange({ ...value, links });
  };

  return (
    <fieldset className="space-y-2">
      <legend className={labelClass}>Оплата по ссылкам</legend>
      <div>
        <label className={labelClass}>Цена одного билета (₼)</label>
        <input
          type="text"
          inputMode="decimal"
          className={inputClass}
          value={value.price}
          onChange={e => onChange({ ...value, price: e.target.value })}
          placeholder="например 50"
        />
      </div>
      {value.links.map((link, i) => (
        <div key={i}>
          <label className={labelClass}>{ticketsLabelRu(i + 1)}</label>
          <input
            type="url"
            className={inputClass}
            value={link}
            onChange={e => setLink(i, e.target.value)}
            placeholder="https://"
          />
        </div>
      ))}
    </fieldset>
  );
}
