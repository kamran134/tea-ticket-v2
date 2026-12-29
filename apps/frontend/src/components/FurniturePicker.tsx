import { useEffect, useRef, useState } from 'react';
import type { Furniture, TableShape } from '../types';
import { TableIcon, tableFootprint } from './TableIcon';
import { furnitureMarkers, oriented, preset } from './tableChairLayout';

export function furnitureSize(value: Furniture) {
  return oriented(tableFootprint(value.shape, value.slots.length), value.turn);
}

const names = { ROUND: 'Круглый', SQUARE: 'Квадратный', RECT: 'Прямоугольный', SOFA: 'Диван' };
const chip = 'rounded-lg border border-gray-300 px-3 py-2 text-sm hover:border-brand';

export function FurnitureButton({ value, open }: { value: Furniture; open: () => void }) {
  return (
    <button type="button" className={chip + ' flex items-center gap-3 text-left'} onClick={open}>
      <span className="block w-16 h-14"><TableIcon config={value} shape={value.shape}
        chairs={value.slots.length} footprint={furnitureSize(value)} /></span>
      <span>{names[value.shape]} · мест {value.slots.length}<br />
        <span className="text-brand">Настроить места</span></span>
    </button>
  );
}

interface Props {
  initial: Furniture;
  fields?: React.ReactNode;
  title: string;
  close: () => void;
  apply: (value: Furniture, action: 'apply' | 'batch' | 'copy' | 'move' | 'delete') => string | undefined;
  placed?: boolean;
  whole?: boolean;
  booked?: boolean;
}

export function FurniturePicker({ initial, title, close, apply, placed, booked, whole, fields }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string>();
  const [history, setHistory] = useState<Furniture[]>([]);
  const [assign, setAssign] = useState(0);
  const change = (next: Furniture) => {
    if (next.groups?.length !== next.slots.length) {
      next = { ...next, groups: undefined };
      setAssign(0);
    }
    setError(undefined);
    setHistory(prev => [...prev, value]);
    setValue(next);
  };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const { shape, slots, turn } = value;
  const colors = ['#96dfbf','#92c5ff','#f7c787','#d7b7fe','#f9aaba','#83dedf','#b9dc77','#edd67d','#a0aae3','#e6af88','#a7d2d8','#d5d5da'];
  const groups = value.groups;
  const size = furnitureSize(value);
  const positions = furnitureMarkers({ ...preset(shape, 12), turn }, size);
  return (
    <dialog ref={dialog} onCancel={close}
      className="hall-table-panel m-auto w-[min(96vw,440px)] max-h-[94dvh] overflow-auto rounded-2xl bg-white text-inherit backdrop:bg-black/60 p-5">
      <div className="flex items-center justify-between mb-4">
        <h3 className="font-bold text-lg">{title}</h3>
        <button type="button" onClick={close} aria-label="Закрыть" className="px-2 text-xl">×</button>
      </div>
      <div className="hall-table-content">
        <fieldset disabled={booked} className="space-y-3 min-w-0">
          {fields}
          <div className="flex flex-wrap gap-1">
            {(Object.keys(names) as TableShape[]).map(key => (
              <button type="button" key={key} aria-pressed={shape === key}
                className={chip + (shape === key ? ' bg-brand text-neutral-950' : '')}
                onClick={() => change(preset(key, key === 'SQUARE' ? 4 : slots.length, turn))}>{names[key]}</button>
            ))}
          </div>
          <div className="flex items-center flex-wrap gap-1">
            <span className="text-sm mr-1">Мест</span>
            {(shape === 'SQUARE' ? [1, 2, 3, 4] : [2, 3, 4, 5, 6, 8]).map(n => <button type="button" key={n}
              className={chip + (slots.length === n ? ' border-brand font-bold text-brand' : '')}
              onClick={() => change(preset(shape, n, turn))}>{n}</button>)}
          </div>
          <div className="rounded-xl bg-gray-50 p-4">
            <div className="relative mx-auto" style={{ aspectRatio: size.cols / size.rows,
              width: `min(100%, ${300 * size.cols / size.rows}px)` }}>
              <TableIcon shape={shape} config={value} footprint={size} chairs={slots.length} showChairs={false} />
              {positions.map((m, slot) => {
                const index = slots.indexOf(slot);
                const selected = index !== -1;
                return <button key={slot} type="button" aria-pressed={selected}
                  aria-label={assign && groups ? `Место ${index + 1}, назначить группу ${assign}` : selected ? `Убрать место ${index + 1}` : `Добавить место в позицию ${slot + 1}`}
                  disabled={assign && groups ? !selected : selected && slots.length === 1}
                  className={'absolute -translate-x-1/2 -translate-y-1/2 rounded-full w-7 h-7 sm:w-8 sm:h-8 font-semibold text-sm ' +
                    (selected ? 'bg-brand text-neutral-950 shadow' : 'bg-white text-gray-700 border border-dashed border-gray-400 hover:border-brand')}
                  style={{ backgroundColor: selected && groups ? colors[groups[index]-1] : undefined, left: m.x / size.cols * 100 + '%', top: m.y / size.rows * 100 + '%' }}
                  onClick={() => assign && groups ? change({ ...value, groups: groups.map((g,i) => index === i ? assign : g) }) :
                    change({ ...value, slots: selected ? slots.filter(i => i !== slot) : [...slots, slot] })}>
                  {selected ? index + 1 : '+'}
                </button>;
              })}
            </div>
          </div>
          <p className="text-sm">{booked ? 'Есть бронирования. Можно скопировать стол.' :
            assign && groups ? 'Нажимайте на места на схеме, чтобы назначить выбранную группу.' :
            'Нажмите «+», чтобы добавить место, или номер, чтобы убрать его.'}</p>
          <div className="border-t pt-3 space-y-2">
            <strong>Формат продажи</strong>
            {whole ? <p className="text-sm">Зона с депозитом за весь стол. Чтобы разделить места, измените условия депозита зоны.</p> : <>
            <div className="flex flex-wrap gap-1">
              {[0,slots.length,2,3].filter((n,i,a) => n <= slots.length && a.indexOf(n) === i).map(n =>
                <button type="button" key={n} className={chip} onClick={() => {
                  change({...value, groups: n ? slots.map((_,i) => Math.floor(i/n)+1) : undefined});
                  setAssign(0);
                }}>{!n ? 'По одному' : n === slots.length ? 'Весь стол' : 'По ' + n}</button>)}
              {slots.length === 5 && <button type="button" className={chip} onClick={() => {
                change({...value,groups:[1,1,2,2,2]}); setAssign(0);
              }}>2 + 3</button>}
              <button type="button" className={chip} onClick={() => {
                change({...value,groups:groups ?? slots.map((_,i) => i+1)}); setAssign(1);
              }}>Вручную</button>
            </div>
            <p className="text-sm">{groups ? 'Группы · ' + [...new Set(groups)].map(g => groups.filter(id => g === id).length).join(' + ') : 'Каждое место отдельно'}</p>
            {groups && <>
              <div className="flex gap-1 flex-wrap">
                {slots.map((_,i) => <button key={i} type="button" aria-pressed={assign === i+1}
                  style={{backgroundColor:colors[i]}} className={chip + ' text-neutral-950 ' + (assign === i+1 ? 'ring-2 ring-black' : '')}
                  onClick={() => setAssign(i+1)}>№{i+1}</button>)}
              </div>
              <p className="text-xs">Выберите номер группы и отметьте стулья. Одинаковые цвета продаются вместе.</p>
              {!!assign && <button type="button" className="underline text-sm" onClick={() => setAssign(0)}>Завершить распределение</button>}
            </>}
            {placed && <button type="button" className="text-sm underline" onClick={() => setError(apply(value,'batch'))}>
              Применить формат ко всем незабронированным столам зоны на {slots.length} мест
            </button>}
            </>}
          </div>
          <div className="flex items-center justify-between gap-1">
            <button type="button" className={chip} onClick={() => change({ ...value, turn: (turn + 1) % 4 })}>↻ 90°</button>
            <strong>Мест · {slots.length}</strong>
            <button type="button" className={chip + ' disabled:opacity-40'} disabled={!history.length}
              onClick={() => { setValue(history[history.length - 1]); setHistory(history.slice(0, -1)); }}>Отменить</button>
          </div>
        </fieldset>
        {placed && <div className="flex flex-wrap justify-between gap-2 text-sm mt-4">
          <button type="button" onClick={() => apply(value, 'copy')}>Дублировать</button>
          {!booked && <>
            <button type="button" onClick={() => setError(apply(value, 'move'))}>Переместить</button>
            <button type="button" className="text-red-500" onClick={() => apply(value, 'delete')}>Удалить</button>
          </>}
        </div>}
      </div>
      {error && <p role="alert" className="text-sm text-red-500 mt-3">{error}</p>}
      <button type="button" className="mt-4 w-full py-3 rounded-xl font-semibold bg-brand text-neutral-950 hover:bg-brand-hover"
        onClick={() => booked ? close() : setError(apply(value, 'apply'))}>{booked ? 'Закрыть' : 'Применить'}</button>
    </dialog>
  );
}
