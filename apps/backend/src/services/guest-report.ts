import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { prisma } from '../db';

export async function guestReport(venue: {id: string; name: string; date: Date | null}, bookings: boolean, format: string) {
  const tickets = await prisma.ticket.findMany({
    where: { venueId: venue.id },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true, groupId: true, name: true, buyerName: true, phone: true, status: true,
      expiresAt: true, zoneId: true, zoneName: true, tableId: true, table: { select: { number: true } },
      seat: { select: { posInSection: true, rowNumber: true, numberInRow: true, number: true } },
    },
  });
  // Resolve legacy orders before filtering: the buyer's own seat may have been refunded.
  const buyers = new Map<string, { name: string; phone: string }>();
  for (const ticket of tickets) {
    const order = ticket.groupId ?? ticket.id;
    if (!buyers.has(order) || ticket.buyerName) {
      buyers.set(order, { name: ticket.buyerName || ticket.name, phone: ticket.phone });
    }
  }

  type Allocation = { zone: string; table?: number; seats: string[]; count: number; status: string };
  type Buyer = { name: string; phone: string; allocations: Map<string, Allocation>; count: number };
  const rows = new Map<string, Buyer>();
  const tables = new Set<string>();
  let total = 0;
  const now = new Date();
  for (const t of tickets) {
    if (t.status !== 'CONFIRMED' && !(bookings && (t.status === 'PENDING' ||
        (t.status === 'BOOKED' && (!t.expiresAt || t.expiresAt > now))))) continue;
    const order = t.groupId ?? t.id;
    const buyer = buyers.get(order)!;
    const phone = buyer.phone.replace(/\D/g, '');
    const name = buyer.name.trim().replace(/\s+/g, ' ').toLowerCase();
    const key = phone && name ? JSON.stringify([name, phone]) : order;
    const row = rows.get(key) ?? { ...buyer, allocations: new Map<string, Allocation>(), count: 0 };
    const location = JSON.stringify([t.zoneId, t.tableId, t.status]);
    const part: Allocation = row.allocations.get(location) ?? {
      zone: t.zoneName, table: t.table?.number, seats: [], count: 0,
      status: t.status === 'CONFIRMED' ? 'Подтверждён' : t.status === 'BOOKED' ? 'Бронь' : 'Ожидает',
    };
    if (t.tableId) tables.add(t.tableId);
    if (t.seat) part.seats.push(t.tableId ? String(t.seat.posInSection + 1) :
      t.seat.rowNumber != null ? t.seat.rowNumber + '/' + (t.seat.numberInRow ?? t.seat.number) : String(t.seat.number));
    part.count++;
    row.allocations.set(location, part);
    row.count++;
    total++;
    rows.set(key, row);
  }
  const title = [venue.name, venue.date?.toLocaleString('ru-RU', { timeZone: 'Asia/Baku' })].filter(Boolean).join(' · ');
  const heading = ['Покупатель', 'Телефон', 'Зона', 'Стол', 'Места', 'Кол-во', 'Статус'];
  const compare = (a: Allocation, b: Allocation) => a.zone.localeCompare(b.zone) || (a.table ?? 0) - (b.table ?? 0);
  const data = [...rows.values()]
    .map(row => ({ ...row, parts: [...row.allocations.values()].sort(compare) }))
    .sort((a,b) => compare(a.parts[0], b.parts[0]) || a.name.localeCompare(b.name))
    .map(({ name, phone, parts, count }) => {
      const zones = [...new Set(parts.map(p => p.zone))];
      const statuses = [...new Set(parts.map(p => p.status))];
      const numbers = [...new Set(parts.map(p => p.table ?? '—'))];
      const seats = parts.map(part => {
        const places = part.seats.sort((a,b) => a.localeCompare(b, 'ru', { numeric: true })).join(', ');
        return [
          zones.length > 1 && part.zone,
          numbers.length > 1 && part.table != null && 'Стол №' + part.table,
          places || 'Без номера × ' + part.count,
          statuses.length > 1 && part.status,
        ].filter(Boolean).join(' · ');
      });
      return [name, phone, zones.join('\n'), numbers.length === 1 ? numbers[0] : numbers.join(', '),
        seats.join('\n'), count, statuses.join('\n')];
    });
  const summary = 'Всего мест — ' + total + ' · Столов — ' + tables.size;
  if (format === 'xlsx') {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Гости', { views: [{ state: 'frozen', ySplit: 2 }] });
    sheet.columns = [32, 23, 25, 15, 52, 11, 20].map(width => ({ width }));
    sheet.addRow([title]);
    sheet.mergeCells('A1:G1');
    sheet.getRow(1).font = { bold: true, size: 14 };
    sheet.addRow(heading).font = { bold: true, color: { argb: 'FF126451' } };
    for (const values of data) {
      const row = sheet.addRow(values);
      row.alignment = { vertical: 'top', wrapText: true };
    }
    sheet.addRow([summary]).font = { bold: true };
    sheet.mergeCells('A' + sheet.rowCount + ':G' + sheet.rowCount);
    sheet.autoFilter = 'A2:G2';
    return Buffer.from(await book.xlsx.writeBuffer());
  }
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30 });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.font(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'));
  const widths = [165, 128, 120, 45, 160, 52, 108];
  let y = 30;
  function line(values: (string | number)[], header = false) {
    const height = Math.max(...values.map((value,i) => doc.heightOfString(String(value), { width: widths[i]-8 }))) + 12;
    if (y + height > 558 && !header) { doc.addPage(); start(); }
    let x = 30;
    if (header) doc.rect(x,y,778,height).fill('#def1ea');
    values.forEach((value,i) => {
      doc.fillColor('#163830').text(String(value),x+4,y+5,{width:widths[i]-8});
      x += widths[i];
    });
    y += height;
    doc.moveTo(30,y).lineTo(808,y).strokeColor('#d6e2df').stroke();
  }
  function start() {
    doc.fontSize(13).text(title,30,30).fontSize(10).text(summary);
    y = doc.y + 10;
    doc.fontSize(9);
    line(heading,true);
  }
  start();
  data.forEach(row => line(row));
  doc.end();
  return done;
}
