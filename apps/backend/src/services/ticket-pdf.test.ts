import { describe, expect, it } from 'vitest';
import { hasValidTicket, renderTicketPdf, ticketPdfFilename, type TicketPdfData } from './ticket-pdf';

function sample(guestCount: number, overrides: Partial<TicketPdfData> = {}): TicketPdfData {
  return {
    checkoutId: 'cmcheckout0000000001',
    ticketUrl: 'https://tea-ticket.com/ticket?id=cmcheckout0000000001',
    eventName: 'Весенний концерт',
    eventDate: new Date('2027-03-20T16:00:00Z'),
    venueName: 'Jazz Club',
    venueAddress: 'Nizami küçəsi 10',
    buyerName: 'Əli Həsənov',
    guests: Array.from({ length: guestCount }, (_, i) => ({
      name: `Гость ${i + 1}`,
      zoneName: 'Партер',
      seatNumber: i + 1,
      tableNumber: null,
      status: 'CONFIRMED' as const,
    })),
    supportEmail: 'support@example.com',
    ...overrides,
  };
}

const pageCount = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page\b(?!s)/g) ?? []).length;

describe('renderTicketPdf', () => {
  it('renders a one-page PDF with the Unicode font embedded', async () => {
    const pdf = await renderTicketPdf(sample(2));
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pageCount(pdf)).toBe(1);
    expect(pdf.toString('latin1')).toContain('DejaVuSans');
  });

  it('continues a long guest list on the next page', async () => {
    const pdf = await renderTicketPdf(sample(30));
    expect(pageCount(pdf)).toBeGreaterThan(1);
  });

  it('renders an announced event without a date or place', async () => {
    const pdf = await renderTicketPdf(sample(1, { eventDate: null, venueName: null, venueAddress: null }));
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });
});

describe('hasValidTicket', () => {
  it('needs at least one confirmed guest', () => {
    const data = sample(2);
    expect(hasValidTicket(data)).toBe(true);
    expect(hasValidTicket({ ...data, guests: data.guests.map(g => ({ ...g, status: 'REFUNDED' as const })) })).toBe(false);
  });
});

describe('ticketPdfFilename', () => {
  it('names the file after the band and the full ticket id', () => {
    expect(ticketPdfFilename({ checkoutId: 'cmcheckout0000000001' })).toBe(
      'Tickets Bir Manat Band - cmcheckout0000000001.pdf',
    );
  });
});
