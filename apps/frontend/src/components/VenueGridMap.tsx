import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../services/api';
import type { PromoQuote, Venue, Zone, Seat, ZoneTable } from '../types';
import { PromoCodeField } from './PromoCodeField';
import { formatPrice } from '../types';
import { TableIcon, type Footprint } from './TableIcon';
import { furnitureMarkers, tableChairLayout } from './tableChairLayout';
import { fixtures, isFixture, sameZoneNeighbor, connectedComponents, boxToGridArea, footprintToGridArea, cellToGridArea } from './grid/gridGeometry';
import { GridCanvas } from './grid/GridCanvas';
import { zoneColor } from './grid/zoneColors';
import { ConfirmDialog } from './ConfirmDialog';
import { SeatMarker, type SeatVisualStatus } from './seatmap/SeatMarker';
import { StageBanner } from './seatmap/StageBanner';
import { MapLegend } from './seatmap/MapLegend';
import { SelectionPanel, type SelectionItem } from './seatmap/SelectionPanel';
import { chairGroup } from '../lib/seatGroups';
import { SeatTooltip } from './seatmap/SeatTooltip';
import { useDepositDescription } from './Deposits';
import { useMapZoom } from './seatmap/useMapZoom';
import { ThemeToggle } from './ThemeToggle';
import { SupportContact } from './SupportContact';
import { shapeSnow, Snowfall } from './Snow';

const FLOOR_LINE = 'rgba(255,255,255,0.06)';

interface Props {
  giftQuantity?: number;
  venue: Venue;
  zones: Zone[];
  currency: string;
  cartSeatIds: string[];
  cartQuantityByZone: Record<string, number>;
  cartQuantityByTable: Record<string, number>;
  onZoneOpen: (zone: Zone) => void;
  onSeatToggle: (zone: Zone, seat: Seat, table?: ZoneTable) => void;
  onTableOpen: (zone: Zone, table: ZoneTable) => void;
  onClearZone?: (zone: Zone) => void;
  onClose: () => void;
  onCancel: () => void;
  onOccupiedSeatIds?: (ids: string[]) => void;
  quantityModalOpen: boolean;
  promoInput: string;
  appliedCode: string | null;
  promoShownCode: string | null;
  promoError: string;
  promoLoading: boolean;
  onPromoChange: (value: string) => void;
  onPromoApply: () => void;
  onPromoClear: () => void;
  quote: PromoQuote | null;
}

function neighborBorder(cells: string[][], r: number, c: number, id: string) {
  return {
    borderWidth: 1,
    borderStyle: 'solid' as const,
    borderTopColor: sameZoneNeighbor(cells, r - 1, c, id) ? 'transparent' : FLOOR_LINE,
    borderBottomColor: sameZoneNeighbor(cells, r + 1, c, id) ? 'transparent' : FLOOR_LINE,
    borderLeftColor: sameZoneNeighbor(cells, r, c - 1, id) ? 'transparent' : FLOOR_LINE,
    borderRightColor: sameZoneNeighbor(cells, r, c + 1, id) ? 'transparent' : FLOOR_LINE,
  };
}

export function VenueGridMap({
  giftQuantity, venue, zones, currency, cartSeatIds, cartQuantityByZone, cartQuantityByTable,
  onZoneOpen, onSeatToggle, onTableOpen, onClearZone, onClose, onCancel,
  quantityModalOpen, onOccupiedSeatIds,
  promoInput, appliedCode, promoShownCode, promoError, promoLoading,
  onPromoChange, onPromoApply, onPromoClear, quote,
}: Props) {
  const { t } = useTranslation();
  const layout = venue.gridLayout;
  const scrollRef = useRef<HTMLDivElement>(null);
  const depositDescription = useDepositDescription();
  const { zoom, zoomIn, zoomOut, zoomAt, resetZoom, canZoomIn, canZoomOut, canReset } = useMapZoom(scrollRef);

  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const hasSelection = cartSeatIds.length > 0
    || Object.values(cartQuantityByZone).some(q => q > 0)
    || Object.values(cartQuantityByTable).some(q => q > 0);

  const sheet = useRef<HTMLDialogElement>(null);
  const [highlight, setHighlight] = useState<string[]>([]);
  const [showCart, setShowCart] = useState(false);
  const [startedWithSeats] = useState(hasSelection);
  const requestClose = useCallback(() => {
    if (hasSelection) setConfirmingCancel(true);
    else onCancel();
  }, [hasSelection, onCancel]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (quantityModalOpen || sheet.current?.open) return;
      if (e.key === 'Escape') {
        requestClose();
        return;
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        zoomIn();
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        zoomOut();
      } else if (e.key === '0') {
        e.preventDefault();
        resetZoom();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [quantityModalOpen, requestClose, zoomIn, zoomOut, resetZoom]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);

  const zoneById = useMemo(() => new Map(zones.map((z, i) => [z.id, { zone: z, index: i }])), [zones]);

  const [seatsByZone, setSeatsByZone] = useState<Record<string, Seat[]>>({});
  const [tablesByZone, setTablesByZone] = useState<Record<string, ZoneTable[]>>({});
  const [loadingGrid, setLoadingGrid] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [occupiedNotice, setOccupiedNotice] = useState(false);
  const [tip, setTip] = useState<{ text: string; x: number; y: number; bottom: number } | null>(null);
  useEffect(() => {
    setTip(null);
  }, [zoom]);
  useEffect(() => {
    if (!tip) return;
    let timer = window.setTimeout(clearInspection, 10000);
    function clearInspection() {
      setTip(null);
    }
    function restart() {
      window.clearTimeout(timer);
      timer = window.setTimeout(clearInspection, 10000);
    }
    window.addEventListener('pointerdown', restart);
    window.addEventListener('pointermove', restart);
    window.addEventListener('keydown', restart);
    window.addEventListener('wheel', restart, { passive: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', restart);
      window.removeEventListener('pointermove', restart);
      window.removeEventListener('keydown', restart);
      window.removeEventListener('wheel', restart);
    };
  }, [tip]);

  const occupiedCb = useRef(onOccupiedSeatIds);
  occupiedCb.current = onOccupiedSeatIds;
  const cartSeatRef = useRef(cartSeatIds);
  cartSeatRef.current = cartSeatIds;

  useEffect(() => {
    let cancelled = false;
    setLoadingGrid(true);
    setLoadError(false);
    api.getGridData(venue.id)
      .then(({ seats, tables }) => {
        if (cancelled) return;
        const seatsGrouped: Record<string, Seat[]> = {};
        for (const seat of seats) (seatsGrouped[seat.zoneId] ??= []).push(seat);
        const tablesGrouped: Record<string, ZoneTable[]> = {};
        for (const table of tables) (tablesGrouped[table.zoneId] ??= []).push(table);
        setSeatsByZone(seatsGrouped);
        setTablesByZone(tablesGrouped);
        const occupiedIds = [
          ...seats.filter(s => s.occupied).map(s => s.id),
          ...tables.flatMap(t => (t.seats ?? []).filter(s => s.occupied).map(s => s.id)),
        ];
        if (occupiedIds.some(id => cartSeatRef.current.includes(id))) {
          setOccupiedNotice(true);
        }
        occupiedCb.current?.(occupiedIds);
      })
      .catch(() => { if (!cancelled) setLoadError(true); })
      .finally(() => { if (!cancelled) setLoadingGrid(false); });
    return () => { cancelled = true; };
  }, [venue.id, reloadKey]);

  const selectedSet = useMemo(() => new Set(cartSeatIds), [cartSeatIds]);

  const seatByCell = useMemo(() => {
    const map = new Map<string, Seat>();
    for (const [zoneId, seats] of Object.entries(seatsByZone)) {
      for (const seat of seats) map.set(`${zoneId}|${seat.row}|${seat.posInSection}`, seat);
    }
    return map;
  }, [seatsByZone]);

  const tableByCell = useMemo(() => {
    const map = new Map<string, ZoneTable>();
    for (const [zoneId, tables] of Object.entries(tablesByZone)) {
      for (const table of tables) {
        if (table.row === null || table.col === null || table.rows === null || table.cols === null) continue;
        for (let r = table.row; r < table.row + table.rows; r++) {
          for (let c = table.col; c < table.col + table.cols; c++) {
            map.set(`${zoneId}|${r}|${c}`, table);
          }
        }
      }
    }
    return map;
  }, [tablesByZone]);

  const tableFootprints = useMemo(() => {
    const list: { zone: Zone; table: ZoneTable }[] = [];
    for (const zone of zones) {
      if (zone.type !== 'TABLE') continue;
      for (const table of tablesByZone[zone.id] ?? []) {
        if (table.row !== null && table.col !== null && table.rows !== null && table.cols !== null) {
          list.push({ zone, table });
        }
      }
    }
    return list;
  }, [zones, tablesByZone]);

  const generalZoneComponents = useMemo(() => {
    if (!layout) return [];
    const generalIds = new Set(zones.filter(z => z.type === 'GENERAL').map(z => z.id));
    return connectedComponents(layout.cells, generalIds);
  }, [layout, zones]);

  const stageComponents = useMemo(
    () => (layout ? connectedComponents(layout.cells, new Set(['stage', 'bar'])) : []),
    [layout],
  );

  const usedZones = useMemo(() => {
    if (!layout) return [];
    return zones.filter(z => layout.cells.some(row => row.includes(z.id)));
  }, [layout, zones]);

  const inspect = useCallback((el: HTMLElement, open: boolean, text: string) => {
    if (!open) {
      setTip(null);
      return;
    }
    const rect = el.getBoundingClientRect();
    setTip({ text, x: rect.left + rect.width / 2, y: rect.top, bottom: rect.bottom });
  }, []);

  const seatStatus = (seat: Seat): SeatVisualStatus => {
    if (seat.occupied) return 'occupied';
    if (selectedSet.has(seat.id)) return 'selected';
    return 'available';
  };

  const statusLabel = (status: SeatVisualStatus | 'empty') => {
    if (status === 'occupied') return t('gridMap.statusOccupied');
    if (status === 'selected') return t('gridMap.statusSelected');
    if (status === 'empty') return t('gridMap.statusEmpty');
    return t('gridMap.statusAvailable');
  };

  const selectionItems = useMemo(() => {
    const items: SelectionItem[] = [];
    for (const zone of zones) {
      for (const seat of seatsByZone[zone.id] ?? []) {
        if (!selectedSet.has(seat.id)) continue;
        const label = (seat.rowNumber ? t('seatPicker.row', { row: seat.rowNumber }) + ' · ' : '')
          + t('register.seatLine', { number: seat.number });
        items.push({
          id: seat.id,
          label,
          meta: zone.name,
          price: zone.price,
          removeLabel: t('gridMap.removeSeat', { label }),
          onRemove: () => onSeatToggle(zone, seat),
        });
      }
      for (const table of tablesByZone[zone.id] ?? []) {
        for (const seat of table.seats ?? []) {
          if (!selectedSet.has(seat.id)) continue;
          const config = layout?.furniture?.find(t => t.row === table.row && t.col === table.col);
          const group = chairGroup(table.seats ?? [],seat,config,zone.depositMode === 'WHOLE')
            .filter(s => selectedSet.has(s.id));
          if (group[0] !== seat) continue;
          const label = t('register.placeLine', { table: table.number, seat: group.map(s => s.number).join(', ') });
          items.push({
            id: seat.id,
            label,
            meta: group.length > 1 ? zone.name + ' × ' + group.length : zone.name,
            price: zone.price * group.length,
            removeLabel: t('gridMap.removeSeat', { label }),
            onRemove: () => onSeatToggle(zone, seat, table),
          });
        }
      }
      const qty = cartQuantityByZone[zone.id] ?? 0;
      if (qty > 0) {
        items.push({
          id: `general:${zone.id}`,
          label: `${zone.name} × ${qty}`,
          price: zone.price * qty,
          removeLabel: t('gridMap.removeSeat', { label: zone.name }),
          onRemove: () => (onClearZone ? onClearZone(zone) : onZoneOpen(zone)),
        });
      }
    }
    return items;
  }, [layout, zones, seatsByZone, tablesByZone, selectedSet, cartQuantityByZone, onSeatToggle, onClearZone, onZoneOpen, t]);

  const selectedTotal = selectionItems.reduce((s, i) => s + i.price, 0);
  const pricedQuote = quote && Math.abs(quote.subtotal - selectedTotal) < 0.02 ? quote : null;
  const payable = giftQuantity ? 0 : pricedQuote ? pricedQuote.total : selectedTotal;
  const selectedCount = cartSeatIds.length + Object.values(cartQuantityByZone).reduce((s, q) => s + q, 0);
  const countLabel = giftQuantity ? `Выбрано ${selectedCount} из ${giftQuantity}` : selectedCount > 0
    ? t('gridMap.selectedCount', { count: selectedCount })
    : t('gridMap.yourSelection');
  function openSheet(cart: boolean) {
    setTip(null);
    setShowCart(cart);
    sheet.current?.showModal();
  }

  const continueLabel = selectedCount > 0
    ? `${t('gridMap.buy')} · ${formatPrice(payable, currency)}`
    : t('common.done');

  const mapPromo = (id: string) => (
    (
      <div className="space-y-2">
        <PromoCodeField
          id={id}
          tone="map"
          input={promoInput}
          appliedCode={appliedCode}
          shownCode={promoShownCode}
          loading={promoLoading}
          error={promoError}
          onChange={onPromoChange}
          onApply={onPromoApply}
          onClear={onPromoClear}
        />
        {pricedQuote && (
          <div className="space-y-0.5 text-xs">
            <div className="flex justify-between seat-map-muted">
              <span>{t('register.promoSubtotal')}</span>
              <span className="line-through tabular-nums">{formatPrice(pricedQuote.subtotal, currency)}</span>
            </div>
            <div className="flex justify-between text-brand dark:text-brand">
              <span>{t('register.promoDiscount', { code: pricedQuote.code })}</span>
              <span className="tabular-nums">−{formatPrice(pricedQuote.discount, currency)}</span>
            </div>
          </div>
        )}
      </div>
    )
  );

  const hasSelectable = useMemo(() => {
    if (loadingGrid || loadError) return true;
    for (const zone of usedZones) {
      if (zone.type === 'GENERAL' && (zone.available ?? 0) > 0) return true;
      for (const seat of seatsByZone[zone.id] ?? []) {
        if (!seat.occupied) return true;
      }
      for (const table of tablesByZone[zone.id] ?? []) {
        if ((table.seats ?? []).some(s => !s.occupied)) return true;
      }
    }
    return usedZones.length === 0;
  }, [loadingGrid, loadError, usedZones, seatsByZone, tablesByZone]);

  if (!layout || usedZones.length === 0) return null;

  const rowLabels = new Map<number, number>();
  if (layout.rowNumbering) {
    for (const seat of seatByCell.values()) {
      if (seat.rowNumber) rowLabels.set(seat.row, seat.rowNumber);
    }
  }
  const grid = (
    <GridCanvas
      ref={scrollRef}
      rows={layout.rows}
      cols={layout.cols + (layout.rowNumbering ? 2 : 0)}
      maxHeight="100%"
      fitHall
      cellSize={48}
      zoom={zoom}
      tone="dark"
      onMouseLeave={() => {
        if (window.matchMedia('(hover: hover)').matches) setTip(null);
      }}
      onScroll={() => setTip(null)}
      onDoubleClick={event => {
        if (!window.matchMedia('(max-width: 767px)').matches) return;
        if ((event.target as HTMLElement).closest('button, [data-map-action]')) return;
        zoomAt(event.clientX, event.clientY);
      }}
    >
      {Array.from(rowLabels, ([row, number]) => (
        <span key={`row-${row}`} className="flex items-center justify-center font-semibold seat-map-muted"
          style={{ gridColumn: `${layout.cols + 1} / span 2`, gridRow: row + 1, fontSize: 'min(14px, calc(var(--grid-track-size) * 0.5))' }}>
          {t('seatPicker.row', { row: number })}
        </span>
      ))}
      {layout.cells.map((row, r) =>
        row.map((cell, c) => {
          const place = cellToGridArea(r, c);

          if (isFixture(cell)) {
            return (
              <div
                key={`${r}-${c}`}
                title={t(`gridMap.${cell}`)}
                style={{
                  ...place,
                  backgroundColor: cell === 'stage' ? 'var(--seat-stage-cell)' : fixtures[cell].color,
                  ...neighborBorder(layout.cells, r, c, cell),
                }}
              />
            );
          }

          if (cell === 'blocked') {
            return (
              <div
                key={`${r}-${c}`}
                className="seat-map-blocked"
                title={t('gridMap.blocked')}
                style={{ ...place }}
              />
            );
          }

          if (cell === 'empty') {
            return (
              <div
                key={`${r}-${c}`}
                className="seat-map-floor"
                style={{ ...place }}
              />
            );
          }

          const entry = zoneById.get(cell);
          if (!entry) {
            return (
              <div
                key={`${r}-${c}`}
                className="seat-map-floor"
                style={{ ...place }}
              />
            );
          }

          const { zone, index } = entry;
          const color = zoneColor(zone, index);

          if (zone.type === 'SEATED') {
            const seat = seatByCell.get(`${zone.id}|${r}|${c}`);
            if (!seat) {
              return (
                <div
                  key={`${r}-${c}`}
                  className={loadingGrid ? 'animate-pulse' : undefined}
                  style={{
                    ...place,
                    backgroundColor: `${color}22`,
                  }}
                />
              );
            }
            const status = seatStatus(seat);
            const zoneLabel = seat.rowNumber ? `${zone.name} · ${t('seatPicker.row', { row: seat.rowNumber })}` : zone.name;
            const tooltip = t('gridMap.seatTooltip', {
              zone: zoneLabel,
              number: seat.number,
              price: formatPrice(zone.price, currency),
              occupied: status === 'occupied' ? ` · ${t('gridMap.occupied')}` : '',
            });
            return (
              <div
                key={`${r}-${c}`}
                style={{ ...place, backgroundColor: `${color}18` }}
              >
                <SeatMarker
                  seatId={seat.id}
                  number={seat.number}
                  status={status}
                  accentColor={color}
                  ariaLabel={t('gridMap.seatAria', {
                    zone: zoneLabel,
                    number: seat.number,
                    price: formatPrice(zone.price, currency),
                    status: statusLabel(status),
                  })}
                  onToggle={() => onSeatToggle(zone, seat)}
                  onInspect={(el, open) => inspect(el, open, tooltip + depositDescription(zone, '\n'))}
                />
              </div>
            );
          }

          if (zone.type === 'TABLE') {
            const table = tableByCell.get(`${zone.id}|${r}|${c}`);
            if (!table) {
              return (
                <div
                  key={`${r}-${c}`}
                  className="seat-map-floor"
                  style={{ ...place }}
                />
              );
            }
            const seats = table.seats ?? [];
            const inCartAtTable = seats.filter(s => selectedSet.has(s.id)).length;
            const remaining = seats.filter(s => !s.occupied && !selectedSet.has(s.id)).length;
            const isFull = remaining <= 0 && inCartAtTable === 0;
            const sameTable = (nr: number, nc: number) => tableByCell.get(`${zone.id}|${nr}|${nc}`) === table;
            return (
              <div
                key={`${r}-${c}`}
                data-table-id={table.id}
                data-table-status={isFull ? 'occupied' : inCartAtTable > 0 ? 'selected' : 'available'}
                data-table-capacity={table.chairCount}
                data-table-available={remaining}
                style={{
                  ...place,
                  backgroundColor: 'transparent',
                  borderWidth: 1,
                  borderStyle: 'solid',
                  borderTopColor: sameTable(r - 1, c) ? 'transparent' : FLOOR_LINE,
                  borderBottomColor: sameTable(r + 1, c) ? 'transparent' : FLOOR_LINE,
                  borderLeftColor: sameTable(r, c - 1) ? 'transparent' : FLOOR_LINE,
                  borderRightColor: sameTable(r, c + 1) ? 'transparent' : FLOOR_LINE,
                  pointerEvents: 'none',
                }}
              />
            );
          }

          const inCart = cartQuantityByZone[zone.id] ?? 0;
          const isEmpty = inCart === 0 && (zone.available ?? 0) <= 0;
          const tooltip = t('gridMap.zoneTooltip', {
            zone: zone.name,
            price: formatPrice(zone.price, currency),
            empty: isEmpty ? ` · ${t('gridMap.noSeats')}` : '',
          });
          return (
            <div
              key={`${r}-${c}`}
              data-map-action
              onClick={() => !isEmpty && onZoneOpen(zone)}
              title={tooltip + depositDescription(zone)}
              aria-label={t('gridMap.zoneAria', {
                zone: zone.name,
                price: formatPrice(zone.price, currency),
                status: isEmpty ? t('gridMap.statusEmpty') : t('gridMap.statusAvailable'),
              })}
              style={{
                ...place,
                backgroundColor: inCart > 0 ? `${color}cc` : `${color}99`,
                ...neighborBorder(layout.cells, r, c, zone.id),
                cursor: isEmpty ? 'not-allowed' : 'pointer',
                opacity: isEmpty ? 0.45 : 1,
              }}
            />
          );
        }),
      )}

      {generalZoneComponents.map(({ zoneId, box }, i) => {
        const zone = zones.find(z => z.id === zoneId);
        if (!zone) return null;
        const inCart = cartQuantityByZone[zone.id] ?? 0;
        const isEmpty = inCart === 0 && (zone.available ?? 0) <= 0;
        return (
          <div
            key={`${zoneId}-${i}`}
            className="flex flex-col items-center justify-center text-center font-semibold pointer-events-none px-1"
            style={{
              ...boxToGridArea(box),
              overflow: 'hidden',
              color: '#ffffff',
              textShadow: '0 1px 2px rgba(0,0,0,0.65)',
              fontSize: 14,
              lineHeight: 1.2,
            }}
          >
            <span>{zone.name}</span>
            {zone.available !== undefined && (
              <span style={{ fontSize: 11, fontWeight: 500 }}>
                {isEmpty ? t('gridMap.noSeats') : t('gridMap.remaining', { count: zone.available })}
              </span>
            )}
          </div>
        );
      })}

      {stageComponents.map(({ box, zoneId }, i) => zoneId === 'bar' ? (
        <div key={i} className="pointer-events-none flex items-center justify-center overflow-hidden text-white uppercase font-semibold"
          style={{ ...boxToGridArea(box), fontSize: 'min(14px, calc(var(--grid-track-size) * 0.4))',
            writingMode: box.maxRow - box.minRow > box.maxCol - box.minCol ? 'vertical-rl' : 'horizontal-tb' }}>
          {t('gridMap.bar')}
        </div>
      ) : (
        <StageBanner
          key={i}
          label={t('gridMap.stage')}
          subtitle={venue.name}
          style={boxToGridArea(box)}
        />
      ))}

      {tableFootprints.map(({ zone, table }) => {
        const seats = [...(table.seats ?? [])].sort((a, b) => a.posInSection - b.posInSection);
        const inCartAtTable = seats.filter(s => selectedSet.has(s.id)).length;
        const remaining = seats.filter(s => !s.occupied && !selectedSet.has(s.id)).length;
        const isFull = remaining <= 0 && inCartAtTable === 0;
        const footprint: Footprint = { rows: table.rows!, cols: table.cols! };
        const config = layout.furniture?.find(t => t.row === table.row && t.col === table.col);
        const markers = config && config.slots.length === seats.length ? furnitureMarkers(config, footprint) : tableChairLayout(table.shape, seats.length || table.chairCount, footprint);
        return (
          <div
            key={table.id}
            className="relative p-0.5"
            style={{ ...footprintToGridArea(table.row!, table.col!, table.rows!, table.cols!), overflow: 'visible' }}
          >
            <div className="pointer-events-none w-full h-full">
              <TableIcon
                config={config}
                shape={table.shape}
                chairs={seats.length || table.chairCount}
                footprint={footprint}
                label={String(table.number)}
                muted={isFull}
                showChairs={false}
              />
            </div>
            <div className="map-table-chairs" data-shape={table.shape}>
            {markers.map(marker => {
              const seat = seats[marker.index];
              if (!seat) return null;
              const group = chairGroup(seats, seat, config, zone.depositMode === 'WHOLE');
              const status = group.some(s => s.occupied) ? 'occupied' : seatStatus(seat);
              const hint = group.length > 1 ? '\n' + t('gridMap.groupHint', {
                seats: group.map(s => s.number).join(', '), price: formatPrice(zone.price * group.length, currency),
              }) : '';
              const tooltip = t('gridMap.tableSeatTooltip', {
                zone: zone.name,
                table: table.number,
                seat: seat.number,
                price: formatPrice(zone.price, currency),
                occupied: status === 'occupied' ? ` · ${t('gridMap.occupied')}` : '',
              });
              return (
                <SeatMarker
                  key={seat.id}
                  seatId={seat.id}
                  number={seat.number}
                  status={status}
                  accentColor={zoneColor(zone, zoneById.get(zone.id)?.index ?? 0)}
                  shape={marker.shape === 'rect' ? 'rect' : 'circle'}
                  placement="overlay"
                  style={{
                    outline: tip && highlight.includes(seat.id) ? '3px solid #eaa420' : undefined,
                    left: `${(marker.x / footprint.cols) * 100}%`,
                    top: `${(marker.y / footprint.rows) * 100}%`,
                    width: `${(marker.width / footprint.cols) * 110}%`,
                    height: `${(marker.height / footprint.rows) * 110}%`,
                  }}
                  ariaLabel={t('gridMap.tableSeatAria', {
                    zone: zone.name,
                    table: table.number,
                    seat: seat.number,
                    price: formatPrice(zone.price, currency),
                    status: statusLabel(status),
                  }) + hint}
                  onToggle={() => onSeatToggle(zone, seat, table)}
                  onInspect={(el, open) => {
                    setHighlight(open && hint ? group.map(s => s.id) : []);
                    inspect(el, open, tooltip + hint + depositDescription(zone, '\n'));
                  }}
                />
              );
            })}
            </div>
            <button
              type="button"
              data-testid={`table-${table.id}`}
              data-table-id={table.id}
              data-table-status={isFull ? 'occupied' : inCartAtTable > 0 ? 'selected' : 'available'}
              data-table-capacity={table.chairCount}
              data-table-available={remaining}
              aria-label={t('gridMap.openTableSeats', { number: table.number })}
              title={t('gridMap.tableTooltip', {
                zone: zone.name,
                number: table.number,
                remaining,
                total: table.chairCount,
                price: formatPrice(zone.price, currency),
              }) + depositDescription(zone)}
              onClick={() => onTableOpen(zone, table)}
              className="map-table-open absolute z-[5] pointer-events-auto rounded-full bg-transparent"
              style={{
                left: table.shape === 'SOFA' ? ['32%', '9%', '32%', '55%'][config?.turn ?? 0] : '32%',
                top: table.shape === 'SOFA' ? ['55%', '32%', '9%', '32%'][config?.turn ?? 0] : '32%',
                width: '36%',
                height: '36%',
              }}
            />
          </div>
        );
      })}
    </GridCanvas>
  );

  const stateLegend = [
    { key: 'available', label: t('seatPicker.free'), swatch: 'available' as const },
    { key: 'selected', label: t('seatPicker.inCart'), swatch: 'selected' as const },
    { key: 'occupied', label: t('seatPicker.occupied'), swatch: 'occupied' as const },
    { key: 'blocked', label: t('gridMap.blocked'), swatch: 'blocked' as const },
  ];

  const zoneLegend = usedZones.map(zone => {
    const index = zoneById.get(zone.id)!.index;
    const inCart = cartQuantityByZone[zone.id] ?? 0;
    const seatsInCart = zone.type === 'SEATED'
      ? (seatsByZone[zone.id] ?? []).filter(s => selectedSet.has(s.id)).length
      : 0;
    const tablesInCart = zone.type === 'TABLE'
      ? (tablesByZone[zone.id] ?? []).reduce(
        (s, tbl) => s + (tbl.seats ?? []).filter(seat => selectedSet.has(seat.id)).length,
        0,
      )
      : 0;
    const picked = inCart + seatsInCart + tablesInCart;
    const isEmpty = picked === 0 && (zone.available ?? 0) <= 0;
    return {
      key: zone.id,
      label: zone.name,
      swatch: 'zone' as const,
      color: zoneColor(zone, index),
      hint: `${formatPrice(zone.price, currency)}${zone.available !== undefined ? ` · ${isEmpty ? t('gridMap.noSeats') : t('gridMap.seatsAvailable', { count: zone.available })}` : ''}${picked > 0 ? ` × ${picked}` : ''}`,
      active: picked > 0,
      disabled: isEmpty && zone.type === 'GENERAL',
      onClick: zone.type === 'GENERAL' && !isEmpty ? () => onZoneOpen(zone) : undefined,
    };
  });

  const selectionPanelProps = {
    title: t('gridMap.yourSelection'),
    items: selectionItems,
    countLabel,
    total: payable,
    currency,
    continueLabel,
    emptyHint: t('gridMap.emptyHint'),
    onContinue: onClose,
    promo: giftQuantity ? undefined : mapPromo('promo-code-map'),
  };

  return (
    <>
      <div
        className="seat-map-overlay !m-0 fixed inset-0 z-[60] flex flex-col"
        role="dialog"
        aria-modal="true"
        aria-labelledby="seat-map-title"
      >
        <a
          href="#seat-map-summary"
          className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-20 focus:bg-black focus:px-3 focus:py-2 focus:rounded-lg"
        >
          {t('gridMap.skipToSelection')}
        </a>

        <Snowfall />
        <header className="seat-map-heading flex justify-between items-center shrink-0 px-4 pt-4 pb-2 border-b seat-map-hairline gap-3">
          <div id="seat-map-summary" className="min-w-0">
            <span ref={shapeSnow} id="seat-map-title" className="font-semibold tracking-wide">{t('gridMap.title')}</span>
            <div className="md:hidden truncate text-xs seat-map-muted">{venue.name}</div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden md:block"><ThemeToggle variant="map" /></div>
            <button type="button" className="map-key md:hidden" onClick={() => openSheet(false)}>
              {t('gridMap.legend')}
            </button>
            <button
              type="button"
              onClick={requestClose}
              title={t('common.closeEsc')}
              aria-label={t('common.close')}
              ref={shapeSnow}
              className="map-snow-cap seat-map-ghost-btn h-9 w-9 shrink-0 flex items-center justify-center rounded-lg transition-colors"
            >
              ✕
            </button>
          </div>
        </header>

        <div className="hidden md:block shrink-0 px-4 py-2 border-b seat-map-hairline">
          <SupportContact tone="map" />
        </div>

        {occupiedNotice && (
          <div className="shrink-0 px-4 py-2 text-sm bg-amber-500/15 text-amber-900 dark:text-amber-100 border-b border-amber-500/20">
            {t('gridMap.occupiedNotice')}
          </div>
        )}

        {loadError && (
          <div className="shrink-0 px-4 py-3 text-sm bg-red-500/10 text-red-800 dark:text-red-100 border-b border-red-500/20 flex items-center justify-between gap-3">
            <span>{t('gridMap.loadError')}</span>
            <button
              type="button"
              onClick={() => setReloadKey(k => k + 1)}
              className="seat-map-ghost-btn shrink-0 h-9 px-3 rounded-lg font-medium"
            >
              {t('gridMap.retry')}
            </button>
          </div>
        )}

        <div className="flex-1 min-h-0 flex">
          <div className="relative flex-1 min-w-0 min-h-0 flex flex-col p-2 md:p-3 gap-3">
            {!hasSelectable && !loadingGrid && (
              <div className="shrink-0 text-center text-sm seat-map-muted bg-black/[0.04] dark:bg-white/5 rounded-xl py-2">
                {t('gridMap.allOccupied')}
              </div>
            )}
            <div className="map-view-area relative flex flex-col flex-1 min-h-0 gap-1.5">
              {grid}
              {loadingGrid && (
                <div className="absolute inset-0 pointer-events-none rounded-xl bg-black/5 dark:bg-[#121214]/40 flex items-end justify-start p-3">
                  <span className="text-xs seat-map-muted bg-white/80 dark:bg-black/40 rounded-md px-2 py-1">
                    {t('gridMap.loadingSeats')}
                  </span>
                </div>
              )}
              <div className="map-view-controls flex shrink-0 items-center justify-center gap-2">
                <div className="seat-map-zoom">
                  <button type="button" onClick={zoomOut} disabled={!canZoomOut} aria-label={t('gridMap.zoomOut')}>−</button>
                  <span className="self-center text-xs tabular-nums px-1">{Math.round(zoom * 100)}%</span>
                  <button type="button" onClick={zoomIn} disabled={!canZoomIn} aria-label={t('gridMap.zoomIn')}>+</button>
                </div>
                <button
                  type="button"
                  onClick={resetZoom}
                  disabled={!canReset}
                  className="seat-map-ghost-btn h-9 px-3 rounded-lg text-[11px] font-medium disabled:opacity-35 disabled:cursor-not-allowed"
                >
                  {t('gridMap.fullHall')}
                </button>
              </div>
            </div>
          </div>

          <aside className="seat-map-aside hidden md:flex w-80 shrink-0 flex-col border-l px-4 py-4 gap-4">
            <MapLegend states={stateLegend} zones={zoneLegend} />
            <div className="flex-1 min-h-0">
              <SelectionPanel {...selectionPanelProps} />
            </div>
          </aside>
        </div>

        <footer className="seat-map-aside map-checkout md:hidden shrink-0 border-t">
          {selectedCount ? (
            <button type="button" className="text-left" onClick={() => openSheet(true)} aria-haspopup="dialog">
              <span className="block text-sm seat-map-muted">{countLabel} <span aria-hidden="true">⌃</span></span>
              <strong className="block text-lg tabular-nums">{formatPrice(payable, currency)}</strong>
            </button>
          ) : (
            <span className="text-sm seat-map-muted">{t('gridMap.emptyHint')}</span>
          )}
          {(selectedCount > 0 || startedWithSeats) && (
            <button type="button" className="map-next" onClick={onClose}>
              {selectedCount ? t('gridMap.continue') : t('common.done')}
            </button>
          )}
        </footer>

        <dialog ref={sheet} className="map-sheet" aria-labelledby="map-sheet-title"
          onClick={event => { if (event.target === event.currentTarget) sheet.current?.close(); }}>
          <div className="p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-semibold" id="map-sheet-title">{showCart ? t('gridMap.yourSelection') : t('gridMap.legend')}</h2>
              <button type="button" className="seat-map-ghost-btn rounded-full w-11 h-11"
                aria-label={t('common.close')} onClick={() => sheet.current?.close()}>✕</button>
            </div>
            <div className="max-h-[55dvh] overflow-auto overscroll-contain">
              {showCart ? selectionItems.map(item => (
                <div key={item.id} className="flex items-center gap-2 border-t seat-map-hairline py-1 text-sm">
                  <span className="flex-1">
                    {item.label}
                    <span className="block text-xs seat-map-muted">{item.meta}</span>
                  </span>
                  <strong>{formatPrice(item.price, currency)}</strong>
                  <button type="button" className="w-11 h-11 seat-map-muted" aria-label={item.removeLabel}
                    onClick={() => {
                      if (selectionItems.length === 1) sheet.current?.close();
                      item.onRemove?.();
                    }}>✕</button>
                </div>
              )) : <MapLegend states={stateLegend} zones={zoneLegend.map(item => ({
                ...item,
                onClick: item.onClick && (() => { sheet.current?.close(); item.onClick?.(); }),
              }))} />}
            </div>
          </div>
        </dialog>
      </div>

      {tip && <SeatTooltip text={tip.text} x={tip.x} y={tip.y} bottom={tip.bottom} />}

      {confirmingCancel && (
        <div className="relative z-[80]">
          <ConfirmDialog
            title={t('gridMap.cancelSelectionTitle')}
            message={t('gridMap.cancelSelectionMessage')}
            confirmLabel={t('gridMap.cancelSelectionConfirm')}
            cancelLabel={t('gridMap.cancelSelectionKeep')}
            onConfirm={onCancel}
            onCancel={() => setConfirmingCancel(false)}
          />
        </div>
      )}
    </>
  );
}
