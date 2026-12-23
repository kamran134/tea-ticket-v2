import { useEffect, useState } from 'react';
import { gifts } from '../../services/api';
import { giftDate, type Catalog, type GiftOption } from '../GiftPage';

const deliveryLabels: Record<string, string> = {
  PENDING: 'В очереди', PROCESSING: 'Отправляется', ACCEPTED: 'Отправлено', DELIVERED: 'Доставлено',
  BOUNCED: 'Не доставлено', COMPLAINED: 'Жалоба', FAILED: 'Ошибка отправки',
};
interface Order {
  delivery: string;
  id: string; code: string; email: string; phone: string; name: string; quantity: number;
  until: string; concert: string | null; blocked: boolean; price: string;
}
const empty: GiftOption = { id: '', quantity: 1, price: '', title: '', days: 180, until: null, active: true };
const input = 'w-full border rounded-lg p-2 mt-1';
export function GiftsTab() {
  const [data, setData] = useState<Catalog & { orders: Order[]; deliveryReady: boolean }>();
  const [draft, set] = useState(empty);
  const [search, filter] = useState('');
  const [error, warn] = useState('');
  const [busy, lock] = useState(false);
  async function load(path = '', body?: unknown) {
    lock(true); warn('');
    try {
      if (path) await gifts('/admin/' + path, body);
      setData(await gifts<Catalog & {orders: Order[]; deliveryReady: boolean}>('/admin'));
      if (path === 'options') set(empty);
    } catch (e) { warn((e as Error).message); }
    finally { lock(false); }
  }
  useEffect(() => { void load(); }, []);
  return <div className="space-y-5">
    {error && <p role="alert" className="text-red-600">{error}</p>}
    {data && <>
      {!data.deliveryReady && <p role="alert">Продажи недоступны. Настройте отправку почты на сервере.</p>}
      <label className="flex items-center gap-3 font-semibold">
        <input type="checkbox" checked={data.enabled} disabled={busy} onChange={e => void load('settings', { enabled: e.target.checked })} />
        Продажа сертификатов на сайте
      </label>
      <section className="bg-white rounded-xl p-5 space-y-3">
        <h2 className="font-semibold">Варианты сертификатов</h2>
        {data.options.map(o => <button key={o.id} onClick={() => set(o)} className="w-full text-left border-b pb-2">
          {o.title} · {o.quantity} бил. · {o.price} ₼ · {o.days ? o.days + ' дн.' : giftDate(o.until!)} · {o.active ? 'Активен' : 'Выключен'} ✎
        </button>)}
        <form className="grid sm:grid-cols-2 gap-3 text-sm" onSubmit={e => { e.preventDefault(); void load('options', {...draft, price: Number(draft.price)}); }}>
          <label>Название<input className={input} required maxLength={100} value={draft.title} onChange={e => set({...draft,title:e.target.value})}/></label>
          <label>Количество билетов<input className={input} type="number" required min="1" max="999" value={draft.quantity || ''} onChange={e => set({...draft,quantity:Number(e.target.value)})}/></label>
          <label>Цена, ₼<input className={input} required type="number" min="0.01" step="0.01" value={draft.price} onChange={e => set({...draft,price:e.target.value})}/></label>
          <label>Срок действия<select className={input} value={draft.days === null ? 'fixed' : 'days'} onChange={e => set({...draft,days:e.target.value === 'days' ? 180 : null,until:null})}>
            <option value="days">Дней с покупки</option><option value="fixed">До даты включительно</option></select></label>
          {draft.days === null ? <input aria-label="Последний день" className={input} type="date" required value={draft.until?.slice(0,10) ?? ''} onChange={e => set({...draft,until:e.target.value ? e.target.value + 'T19:59:59.999Z' : null})}/>
            : <input aria-label="Дней с покупки" className={input} type="number" min="1" max="3650" required value={draft.days || ''} onChange={e => set({...draft,days:Number(e.target.value)})}/>}
          <label className="self-center"><input type="checkbox" checked={draft.active} onChange={e => set({...draft,active:e.target.checked})}/> Показывать на сайте</label>
          <button disabled={busy} className="bg-brand text-neutral-950 font-bold rounded-lg p-2">{draft.id ? 'Сохранить' : 'Добавить вариант'}</button>
          {draft.id && <button type="button" onClick={() => set(empty)}>Отмена</button>}
        </form>
      </section>
      <h2 className="font-semibold">Выданные сертификаты · {data.orders.length}</h2>
      <input className={input} placeholder="Номер, имя, телефон или email" value={search} onChange={e => filter(e.target.value)}/>
      {data.orders.filter(o => [o.code,o.name,o.phone,o.email].join(' ').toLowerCase().includes(search.trim().toLowerCase())).map(o =>
        <article className="bg-white rounded-xl p-4 text-sm space-y-2 break-words" key={o.id}>
          <strong>{o.code} · {o.quantity} бил. · {o.price} ₼</strong>
          <div>{o.name} · {o.email} · {o.phone}</div>
          <div>До {giftDate(o.until)} · Письмо — {deliveryLabels[o.delivery] ?? 'Нет данных'}</div>
          {o.concert ? <p>Использован · {o.concert}</p> : Date.parse(o.until) <= Date.now() ? 'Истёк' : <div className="flex gap-5">
            {!o.blocked && <button disabled={busy} className="underline" onClick={() => {
              const concert = window.prompt('После бронирования укажите концерт и дату. Сертификат будет погашен целиком.');
              if (concert?.trim()) void load('orders', {id:o.id,concert});
            }}>Отметить использованным</button>}
            <button disabled={busy} onClick={() => void load('orders', {id:o.id,blocked:!o.blocked})}>{o.blocked ? 'Разблокировать' : 'Заблокировать'}</button>
          </div>}
        </article>)}
    </>}
  </div>;
}
