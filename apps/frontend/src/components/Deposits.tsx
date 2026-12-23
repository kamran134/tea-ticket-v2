import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Zone } from '../types';
import type { CartLine } from '../lib/cart';

export const noDeposit = { depositMode: 'NONE' as NonNullable<Zone['depositMode']>, depositAmount: 0, depositNote: '' };
type Deposit = typeof noDeposit;
export function DepositFields({ value, change, table }: { value: Deposit; change: (v: Deposit) => void; table: boolean }) {
  return <fieldset className="w-full flex flex-wrap items-center gap-2 text-sm">
    <legend className="text-xs mb-1">Депозит в заведении</legend>
    <select className="border rounded-lg p-2 max-w-full" value={value.depositMode} onChange={e =>
      change(e.target.value === 'NONE' ? noDeposit : {...value, depositMode: e.target.value as Deposit['depositMode']})}>
      <option value="NONE">Без депозита</option><option value="PERSON">На человека</option>
      {table && <option value="WHOLE">За стол · только целиком</option>}
      {table && <option value="TABLE">За стол · продажа по местам</option>}
    </select>
    {value.depositMode !== 'NONE' && <>
      <input className="w-28 border rounded-lg p-2" required aria-label="Сумма депозита" placeholder="Сумма" type="number" step=".01" min=".01"
        value={value.depositAmount || ''} onChange={e => change({...value, depositAmount:Number(e.target.value)})}/> ₼
      <input className="w-full border rounded-lg p-2" placeholder="Дополнительные условия" maxLength={300} value={value.depositNote} onChange={e => change({...value,depositNote:e.target.value})}/>
    </>}
  </fieldset>;
}

const copy = {
  ru: ['Депозит в заведении', 'на человека', 'за весь стол', 'только целиком', 'Оплачивается отдельно в заведении. Скидки на билеты не распространяются на депозит.', 'Я ознакомлен(а) с условиями депозита и согласен(на) с ними', 'Назад', 'Продолжить'],
  az: ['Məkanda depozit', 'adam başına', 'bütün masa üçün', 'yalnız bütöv masa', 'Məkanda ayrıca ödənilir. Bilet endirimləri depozitə şamil edilmir.', 'Depozit şərtlərini oxudum və qəbul edirəm', 'Geri', 'Davam et'],
  en: ['Venue deposit', 'per guest', 'for the entire table', 'whole table only', 'Paid separately at the venue. Ticket discounts do not apply to deposits.', 'I have read and accept the deposit terms', 'Back', 'Continue'],
};
function useLabels() {
  const { i18n } = useTranslation();
  return i18n.language === 'az' ? copy.az : i18n.language === 'en' ? copy.en : copy.ru;
}
export function useDepositDescription() {
  const labels = useLabels();
  return (zone: Zone, separator = ' · ') => {
    if (!zone.depositMode || zone.depositMode === 'NONE') return '';
    const unit = labels[zone.depositMode === 'PERSON' ? 1 : 2];
    return `${separator}${labels[0]}: ${zone.depositAmount} ₼ ${unit}${zone.depositNote ? ' · ' + zone.depositNote : ''}`;
  };
}
export function DepositLabel({ zone, count = 1 }: { zone: Zone; count?: number }) {
  const l = useLabels();
  if (!zone.depositMode || zone.depositMode === 'NONE') return null;
  const person = zone.depositMode === 'PERSON';
  return <span className="block text-sm font-medium">{l[0]} · {zone.depositAmount} ₼ {l[person ? 1 : 2]}
    {person && count > 1 && ' × ' + count + ' = ' + Number((count * zone.depositAmount!).toFixed(2)) + ' ₼'}
    {zone.depositMode === 'WHOLE' && ' · ' + l[3]} {zone.depositNote}</span>;
}
export function depositTerms(zones: Zone[], cart: CartLine[]) {
  return Object.fromEntries(zones.filter(z => z.depositMode && z.depositMode !== 'NONE' && cart.some(l => l.zoneId === z.id))
    .map(z => [z.id, JSON.stringify([z.depositMode, z.depositAmount, z.depositNote])]));
}
export function DepositSummary({ zones, cart }: { zones: Zone[]; cart: CartLine[] }) {
  const l = useLabels();
  const terms = depositTerms(zones, cart);
  if (!Object.keys(terms).length) return null;
  return <div className="deposit-summary rounded-xl border p-4 text-sm space-y-3">
    {zones.filter(z => terms[z.id]).map(zone => {
      const lines = cart.filter(line => line.zoneId === zone.id);
      return [...new Set(lines.map(line => line.tableNumber))].map(number =>
        <div key={zone.id + '/' + number}><strong>{zone.name} {number != null && ' · №' + number}</strong>
          <DepositLabel zone={zone} count={lines.filter(line => line.tableNumber === number).reduce((sum,line) => sum + line.quantity,0)} />
        </div>);
    })}
    <p>{l[4]}</p>
  </div>;
}
export function DepositDialog({ zones, cart, close, confirm }: {
  zones: Zone[]; cart: CartLine[]; close: () => void; confirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [ok, setOk] = useState(false);
  const l = useLabels();
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} aria-label={l[0]} onCancel={close} className="deposit-dialog m-auto rounded-2xl w-[92%] max-w-md p-6">
    <h2 className="text-xl font-bold mb-4">{l[0]}</h2>
    <DepositSummary zones={zones} cart={cart}/>
    <label className="my-5 flex gap-3"><input type="checkbox" checked={ok} onChange={e => setOk(e.target.checked)}/>{l[5]}</label>
    <div className="flex justify-between">
      <button type="button" onClick={close}>{l[6]}</button>
      <button type="button" className="bg-green-600 text-white hover:bg-green-700 font-semibold rounded-lg px-5 py-3 disabled:opacity-50" disabled={!ok} onClick={confirm}>{l[7]}</button>
    </div>
  </dialog>;
}
