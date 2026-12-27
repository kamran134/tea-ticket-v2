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
  title: string;
  close: () => void;
  apply: (value: Furniture, action: 'apply' | 'copy' | 'move' | 'delete') => string | undefined;
  placed?: boolean;
  booked?: boolean;
}

export function FurniturePicker({ initial, title, close, apply, placed, booked }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string>();
  const [history, setHistory] = useState<Furniture[]>([]);
  const change = (next: Furniture) => {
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
  const size = furnitureSize(value);
  const positions = furnitureMarkers({ ...preset(shape, 12), turn }, size);
  return (
    <dialog ref={dialog} onCancel={close}
      className="m-auto w-[min(96vw,440px)] max-h-[94dvh] overflow-auto rounded-2xl bg-white text-inherit backdrop:bg-black/60 p-5">
      <div className="flex items-center justify-between mb-4">
        <h3 className="font-bold text-lg">{title}</h3>
        <button type="button" onClick={close} aria-label="Закрыть" className="px-2 text-xl">×</button>
      </div>
      <fieldset disabled={booked} className="space-y-3 min-w-0">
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
                aria-label={selected ? `Убрать место ${index + 1}` : `Добавить место в позицию ${slot + 1}`}
                disabled={selected && slots.length === 1}
                className={'absolute -translate-x-1/2 -translate-y-1/2 rounded-full w-7 h-7 sm:w-8 sm:h-8 font-semibold text-sm ' +
                  (selected ? 'bg-brand text-neutral-950 shadow' : 'bg-white text-gray-700 border border-dashed border-gray-400 hover:border-brand')}
                style={{ left: m.x / size.cols * 100 + '%', top: m.y / size.rows * 100 + '%' }}
                onClick={() => change({ ...value, slots: selected ? slots.filter(i => i !== slot) : [...slots, slot] })}>
                {selected ? index + 1 : '+'}
              </button>;
            })}
          </div>
        </div>
        <p className="text-sm">{booked ? 'Есть бронирования. Можно скопировать стол.' :
          'Нажмите «+», чтобы добавить место, или номер, чтобы убрать его.'}</p>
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
          <button type="button" onClick={() => apply(value, 'move')}>Переместить</button>
          <button type="button" className="text-red-500" onClick={() => apply(value, 'delete')}>Удалить</button>
        </>}
      </div>}
      {error && <p role="alert" className="text-sm text-red-500 mt-3">{error}</p>}
      <button type="button" className="mt-4 w-full py-3 rounded-xl font-semibold bg-brand text-neutral-950 hover:bg-brand-hover"
        onClick={() => booked ? close() : setError(apply(value, 'apply'))}>{booked ? 'Закрыть' : 'Применить'}</button>
    </dialog>
  );
}
