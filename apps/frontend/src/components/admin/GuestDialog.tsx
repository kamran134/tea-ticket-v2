import { useEffect, useState, useRef } from 'react';
import { eventTiming, EVENT_VISIBILITY_MS } from '../../lib/eventTiming';
import type { Venue } from '../../types';
import { adminRequest, downloadGuests } from '../../services/api';
import { toast } from '../../services/toast';

type Link = { id: string; format: string; label: string; expiresAt: string; revokedAt: string | null; bookings: boolean };
const time = (date: string | number) => new Date(date).toLocaleString('ru-RU',{timeZone:'Asia/Baku'});
const field = 'rounded-lg border bg-white p-2 w-full';
export function GuestDialog({venue,close}: {venue: Venue; close: () => void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const path = 'guests/' + venue.id;
  const [links,setLinks] = useState<Link[]>([]);
  const [label,setLabel] = useState('');
  const [format,setFormat] = useState('xlsx');
  const [bookings,setBookings] = useState(false);
  const [period,setPeriod] = useState('end');
  const [custom,setCustom] = useState('');
  const [issued,setIssued] = useState<{id:string; url:string}>();
  const [busy,setBusy] = useState(false);
  const [now,setNow] = useState(Date.now);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const timer = setInterval(() => setNow(Date.now()),1000);
    adminRequest<Link[]>(path).then(setLinks).catch(() => toast.error('Не удалось получить ссылки'));
    return () => { el.close(); clearInterval(timer); };
  },[path]);
  const deadline = venue.date ? Date.parse(venue.date) + EVENT_VISIBILITY_MS : 0;
  const canIssue = deadline > now && eventTiming(venue,now) !== 'past';
  async function run(action: () => Promise<void>) {
    setBusy(true);
    try { await action(); } catch(e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  async function create() {
    const end = period === 'custom' ? Date.parse(custom + ':00+04:00') : period === 'end' ? deadline : Date.now() + Number(period)*3600000;
    if (!end || end <= Date.now()) throw new Error('Укажите будущую дату и время');
    const {link,secret} = await adminRequest<{link:Link;secret:string}>(path,'POST',{
      label,format,bookings,expiresAt:new Date(Math.min(end,deadline)).toISOString(),
    });
    setLinks(prev => [link,...prev]);
    setIssued({id:link.id,url:location.origin + '/#guests=' + secret});
  }
  return <dialog ref={dialog} onCancel={close} className="m-auto w-[min(94vw,500px)] max-h-[90dvh] rounded-2xl backdrop:bg-black/50 bg-white text-inherit p-5 space-y-4 text-sm">
    <div className="flex justify-between"><h2 className="font-bold text-lg">Список гостей · {venue.name}</h2>
      <button onClick={close} aria-label="Закрыть" className="text-xl">×</button></div>
    <div className="flex gap-3">
      <select className={field} value={format} aria-label="Формат" onChange={e => setFormat(e.target.value)}>
        <option value="xlsx">Excel</option><option value="pdf">PDF</option>
      </select>
      <button disabled={busy} className="border rounded-lg px-4" onClick={() => run(() => downloadGuests(venue.id + '/file',{format,bookings,label},true))}>Скачать</button>
    </div>
    <label className="flex gap-2"><input type="checkbox" checked={bookings} onChange={e => setBookings(e.target.checked)}/>Включить активные брони помимо подтверждённых билетов</label>
    {canIssue && <>
      <input className={field} placeholder="Кому выдаётся ссылка" maxLength={80} value={label} onChange={e=>setLabel(e.target.value)}/>
      <select className={field} value={period} aria-label="Срок ссылки" onChange={e=>setPeriod(e.target.value)}>
        <option value="end">До завершения мероприятия</option><option value="1">1 час</option>
        <option value="24">24 часа</option><option value="custom">Указать дату и время</option>
      </select>
      {period === 'custom' && <input className={field} type="datetime-local" value={custom} onChange={e=>setCustom(e.target.value)}/>}
      <p>Любой, у кого есть ссылка, сможет скачать имена и телефоны. Срок ограничен {time(deadline)} (Баку).</p>
      <button disabled={busy} className="w-full rounded-xl bg-brand text-neutral-950 p-3 font-semibold" onClick={() => run(create)}>Создать ссылку</button>
      {issued && links.some(l => l.id === issued.id && Date.parse(l.expiresAt) > now && !l.revokedAt) &&
        <div className="space-y-2"><input className={field} readOnly onFocus={e=>e.target.select()} value={issued.url}/>
          <button className="font-semibold" onClick={() => run(async () => { await navigator.clipboard.writeText(issued.url); toast.success('Скопировано'); })}>Скопировать ссылку</button>
          <p>После закрытия окна скопировать её повторно нельзя.</p></div>}
    </>}
    {links.map(l => <div key={l.id} className="border-t pt-2 flex items-center justify-between gap-3">
      <div>{l.label || 'Без имени'} · {l.format.toUpperCase()}{l.bookings && ' · с бронями'}<br/>
        {l.revokedAt ? 'Отозвана' : !canIssue || Date.parse(l.expiresAt) <= now ? 'Истекла' : 'До ' + time(Math.min(deadline,Date.parse(l.expiresAt)))}</div>
      {!l.revokedAt && canIssue && Date.parse(l.expiresAt) > now && <button disabled={busy} className="text-red-600" onClick={() => run(async () => {
        await adminRequest(path + '/' + l.id,'DELETE');
        setLinks(prev => prev.map(item => item.id === l.id ? {...item,revokedAt:new Date().toISOString()} : item));
      })}>Отозвать</button>}
    </div>)}
  </dialog>;
}
