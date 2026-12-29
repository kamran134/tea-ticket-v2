import { chairGroup } from '../lib/seatGroups';
import { TableIcon } from './TableIcon';
import { furnitureMarkers } from './tableChairLayout';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Furniture, Seat, ZoneTable } from '../types';
import { formatPrice } from '../types';

interface Props {
  whole?: boolean;
  config?: Furniture;
  zoneName: string;
  table: ZoneTable;
  seats: Seat[];
  selectedSeatIds: string[];
  price: number;
  currency: string;
  onToggle: (seat: Seat) => void;
  onClose: () => void;
}

export function TableSeatPicker({
  whole, config, zoneName, table, seats, selectedSeatIds, price, currency, onToggle, onClose,
}: Props) {
  const { t } = useTranslation();

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const [hover, setHover] = useState<string[]>([]);
  const ordered = [...seats].sort((a, b) => a.number - b.number || a.posInSection - b.posInSection);
  const size = { rows: table.rows ?? 1, cols: table.cols ?? 1 };
  const markers = config && config.slots.length === ordered.length ? furnitureMarkers(config, size) : null;
  const selectedHere = ordered.filter(s => selectedSeatIds.includes(s.id)).length;
  const free = ordered.filter(s => !s.occupied).length;

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-t-2xl sm:rounded-2xl max-h-[95dvh] overflow-auto p-5 w-full max-w-sm space-y-4 shadow-xl"
        onClick={e => e.stopPropagation()}
        data-testid={`table-picker-${table.id}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
          <h3 className="font-semibold text-gray-800 text-lg">
            {t('register.tableTitle', { number: table.number })}
          </h3>
          <p className="text-sm text-gray-500">
            {zoneName} · {t('quantityModal.perTicket', { price: formatPrice(price, currency) })}
          </p>
          <p className="text-xs text-gray-400 mt-1">
            {t('gridMap.tableSeatHint', { selected: selectedHere, free, total: table.chairCount })}
          </p>
          </div>
          <button type="button" aria-label={t('common.close')} onClick={onClose}
            className="shrink-0 w-10 h-10 rounded-lg border border-gray-300 font-semibold">✕</button>
        </div>

        {ordered.map(s => {
          const group = chairGroup(ordered,s,config,whole);
          return group.length > 1 && group[0] === s && <p key={s.id} className="text-sm font-semibold">
            {t('gridMap.groupHint',{ seats: group.map(item => item.number).join(', '), price: formatPrice(price * group.length,currency) })}
          </p>;
        })}
        {ordered.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-4">{t('seatPicker.notConfigured')}</p>
        ) : (
          <div className={markers ? 'relative mx-auto' : 'grid grid-cols-4 gap-2'}
            style={markers ? { aspectRatio: size.cols / size.rows, width: `min(95%, ${300 * size.cols / size.rows}px)` } : undefined}>
            {markers && <TableIcon shape={table.shape} config={config} footprint={size} chairs={ordered.length} showChairs={false} />}
            {ordered.map((seat, index) => {
              const marker = markers?.[index];
              const isSelected = selectedSeatIds.includes(seat.id);
              const group = chairGroup(ordered,seat,config,whole);
              const isOccupied = group.some(s => s.occupied);
              return (
                <button
                  key={seat.id}
                  type="button"
                  onMouseEnter={() => setHover(group.map(s => s.id))}
                  onMouseLeave={() => setHover([])}
                  disabled={isOccupied}
                  onClick={() => onToggle(seat)}
                  data-testid={`seat-${seat.id}`}
                  data-seat-id={seat.id}
                  data-seat-status={isOccupied ? 'occupied' : isSelected ? 'selected' : 'available'}
                  title={t('gridMap.tableSeatTooltip', {
                    zone: zoneName,
                    table: table.number,
                    seat: seat.number,
                    price: formatPrice(price, currency),
                    occupied: isOccupied ? ` · ${t('gridMap.occupied')}` : '',
                  })}
                  style={marker ? { left: marker.x / size.cols * 100 + '%', top: marker.y / size.rows * 100 + '%' } : undefined}
                  className={[
                    marker ? 'absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full' : 'min-h-[44px] rounded-xl',
                    hover.includes(seat.id) ? 'ring-2 ring-amber-400' : '',
                    'text-sm font-bold border-2 transition-colors',
                    isSelected
                      ? 'bg-brand border-brand text-neutral-950'
                      : isOccupied
                        ? 'bg-gray-100 border-gray-200 text-gray-300 cursor-not-allowed'
                        : 'bg-white border-gray-300 text-gray-700 hover:bg-brand/10 hover:border-brand',
                  ].join(' ')}
                >
                  {seat.number}
                </button>
              );
            })}
          </div>
        )}

        <div className="flex gap-4 text-xs text-gray-500">
          <span className="flex items-center gap-1.5">
            <span className="w-3.5 h-3.5 rounded border border-gray-300 bg-white inline-block" />
            {t('seatPicker.free')}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-3.5 h-3.5 rounded border border-brand bg-brand inline-block" />
            {t('seatPicker.inCart')}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-3.5 h-3.5 rounded border border-gray-200 bg-gray-100 inline-block" />
            {t('seatPicker.occupied')}
          </span>
        </div>

        <button
          type="button"
          data-testid="table-picker-done"
          onClick={onClose}
          className="w-full py-2.5 bg-brand text-neutral-950 rounded-xl font-semibold hover:bg-brand-hover transition-colors"
        >
          {t('common.done')}
        </button>
      </div>
    </div>
  );
}
