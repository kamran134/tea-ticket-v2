import { BuyerFields, validBuyer } from './BuyerFields';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, gifts, giftPdfUrl } from '../services/api';
import { PublicLayout } from './PublicLayout';

export interface GiftOption {
  id: string; title: string; quantity: number; price: string; days: number | null; until: string | null; active: boolean;
}
export interface Catalog { enabled: boolean; options: GiftOption[] }
export function giftDate(date: string) {
  return new Date(date).toLocaleDateString('ru-RU', { timeZone: 'Asia/Baku' });
}
const labels = {
  ru: ['Один концерт • Любые места', 'Билетов', 'Действует до', 'Срок в днях', 'Имя', 'Телефон', 'Email для отправки PDF', 'Оплатить', 'До концерта свяжитесь с нами для бронирования мест. Если предусмотрен депозит, он оплачивается отдельно в заведении.', 'Продажи закрыты', 'Проверяем оплату…', 'Оплата получена. Сертификат отправим на указанную при покупке почту.', 'Оплата пока не подтверждена. Обратитесь в поддержку.', 'Не удалось выполнить запрос. Попробуйте ещё раз.'],
  az: ['Bir konsert • İstənilən yer', 'Bilet sayı', 'Son tarix', 'Gün sayı', 'Ad', 'Telefon', 'PDF üçün e-poçt', 'Ödə', 'Yer ayırmaq üçün əvvəlcədən bizimlə əlaqə saxlayın. Depozit varsa, məkanda ayrıca ödənilir.', 'Satış bağlıdır', 'Ödəniş yoxlanılır…', 'Ödəniş alındı. Sertifikat göstərdiyiniz e-poçta göndəriləcək.', 'Ödəniş təsdiqlənməyib. Bizimlə əlaqə saxlayın.', 'Xəta baş verdi. Yenidən cəhd edin.'],
  en: ['One concert • Any seats', 'Tickets', 'Valid through', 'Valid for (days)', 'Name', 'Phone', 'Email for PDF delivery', 'Pay', 'Contact us in advance to reserve seats. Any applicable deposit is paid separately at the venue.', 'Sales are closed', 'Checking payment…', 'Payment received. We’ll send the certificate to the email you entered at checkout.', 'Payment not confirmed. Please contact support.', 'Request failed. Please try again.'],
};

export function GiftPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'az' || i18n.language === 'en' ? i18n.language : 'ru';
  const l = labels[lang];
  useEffect(() => { document.title = t('header.gifts') + ' — Tickets Bir Manat'; }, [t, lang]);
  const [options, setOptions] = useState<GiftOption[]>();
  const [chosen, choose] = useState<GiftOption>();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState<string>();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const params = new URLSearchParams(location.search);
  const payment = params.get('paymentId'), token = params.get('returnToken');
  const [message, setMessage] = useState(10);
  useEffect(() => {
    if (!payment || !token) {
      gifts<Catalog>().then(data => { setOptions(data.options); choose(data.options[0]); }).catch(() => setError(true));
      return;
    }
    let stopped = false, tries = 0;
    async function poll() {
      const result = await api.getPaymentStatus(payment!, token!).catch(() => null);
      if (stopped) return;
      if (result?.status === 'SUCCEEDED') setMessage(11);
      else if (++tries >= 30 || ['FAILED','CANCELLED','EXPIRED','REQUIRES_REVIEW'].includes(result?.status ?? '')) setMessage(12);
      else window.setTimeout(() => { if (!stopped) void poll(); }, 2500);
    }
    void poll();
    return () => { stopped = true; };
  }, [payment, token]);

  return <PublicLayout><main className="mx-auto w-full max-w-4xl p-5 sm:p-12">
    <h1 className="text-3xl sm:text-5xl font-bold mb-5">{t('header.gifts')}</h1>
    {payment && token ? <div role="status">{l[message]}
      {message === 11 && <a className="block mt-5 underline" href={giftPdfUrl(token)}>
        {lang === 'ru' ? 'Скачать PDF' : lang === 'az' ? 'PDF yüklə' : 'Download PDF'}
      </a>}
    </div> : <>
      <p className="mb-6">{l[0]}</p>
      {options?.length === 0 && <p>{l[9]}</p>}
      <div className="grid sm:grid-cols-2 gap-4">
        {options?.map(o => <button key={o.id} type="button" onClick={() => choose(o)} aria-pressed={o === chosen}
          className={'relative overflow-hidden rounded-2xl p-6 text-left text-[#fff3db] bg-gradient-to-br from-[#21192e] to-[#602444] ' + (o === chosen ? 'ring-4 ring-[#ff805f]' : '')}>
          <span aria-hidden className="absolute -right-12 -bottom-10 size-40 rounded-full border-[12px] border-[#ffca79]" style={{background:'radial-gradient(circle,#21192e 6%,#ff805f 7% 28%,transparent 29%),repeating-radial-gradient(#21192e 0 3px,#79506b 4px)'}} />
          <span className="relative block font-bold text-xl mr-14">{o.title}</span>
          <span className="relative block my-2">{l[1]} · {o.quantity}</span>
          <span className="relative block text-sm">{o.until ? l[2] + ' ' + giftDate(o.until) : l[3] + ' · ' + o.days}</span>
          <strong className="block text-2xl mt-6 text-[#ffca79]">{o.price} ₼</strong>
        </button>)}
      </div>
      {chosen && <form className="mt-8 space-y-4" onSubmit={async e => {
        e.preventDefault();
        if (!validBuyer(name, phone, email)) return;
        setBusy(true); setError(false);
        try {
          const result = await gifts<{redirectUrl:string}>('/buy', {
            name: name.trim(), phone, email: email.trim(), ...chosen, optionId: chosen.id, lang,
          });
          location.assign(result.redirectUrl);
        } catch { setBusy(false); setError(true); }
      }}>
        <p>{l[8]}</p>
        <BuyerFields {...{name, phone, email, setName, setPhone, setEmail}} emailLabel={l[6]} />
        <button disabled={busy || !validBuyer(name, phone, email)} className="disabled:opacity-50 rounded-xl bg-brand px-6 py-3 font-bold text-neutral-950">{busy ? '…' : l[7] + ' ' + chosen.price + ' ₼'}</button>
      </form>}
    </>}
    {error && <p role="alert" className="text-red-500 mt-4">{l[13]}</p>}
  </main></PublicLayout>;
}
