import { readFileSync } from 'fs';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { Prisma, TicketStatus } from '@prisma/client';
import { TICKET_PLACE_INCLUDE, placeFields } from './ticket-dto';

const TIME_ZONE = 'Asia/Baku';

export interface TicketPdfGuest {
  name: string;
  zoneName: string;
  depositInfo?: string | null;
  seatNumber: number | null;
  tableNumber: number | null;
  status: TicketStatus;
}

export interface TicketPdfData {
  /** What the QR encodes and the door scanner looks up: groupId ?? id. */
  checkoutId: string;
  ticketUrl: string;
  eventName: string;
  /** Null for an announced event without a date yet. */
  eventDate: Date | null;
  venueName: string | null;
  venueAddress: string | null;
  buyerName: string;
  guests: TicketPdfGuest[];
  supportEmail?: string;
}

type TicketReader = Pick<Prisma.TransactionClient, 'ticket'>;

/**
 * Everything a PDF ticket shows for one checkout, or null when the checkout has no tickets.
 * The caller decides whether the checkout is valid enough to hand out a ticket.
 */
export async function loadTicketPdfData(
  db: TicketReader,
  checkoutId: string,
  options: { publicFrontendUrl: string; supportEmail?: string },
): Promise<TicketPdfData | null> {
  const tickets = await db.ticket.findMany({
    where: { OR: [{ id: checkoutId }, { groupId: checkoutId }] },
    include: {
      ...TICKET_PLACE_INCLUDE,
      venue: { select: { name: true, date: true, venueName: true, venueAddress: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
  if (tickets.length === 0) return null;

  const [main] = tickets;
  return {
    checkoutId,
    ticketUrl: `${options.publicFrontendUrl}/ticket?id=${encodeURIComponent(checkoutId)}`,
    eventName: main.venue.name,
    eventDate: main.venue.date,
    venueName: main.venue.venueName,
    venueAddress: main.venue.venueAddress,
    buyerName: main.name,
    guests: tickets.map(t => ({
      name: t.name,
      zoneName: t.zoneName,
      depositInfo: t.depositInfo,
      status: t.status,
      ...placeFields(t),
    })),
    supportEmail: options.supportEmail,
  };
}

export function hasValidTicket(data: TicketPdfData): boolean {
  return data.guests.some(g => g.status === 'CONFIRMED');
}

/** Document title and, with .pdf, the download / attachment name. The id is the full ticket number. */
export function ticketPdfTitle(data: Pick<TicketPdfData, 'checkoutId'>): string {
  return `Tickets Bir Manat Band - ${data.checkoutId}`;
}

export function ticketPdfFilename(data: Pick<TicketPdfData, 'checkoutId'>): string {
  return `${ticketPdfTitle(data)}.pdf`;
}

// ── Rendering ────────────────────────────────────────────────────────────────

const FONT_REGULAR = 'DejaVu';
const FONT_BOLD = 'DejaVu-Bold';

let fontCache: { regular: Buffer; bold: Buffer } | null = null;

/** DejaVu covers Cyrillic and the Azerbaijani letters (ə, ğ, ı, ş) the built-in PDF fonts lack. */
function loadFonts(): { regular: Buffer; bold: Buffer } {
  fontCache ??= {
    regular: readFileSync(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf')),
    bold: readFileSync(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf')),
  };
  return fontCache;
}

const COLOR_TEXT = '#111827';
const COLOR_MUTED = '#6b7280';
const COLOR_RULE = '#e5e7eb';
const COLOR_VALID = '#15803d';
const COLOR_REFUNDED = '#7e22ce';
const COLOR_INVALID = '#b91c1c';

function formatEventDate(date: Date | null): string {
  if (!date) return 'Дата уточняется · Tarix dəqiqləşdirilir';
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: TIME_ZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function placeLine(data: TicketPdfData): string {
  return [data.venueName?.trim(), data.venueAddress?.trim(), 'Баку / Bakı'].filter(Boolean).join(', ');
}

function guestPlace(guest: TicketPdfGuest): string {
  const parts = [guest.zoneName];
  if (guest.tableNumber != null) parts.push(`Стол / Masa ${guest.tableNumber}`);
  if (guest.seatNumber != null) parts.push(`Место / Yer ${guest.seatNumber}`);
  return parts.join(' · ');
}

function guestStatus(status: TicketStatus): { label: string; color: string } {
  switch (status) {
    case 'CONFIRMED':
      return { label: 'Действителен · Etibarlı', color: COLOR_VALID };
    case 'REFUNDED':
      return { label: 'Возврат · Geri qaytarılıb', color: COLOR_REFUNDED };
    case 'BOOKED':
    case 'PENDING':
      return { label: 'Не подтверждён · Təsdiqlənməyib', color: COLOR_INVALID };
    default:
      return { label: 'Недействителен · Etibarsız', color: COLOR_INVALID };
  }
}

/** One A4 ticket per checkout: event, QR for the door and every guest with their place. */
export async function renderTicketPdf(data: TicketPdfData): Promise<Buffer> {
  const fonts = loadFonts();
  const qrPng = await QRCode.toBuffer(data.checkoutId, {
    type: 'png',
    width: 480,
    margin: 1,
    errorCorrectionLevel: 'M',
  });

  const doc = new PDFDocument({
    size: 'A4',
    margin: 48,
    info: { Title: ticketPdfTitle(data), Author: 'Bir Manat Band' },
  });
  doc.registerFont(FONT_REGULAR, fonts.regular);
  doc.registerFont(FONT_BOLD, fonts.bold);

  const done = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;

  // Header
  doc.font(FONT_REGULAR).fontSize(10).fillColor(COLOR_MUTED).text('БИЛЕТ · BİLET', left, doc.y, {
    characterSpacing: 1.5,
  });
  doc.moveDown(0.4);
  doc.font(FONT_BOLD).fontSize(22).fillColor(COLOR_TEXT).text(data.eventName, { width });
  doc.moveDown(0.3);
  doc.font(FONT_REGULAR).fontSize(12).fillColor(COLOR_TEXT).text(formatEventDate(data.eventDate), { width });
  doc.fillColor(COLOR_MUTED).text(placeLine(data), { width });

  // QR
  const qrSize = 200;
  doc.moveDown(1.2);
  const qrTop = doc.y;
  doc.image(qrPng, left + (width - qrSize) / 2, qrTop, { width: qrSize, height: qrSize });
  doc.y = qrTop + qrSize + 8;
  doc.font(FONT_REGULAR).fontSize(10).fillColor(COLOR_MUTED)
    .text('Покажите QR-код на входе · Girişdə QR kodu göstərin', left, doc.y, { width, align: 'center' });
  doc.fontSize(8).text(`№ ${data.checkoutId}`, { width, align: 'center' });

  // Buyer
  doc.moveDown(1.2);
  doc.font(FONT_REGULAR).fontSize(10).fillColor(COLOR_MUTED).text('Покупатель · Alıcı', left, doc.y);
  doc.font(FONT_BOLD).fontSize(13).fillColor(COLOR_TEXT).text(data.buyerName, { width });

  // Guests
  doc.moveDown(0.8);
  doc.font(FONT_REGULAR).fontSize(10).fillColor(COLOR_MUTED)
    .text(`Гости · Qonaqlar (${data.guests.length})`, left, doc.y);
  doc.moveDown(0.3);

  const statusWidth = 170;
  const infoWidth = width - statusWidth - 12;
  data.guests.forEach((guest, index) => {
    const name = `${index + 1}. ${guest.name}`;
    const place = [guestPlace(guest), guest.depositInfo].filter(Boolean).join('\n');
    doc.font(FONT_BOLD).fontSize(11);
    const nameHeight = doc.heightOfString(name, { width: infoWidth });
    doc.font(FONT_REGULAR).fontSize(9);
    const placeHeight = doc.heightOfString(place, { width: infoWidth });
    const rowHeight = nameHeight + placeHeight + 14;

    if (doc.y + rowHeight > bottom()) doc.addPage();
    const top = doc.y;
    doc.moveTo(left, top).lineTo(left + width, top).lineWidth(0.5).strokeColor(COLOR_RULE).stroke();

    const status = guestStatus(guest.status);
    doc.font(FONT_BOLD).fontSize(11).fillColor(COLOR_TEXT).text(name, left, top + 7, { width: infoWidth });
    doc.font(FONT_REGULAR).fontSize(9).fillColor(COLOR_MUTED).text(place, left, doc.y, { width: infoWidth });
    doc.font(FONT_REGULAR).fontSize(9).fillColor(status.color)
      .text(status.label, left + width - statusWidth, top + 9, { width: statusWidth, align: 'right' });
    doc.y = top + rowHeight;
  });
  doc.moveTo(left, doc.y).lineTo(left + width, doc.y).lineWidth(0.5).strokeColor(COLOR_RULE).stroke();

  // Footer
  const footerLines = [
    `Билет онлайн · Onlayn bilet: ${data.ticketUrl}`,
    ...(data.supportEmail ? [`Поддержка · Dəstək: ${data.supportEmail}`] : []),
  ];
  doc.font(FONT_REGULAR).fontSize(8);
  const footerHeight = footerLines.reduce((h, line) => h + doc.heightOfString(line, { width }) + 2, 16);
  if (doc.y + footerHeight > bottom()) doc.addPage();
  doc.y += 16;
  doc.fillColor(COLOR_MUTED);
  for (const line of footerLines) doc.text(line, left, doc.y, { width });

  doc.end();
  return done;
}
