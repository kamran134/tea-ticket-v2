import PDFDocument from 'pdfkit';
import type { GiftOrder } from '@prisma/client';

const copy = {
  ru: ['Подарочный', 'сертификат', 'Один концерт • Любые места', 'БИЛЕТОВ', 'ДЕЙСТВУЕТ ДО', 'НОМЕР СЕРТИФИКАТА',
    'Перед использованием сертификата просим вас заранее связаться с нами, чтобы мы забронировали для вас место на мероприятии.',
    'Если для выбранных мест предусмотрен депозит, он оплачивается отдельно в заведении.', 'Ваш подарочный сертификат во вложении.'],
  az: ['Hədiyyə', 'sertifikatı', 'Bir konsert • İstənilən yer', 'BİLET SAYI', 'SON TARİX', 'SERTİFİKAT NÖMRƏSİ',
    'Sertifikatdan istifadə etməzdən əvvəl tədbirdə sizin üçün yer ayırmağımız üçün bizimlə əvvəlcədən əlaqə saxlayın.',
    'Seçilmiş yerlər üçün depozit nəzərdə tutulubsa, o, məkanda ayrıca ödənilir.', 'Hədiyyə sertifikatınız məktuba əlavə olunub.'],
  en: ['Gift', 'certificate', 'One concert • Any seats', 'TICKETS', 'VALID THROUGH', 'CERTIFICATE NUMBER',
    'Please contact us in advance before using your certificate so we can reserve your seats at the event.',
    'If a deposit applies to your seats, it is paid separately at the venue.', 'Your gift certificate is attached.'],
};

export function giftCopy(lang: string) {
  return lang === 'az' ? copy.az : lang === 'en' ? copy.en : copy.ru;
}

type Printable = Pick<GiftOrder, 'lang' | 'quantity' | 'code' | 'until'>;

export async function giftPdf(order: Printable, email: string): Promise<Buffer> {
  if (!order.code || !order.until) throw new Error('Unissued certificate');
  const t = giftCopy(order.lang);
  const doc = new PDFDocument({ size: [800, 500], margin: 0, info: { Title: 'BIR MANAT BAND • ' + order.code } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));
  });
  for (const family of ['Sans', 'Sans-Bold', 'Serif']) {
    doc.registerFont(family, require.resolve('dejavu-fonts-ttf/ttf/DejaVu' + family + '.ttf'));
  }
  const ink = '#21192e', paper = '#fff3db', gold = '#ffca79', coral = '#ff805f';
  function line(s: string, x: number, y: number, size: number, color = ink, font = 'Sans', spacing = 0) {
    doc.font(font).fontSize(size).fillColor(color).text(s, x, y, { lineBreak: false, characterSpacing: spacing });
  }
  doc.rect(0, 0, 800, 500).fill(paper);
  doc.save().rect(0, 0, 800, 258).clip();
  doc.rect(0, 0, 800, 258).fill(doc.linearGradient(0, 0, 800, 200).stop(0, ink).stop(1, '#602444'));
  doc.circle(651, 191, 161).fill(doc.linearGradient(0, 30, 0, 270).stop(0, gold).stop(1, coral));
  doc.circle(651, 203, 143).fill(ink);
  for (let r = 59; r < 141; r += 4) {
    doc.circle(651, 203, r).lineWidth(r % 12 === 3 ? 1 : 0.45).stroke('#79506b');
  }
  doc.circle(651, 203, 52).fill(coral).circle(651, 203, 9).fill(ink);
  for (const [x, y, r] of [[461, 126, 19], [500, 48, 9], [434, 151, 5], [754, 39, 6], [561, 151, 11]]) {
    doc.save().translate(x, y).scale(r).path('M0 -1 Q0 0 0.8 0 Q0 0 0 1 Q0 0 -0.8 0 Q0 0 0 -1').fill(gold).restore();
  }
  line('BIR MANAT BAND', 44, 30, 13, gold, 'Sans-Bold', 4);
  line(t[0], 41, 66, 51, paper, 'Serif');
  line(t[1], 41, 122, 51, paper, 'Serif');
  line(t[2], 45, 207, 16, gold);
  doc.restore();
  const fields = [[t[3], String(order.quantity)], [t[4], order.until.toLocaleDateString('ru-RU', { timeZone: 'Asia/Baku' })], [t[5], order.code]];
  fields.forEach(([label, value], i) => {
    const x = [45, 196, 442][i];
    line(label, x, 280, 10, '#854239', 'Sans-Bold', 1);
    line(value, x, 300, 21, ink, 'Sans-Bold');
  });
  doc.moveTo(45, 345).lineTo(755, 345).lineWidth(0.8).stroke('#d7bfa6');
  doc.font('Sans').fontSize(15).fillColor(ink).text(t[6], 45, 362, { width: 710, lineGap: 3 });
  line(t[7], 45, 412, 12, '#704956');
  line('+994 10 475 95 37', 45, 452, 14, ink, 'Sans-Bold');
  line(email, 247, 452, 14, ink, 'Sans-Bold');
  line('birmanat.band', 632, 452, 14, '#854239');
  doc.link(45, 449, 170, 24, 'tel:+994104759537').link(247, 449, 300, 24, 'mailto:' + email);
  doc.end();
  return done;
}
