import { eventTiming } from '../../lib/eventTiming';
import { useEffect, useState, useRef } from 'react';
import { RegisterForm } from '../RegisterForm';
import type { Venue } from '../../types';
import { api, gifts } from '../../services/api';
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
  const [editing, edit] = useState(false);
  const [order, book] = useState<Order>();
  const [ticket, setTicket] = useState('');
  const [draft, set] = useState(empty);
  const [search, filter] = useState('');
  const [error, warn] = useState('');
  const [busy, lock] = useState(false);
  async function load(path = '', body?: unknown) {
    lock(true); warn('');
    try {
      if (path) await gifts('/admin/' + path, body);
      setData(await gifts<Catalog & {orders: Order[]; deliveryReady: boolean}>('/admin'));
      if (path === 'options') { set(empty); edit(false); }
    } catch (e) { warn((e as Error).message); }
    finally { lock(false); }
  }
  useEffect(() => { void load(); }, []);
  return <div className="space-y-5">
    {error && <p role="alert" className="text-red-600">{error}</p>}
    {data && <>
      {!data.deliveryReady && <p role="alert">Продажи недоступны. Настройте отправку почты на сервере.</p>}
      <label className="flex items-center gap-3 font-semibold bg-white rounded-xl p-4">
        <input type="checkbox" checked={data.enabled} disabled={busy} onChange={e => void load('settings', { enabled: e.target.checked })} />
        Продажа сертификатов на сайте
      </label>
      <section className="bg-white rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap gap-3 items-center justify-between">
          <h2 className="font-semibold text-lg">Товары · {data.options.length}</h2>
          <button className="bg-brand text-neutral-950 rounded-xl px-4 py-3 font-semibold" onClick={() => { set(empty); edit(true); }}>+ Создать сертификат</button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.options.map(o => <button key={o.id} onClick={() => { set(o); edit(true); }}
            className="text-left rounded-xl border border-gray-200 hover:border-brand p-4 space-y-2">
            <strong className="block break-words">{o.title}</strong>
            <span className="block text-sm">{o.quantity} бил. · {o.price} ₼ · {o.days ? o.days + ' дн.' : 'до ' + giftDate(o.until!)}</span>
            <span className="flex justify-between text-xs gap-2">
              <span>{!o.active ? 'Выключен' : o.until && Date.parse(o.until) <= Date.now() ? 'Срок истёк' : 'Активен'}</span>
              <span className="underline">Изменить</span>
            </span>
          </button>)}
        </div>
        {editing && <GiftDialog title={draft.id ? 'Изменить сертификат' : 'Создать сертификат'} close={() => edit(false)}>
          {error && <p role="alert">{error}</p>}
        <form className="grid sm:grid-cols-2 gap-3 text-sm" onSubmit={e => { e.preventDefault(); void load('options', {...draft, price: Number(draft.price)}); }}>
          <label>Название<input className={input} required maxLength={100} value={draft.title} onChange={e => set({...draft,title:e.target.value})}/></label>
          <label>Количество билетов (1–50)<input className={input} type="number" required min="1" max="50" value={draft.quantity || ''} onChange={e => set({...draft,quantity:Number(e.target.value)})}/></label>
          <label>Цена, ₼<input className={input} required type="number" min="0.01" step="0.01" value={draft.price} onChange={e => set({...draft,price:e.target.value})}/></label>
          <label>Срок действия<select className={input} value={draft.days === null ? 'fixed' : 'days'} onChange={e => set({...draft,days:e.target.value === 'days' ? 180 : null,until:null})}>
            <option value="days">Дней с покупки</option><option value="fixed">До даты включительно</option></select></label>
          {draft.days === null ? <input aria-label="Последний день" className={input} type="date" required value={draft.until?.slice(0,10) ?? ''} onChange={e => set({...draft,until:e.target.value ? e.target.value + 'T19:59:59.999Z' : null})}/>
            : <input aria-label="Дней с покупки" className={input} type="number" min="1" max="3650" required value={draft.days || ''} onChange={e => set({...draft,days:Number(e.target.value)})}/>}
          <label className="self-center"><input type="checkbox" checked={draft.active} onChange={e => set({...draft,active:e.target.checked})}/> Показывать на сайте</label>
          <button disabled={busy} className="bg-brand text-neutral-950 font-bold rounded-lg p-2">{draft.id ? 'Сохранить' : 'Добавить вариант'}</button>
          <button type="button" onClick={() => edit(false)}>Отмена</button>
        </form>
        </GiftDialog>}
      </section>
      <section className="bg-white rounded-xl p-5 space-y-4">
      <h2 className="font-semibold text-lg">Купленные сертификаты · {data.orders.length}</h2>
      <input className={input} placeholder="Номер, имя, телефон или email" value={search} onChange={e => filter(e.target.value)}/>
      {data.orders.filter(o => [o.code,o.name,o.phone,o.email].join(' ').toLowerCase().includes(search.trim().toLowerCase())).map(o =>
        <article data-clarity-mask="true" key={o.id} className={`border rounded-xl p-4 text-sm space-y-2 break-words ${
          o.concert ? 'bg-red-500/10 border-red-500/30' : 'bg-green-500/10 border-green-500/30'
        }`}>
          <strong>{o.code} · {o.quantity} бил. · {o.price} ₼</strong>
          <div>{o.name} · {o.email} · {o.phone}</div>
          <div>До {giftDate(o.until)} · Письмо — {deliveryLabels[o.delivery] ?? 'Нет данных'}</div>
          {o.concert ? <p>Использован · {o.concert}</p> : Date.parse(o.until) <= Date.now() ? 'Истёк' : <div className="flex flex-wrap gap-4 items-center">
            {!o.blocked && <button disabled={busy} className="rounded-lg px-4 py-2.5 font-semibold bg-green-700 text-white"
              onClick={() => { setTicket(''); book(o); }}>Забронировать</button>}
            <button disabled={busy} onClick={() => void load('orders', {id:o.id,blocked:!o.blocked})}>{o.blocked ? 'Разблокировать' : 'Заблокировать'}</button>
          </div>}
        </article>)}
      {!data.orders.length && <p className="text-sm">Покупок пока нет</p>}
      </section>
      {order && <GiftDialog title={order.code} close={() => book(undefined)}>
        {ticket ? <div className="space-y-4">
          <p>Бронь подтверждена. Сертификат погашен.</p>
          <a className="underline" href={'/ticket?id=' + encodeURIComponent(ticket)} target="_blank" rel="noreferrer">Открыть билеты</a>
        </div> : <GiftBooking order={order} done={id => { setTicket(id); void load(); }} />}
      </GiftDialog>}
    </>}
  </div>;
}


function GiftDialog({ title, close, children }: { title: string; close: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-label={title} data-gift-dialog
    onCancel={e => { e.preventDefault(); if (!ref.current?.querySelector('.seat-map-overlay')) close(); }}
    className="app-bg m-auto w-[min(96vw,620px)] max-h-[92dvh] overflow-auto overscroll-contain rounded-2xl bg-white dark:bg-zinc-900 dark:text-white backdrop:bg-black/70">
    <header className="sticky top-0 z-10 flex items-center justify-between px-5 py-3 bg-white dark:bg-zinc-900 border-b border-gray-200">
      <strong>{title}</strong><button className="size-10 rounded-full border" aria-label="Закрыть" onClick={close}>✕</button>
    </header>
    <div className="p-4 space-y-4">{children}</div>
  </dialog>;
}

function GiftBooking({ order, done }: { order: Order; done: (id: string) => void }) {
  const [venues, setVenues] = useState<Venue[]>();
  const [slug, select] = useState('');
  const [failed, fail] = useState(false);
  useEffect(() => {
    api.getVenues({ upcoming: true }).then(list => setVenues(list.filter(v =>
      v.active && !v.soon && !v.salesDisabled && v.date && eventTiming(v) === 'active'
    ))).catch(() => fail(true));
  }, []);
  return <>
    <p>Билетов по сертификату · <strong>{order.quantity}</strong></p>
    <label className="block text-sm">Мероприятие
      <select className={input} value={slug} onChange={e => select(e.target.value)} disabled={!venues?.length}>
        <option value="">{failed ? 'Ошибка загрузки' : !venues ? 'Загрузка…' : venues.length ? 'Выберите концерт' : 'Нет активных мероприятий'}</option>
        {venues?.map(v => <option key={v.id} value={v.slug}>{giftDate(v.date!)} · {v.name}</option>)}
      </select>
    </label>
    {slug && <RegisterForm key={slug} slug={slug} gift={order} onBooked={done} />}
  </>;
}
