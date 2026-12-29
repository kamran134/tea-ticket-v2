import { FurniturePicker, FurnitureButton, furnitureSize } from './FurniturePicker';
import { preset } from './tableChairLayout';
import { DepositFields, noDeposit } from './Deposits';
import { useState, useCallback, useRef, useMemo, useEffect } from 'react';
import { api } from '../services/api';
import type { Venue, Zone, ZoneTable, ZoneType, Furniture, PlacedFurniture, GridLayout, GridCellState, GridTemplateSummary, GridTemplateZoneSlot } from '../types';
import { formatPrice } from '../types';
import { toast } from '../services/toast';
import { useAdminAuth } from '../lib/adminAuth';
import { TableIcon, type Footprint } from './TableIcon';
import { ConfirmDialog } from './ConfirmDialog';
import { ZONE_COLORS, zoneColor } from './grid/zoneColors';
import { fixtures, isFixture, isZoneCell, tableComponents, clearTable, GRID_LINE, sameZoneNeighbor, connectedComponents, isSolidRectangle, boxToGridArea, cellToGridArea } from './grid/gridGeometry';
import { EditorViewport } from './grid/EditorViewport';
import './grid/editor.css';
import {
  MAX_TABLE_NUMBER,
  MIN_TABLE_NUMBER,
  reconcileTableNumbers,
  sameTableNumberDraft,
  tableNumberKey,
  type TableNumberDraft,
} from './grid/tableNumbers';

type Tool = 'block' | 'erase' | string;

function buildCells(rows: number, cols: number, existing?: GridCellState[][]): GridCellState[][] {
  return Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => existing?.[r]?.[c] ?? 'empty'),
  );
}

function countCellsByZone(cells: GridCellState[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const cell of cells) {
    if (isZoneCell(cell)) {
      counts[cell] = (counts[cell] ?? 0) + 1;
    }
  }
  return counts;
}

function errMsg(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

function draftFromTables(tables: ZoneTable[]): { draft: TableNumberDraft; reserved: Record<string, number[]> } {
  const numbers: Record<string, number> = {};
  const floor: Record<string, number> = {};
  const reserved: Record<string, number[]> = {};
  for (const table of tables) {
    if (table.row == null || table.col == null) {
      (reserved[table.zoneId] ??= []).push(table.number);
    } else {
      numbers[tableNumberKey(table.zoneId, table.row, table.col)] = table.number;
    }
    floor[table.zoneId] = Math.max(floor[table.zoneId] ?? 0, table.number);
  }
  return { draft: { numbers, floor }, reserved };
}

function tryPlaceFootprint(
  cells: GridCellState[][], totalRows: number, totalCols: number,
  anchorRow: number, anchorCol: number, size: Footprint, zoneId: string,
): GridCellState[][] | null {
  if (anchorRow + size.rows > totalRows || anchorCol + size.cols > totalCols) return null;
  for (let r = anchorRow; r < anchorRow + size.rows; r++) {
    for (let c = anchorCol; c < anchorCol + size.cols; c++) {
      if (cells[r][c] !== 'empty') return null;
    }
  }
  const next = cells.map(row => [...row]);
  for (let r = anchorRow; r < anchorRow + size.rows; r++) {
    for (let c = anchorCol; c < anchorCol + size.cols; c++) {
      next[r][c] = zoneId;
    }
  }
  return next;
}

interface Props {
  venue: Venue;
  onVenueUpdated: (venue: Venue) => void;
}

export function GridMapEditor({ venue, onVenueUpdated }: Props) {
  const auth = useAdminAuth();
  const canDeleteTemplates = auth.can('events.deletetemplates');
  const initial = venue.gridLayout;
  const [rowNumbering, setRowNumbering] = useState(initial?.rowNumbering ?? false);
  const currency = venue.currency;

  const [rows, setRows] = useState(initial?.rows ?? 10);
  const [cols, setCols] = useState(initial?.cols ?? 15);
  const [pendingRows, setPendingRows] = useState(initial?.rows ?? 10);
  const [pendingCols, setPendingCols] = useState(initial?.cols ?? 15);
  const [cells, setCells] = useState<GridCellState[][]>(() =>
    buildCells(initial?.rows ?? 10, initial?.cols ?? 15, initial?.cells),
  );
  const [zones, setZones] = useState<Zone[]>([]);
  const [zonesLoading, setZonesLoading] = useState(true);
  const [zonesError, setZonesError] = useState(false);
  const [activeTool, setActiveTool] = useState<Tool>('block');
  const [locked, setLocked] = useState(!!initial);
  const [saving, setSaving] = useState(false);
  const [addingZone, setAddingZone] = useState(false);

  // Zone creation form
  const [showZoneForm, setShowZoneForm] = useState(false);
  const [newDeposit, setNewDeposit] = useState(noDeposit);
  const [editDeposit, setEditDeposit] = useState(noDeposit);
  const [newZoneName, setNewZoneName] = useState('');
  const [newZonePrice, setNewZonePrice] = useState('');
  const [newZoneColor, setNewZoneColor] = useState(ZONE_COLORS[0]);
  const [newZoneType, setNewZoneType] = useState<ZoneType>('SEATED');
  const [newZoneCapacity, setNewZoneCapacity] = useState('');

  // Zone editing (name/price/capacity/color) — for any zone type, incl. tables
  const [editingZoneId, setEditingZoneId] = useState<string | null>(null);
  const [editZoneName, setEditZoneName] = useState('');
  const [editZonePrice, setEditZonePrice] = useState('');
  const [editZoneCapacity, setEditZoneCapacity] = useState('');
  const [editZoneColor, setEditZoneColor] = useState(ZONE_COLORS[0]);
  const [savingZoneEdit, setSavingZoneEdit] = useState(false);

  // Grid templates
  const [templates, setTemplates] = useState<GridTemplateSummary[]>([]);
  const [showSaveTemplateForm, setShowSaveTemplateForm] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [applyingTemplateId, setApplyingTemplateId] = useState<string | null>(null);
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [templateToDelete, setTemplateToDelete] = useState<GridTemplateSummary | null>(null);
  const [deletingTemplateId, setDeletingTemplateId] = useState<string | null>(null);
  const templateMenuRef = useRef<HTMLDivElement>(null);

  const [expanded, setExpanded] = useState(!initial);
  const [hand, setHand] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(() => window.innerWidth >= 900);
  const [exitPrompt, setExitPrompt] = useState(false);
  const [heldSeats, setHeldSeats] = useState(new Set<string>());
  const [tableZone, setTableZone] = useState('');
  const [tableNumber, setTableNumber] = useState('');
  const choose = (tool: Tool) => {
    setMoving(null);
    setActiveTool(tool);
    setHand(false);
    if (window.innerWidth < 900) setToolsOpen(false);
  };

  // O(1) zone lookup by id — the per-cell render loop below used to do a
  // linear zones.findIndex() on every one of rows×cols cells, on every
  // render (including every mouseenter while drag-painting).
  const zoneById = useMemo(() => new Map(zones.map((z, i) => [z.id, { zone: z, index: i }])), [zones]);

  // Table numbers are the venue's own numbering. `floor` is the highest
  // number issued in a zone and only grows, so deleting a table does not
  // hand its number to the next one painted.
  const [numberDraft, setNumberDraft] = useState<TableNumberDraft>({ numbers: {}, floor: {} });
  const [reservedNumbers, setReservedNumbers] = useState<Record<string, number[]>>({});
  const [numbersReady, setNumbersReady] = useState(false);
  const [numbersError, setNumbersError] = useState(false);
  const numberDraftRef = useRef(numberDraft);
  numberDraftRef.current = numberDraft;

  // Drawing
  const isDrawing = useRef(false);
  const drawValue = useRef<GridCellState>('blocked');

  // Load real zones for this venue; drop any painted cell referencing a zone
  // that no longer exists (e.g. leftover ids from before this feature existed).
  const loadZones = useCallback(() => {
    let cancelled = false;
    setZonesLoading(true);
    setZonesError(false);
    api.getZones(venue.id)
      .then(zs => {
        if (cancelled) return;
        setZones(zs);
        const validIds = new Set(zs.map(z => z.id));
        setCells(prev =>
          prev.map(row => row.map(c => (!isZoneCell(c) || validIds.has(c) ? c : 'empty'))),
        );
      })
      .catch(err => {
        if (cancelled) return;
        setZonesError(true);
        toast.error(errMsg(err, 'Не удалось загрузить зоны'));
      })
      .finally(() => {
        if (!cancelled) setZonesLoading(false);
      });
    return () => { cancelled = true; };
  }, [venue.id]);

  useEffect(() => loadZones(), [loadZones]);

  const loadTableNumbers = useCallback(() => {
    let cancelled = false;
    setNumbersReady(false);
    setNumbersError(false);
    api.getGridData(venue.id)
      .then(({ tables, seats }) => {
        if (cancelled) return;
        setHeldSeats(new Set(seats.filter(s => s.occupied && s.sectionIndex === 0).map(s => s.row + '-' + s.posInSection)));
        setBooked(new Set(tables.filter(t => t.occupied && t.row != null && t.col != null)
          .map(t => tableNumberKey(t.zoneId, t.row!, t.col!))));
        const { draft, reserved } = draftFromTables(tables);
        setReservedNumbers(reserved);
        setNumberDraft(draft);
        numberDraftRef.current = draft;
        setNumbersReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setNumbersError(true);
        toast.error('Не удалось загрузить номера столов');
      });
    return () => { cancelled = true; };
  }, [venue.id]);

  useEffect(() => loadTableNumbers(), [loadTableNumbers]);

  useEffect(() => {
    api.getGridTemplates().then(setTemplates).catch(() => {});
  }, []);

  useEffect(() => {
    if (!templateMenuOpen) return;
    const onPointer = (e: MouseEvent) => {
      if (!templateMenuRef.current?.contains(e.target as Node)) setTemplateMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [templateMenuOpen]);

  const [newFurniture, setNewFurniture] = useState(() => preset('ROUND', 4));
  const [brushes, setBrushes] = useState<Record<string, Furniture>>({});
  const [furniture, setFurniture] = useState<PlacedFurniture[]>(initial?.furniture ?? []);
  const [booked, setBooked] = useState(new Set<string>());
  const [picker, setPicker] = useState<{
    mode: 'new' | 'brush' | 'placed'; value: Furniture; target?: PlacedFurniture;
  } | null>(null);
  const [moving, setMoving] = useState<(PlacedFurniture & { destination: string; number: number }) | null>(null);
  const tableZoneIdSet = useMemo(() => new Set(zones.filter(z => z.type === 'TABLE').map(z => z.id)), [zones]);
  const tableBoxes = useMemo(() => tableComponents(cells, tableZoneIdSet, furniture), [cells, tableZoneIdSet, furniture]);
  const configs = useMemo(() => new Map(furniture.map(t => [t.row * 100 + t.col, t])), [furniture]);
  const placedFurniture = tableBoxes.flatMap(({ box }) => configs.get(box.minRow * 100 + box.minCol) ?? []);
  const selected = zoneById.get(activeTool)?.zone;
  const brush = selected?.type === 'TABLE' ? brushes[activeTool] ??
    preset(selected.tableShape ?? 'ROUND', selected.tableChairs ?? 4) : null;
  const target = picker?.target;
  const targetKey = target && tableNumberKey(cells[target.row][target.col], target.row, target.col);
  const snapshot = { cells, rows, cols, furniture, numberDraft, rowNumbering };
  type Snapshot = typeof snapshot;
  const [past, setPast] = useState<Snapshot[]>([]);
  const [future, setFuture] = useState<Snapshot[]>([]);
  const [baseChanged, setBaseChanged] = useState(false);
  const dirty = baseChanged || past.length > 0;
  const busy = saving || addingZone || savingZoneEdit || !!applyingTemplateId;
  const checkpoint = () => {
    if (past.length === 60) setBaseChanged(true);
    setPast(prev => [...prev.slice(-59), snapshot]);
    setFuture([]);
  };
  function resetHistory(changed = false) {
    setPast([]);
    setFuture([]);
    setBaseChanged(changed);
  }
  function restore(state: Snapshot) {
    setRows(state.rows); setPendingRows(state.rows);
    setCols(state.cols); setPendingCols(state.cols);
    setFurniture(state.furniture);
    setCells(state.cells);
    setNumberDraft(state.numberDraft);
    numberDraftRef.current = state.numberDraft;
    setRowNumbering(state.rowNumbering);
    setMoving(null);
    isDrawing.current = false;
  }
  function step(redo: boolean) {
    if (locked || busy || picker || exitPrompt || templateToDelete) return;
    const stack = redo ? future : past;
    if (!stack.length) return;
    (redo ? setFuture : setPast)(stack.slice(0,-1));
    (redo ? setPast : setFuture)(prev => [...prev,snapshot]);
    restore(stack[stack.length-1]);
  }
  function leave(discard = false, savedNow = false) {
    if (busy) return;
    if (dirty && !discard && !savedNow) { setExitPrompt(true); return; }
    if (discard) {
      const saved = venue.gridLayout;
      const r = saved?.rows ?? 10, c = saved?.cols ?? 15;
      restore({ cells:buildCells(r,c,saved?.cells), rows:r, cols:c, furniture:saved?.furniture ?? [],
        rowNumbering:saved?.rowNumbering ?? false, numberDraft:{numbers:{},floor:{}} });
      loadTableNumbers();
      loadZones();
    }
    resetHistory();
    setLocked(true); setExpanded(false); setExitPrompt(false); setHand(false);
    setMoving(null); setEditingZoneId(null); setShowZoneForm(false);
    setTemplateMenuOpen(false); setShowSaveTemplateForm(false);
  }
  useEffect(() => {
    if (!expanded) return;
    const saved = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = saved; };
  }, [expanded]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    if (!expanded) return;
    const key = (e: KeyboardEvent) => {
      if (picker || templateToDelete || e.defaultPrevented) return;
      if (e.key === 'Escape') {
        if (exitPrompt) setExitPrompt(false);
        else if (moving) setMoving(null);
        else if (templateMenuOpen) setTemplateMenuOpen(false);
        else if (showZoneForm) setShowZoneForm(false);
        else if (editingZoneId) setEditingZoneId(null);
        else if (toolsOpen && window.innerWidth < 900) setToolsOpen(false);
        else if (locked) leave();
        else setHand(true);
        return;
      }
      if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return;
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
        e.preventDefault(); step(e.shiftKey);
      }
    };
    window.addEventListener('keydown',key);
    return () => window.removeEventListener('keydown',key);
  });
  const applyGridSize = () => {
    const r = Math.max(1, Math.min(100, Math.round(pendingRows)));
    const c = Math.max(1, Math.min(100, Math.round(pendingCols)));
    if (tableBoxes.some(({ box }) => box.maxRow >= r || box.maxCol >= c)) {
      toast.error('Переместите столы за границей новой схемы');
      return;
    }
    if ([...heldSeats].some(key => {
      const [y,x] = key.split('-').map(Number);
      return y >= r || x >= c;
    })) return toast.error('Нельзя обрезать забронированные места');
    if (r === rows && c === cols) return;
    checkpoint();
    setRows(r);
    setCols(c);
    setPendingRows(r);
    setPendingCols(c);
    setCells(prev => buildCells(r, c, prev));
  };

  const withoutTable = (t: PlacedFurniture) => {
    const table = tableBoxes.find(({ box }) => box.minRow === t.row && box.minCol === t.col);
    return table ? clearTable(cells, table.box) : cells;
  };

  const place = (zoneId: string, row: number, col: number, value: Furniture, from?: PlacedFurniture, number?: number) => {
    const base = from ? withoutTable(from) : cells;
    const next = tryPlaceFootprint(base, rows, cols, row, col, furnitureSize(value), zoneId);
    if (!next) {
      if (!picker) toast.error('Стол выходит за границы схемы или перекрывает занятые клетки.');
      return false;
    }
    checkpoint();
    if (from) {
      const numbers = { ...numberDraft.numbers };
      const oldKey = tableNumberKey(cells[from.row][from.col], from.row, from.col);
      const oldNumber = numbers[oldKey];
      delete numbers[oldKey];
      numbers[tableNumberKey(zoneId,row,col)] = number ?? oldNumber;
      setNumberDraft({ ...numberDraft, numbers });
    }
    setCells(next);
    setFurniture([...placedFurniture.filter(t => !from || t.row !== from.row || t.col !== from.col),
      { ...value, row, col, ...furnitureSize(value) }]);
    return true;
  };

  const eraseTable = (t: PlacedFurniture) => {
    checkpoint();
    setCells(withoutTable(t));
    setFurniture(placedFurniture.filter(f => f.row !== t.row || f.col !== t.col));
  };

  const handleCellMouseDown = (row: number, col: number) => {
    if (locked || busy || !numbersReady || zonesLoading || zonesError) return;
    if (heldSeats.has(row + '-' + col)) return toast.error('Место уже забронировано');

    const currentValue = cells[row][col];
    const currentZone = isZoneCell(currentValue)
      ? zoneById.get(currentValue)?.zone
      : undefined;
    const activeZone = zoneById.get(activeTool)?.zone;

    if (moving) {
      if (!tableZoneIdSet.has(cells[moving.row]?.[moving.col])) {
        setMoving(null);
        return;
      }
      const { destination, number, ...value } = moving;
      if (place(destination, row, col, value, moving, number)) setMoving(null);
      return;
    }
    if (currentZone?.type === 'TABLE') {
      const box = tableBoxes.find(b => b.zoneId === currentValue && b.box.minRow <= row && b.box.maxRow >= row &&
        b.box.minCol <= col && b.box.maxCol >= col)?.box;
      if (!box || !numbersReady) return;
      const value = configs.get(box.minRow * 100 + box.minCol) ??
        preset(currentZone.tableShape ?? 'ROUND', currentZone.tableChairs ?? 4);
      const table = { ...value, row: box.minRow, col: box.minCol };
      if (activeTool === 'erase') {
        if (booked.has(tableNumberKey(currentValue, table.row, table.col))) return toast.error('Есть бронирования');
        eraseTable(table);
      } else {
        setTableZone(currentValue);
        setTableNumber(String(numberDraft.numbers[tableNumberKey(currentValue,table.row,table.col)] ?? ''));
        setPicker({ mode: 'placed', value, target: table });
      }
      return;
    }
    if (activeZone?.type === 'TABLE' && brush) {
      place(activeTool, row, col, brush);
      return;
    }

    checkpoint();
    isDrawing.current = true;
    setCells(prev => {
      const cv = prev[row][col];
      const paintValue: GridCellState =
        activeTool === 'erase' ? 'empty' :
        activeTool === 'block' ?
          (cv === 'blocked' ? 'empty' : 'blocked') :
        cv === activeTool ? 'empty' : activeTool;
      drawValue.current = paintValue;
      const next = [...prev];
      next[row] = [...prev[row]];
      next[row][col] = paintValue;
      return next;
    });
  };

  const handleCellMouseEnter = useCallback((row: number, col: number) => {
    if (!isDrawing.current || locked || heldSeats.has(row + '-' + col)) return;
    setCells(prev => {
      if (prev[row][col] === drawValue.current) return prev;
      const cellZone = zoneById.get(prev[row][col])?.zone;
      if (cellZone?.type === 'TABLE') return prev; // never drag-overwrite a table footprint
      const next = [...prev];
      next[row] = [...prev[row]];
      next[row][col] = drawValue.current;
      return next;
    });
  }, [locked, zoneById, heldSeats]);

  const resetZoneForm = () => {
    setNewFurniture(preset('ROUND', 4));
    setNewZoneName('');
    setNewDeposit(noDeposit);
    setNewZonePrice('');
    setNewZoneType('SEATED');
    setNewZoneCapacity('');
    setNewZoneColor(ZONE_COLORS[zones.length % ZONE_COLORS.length]);
  };

  const addZone = async () => {
    if (!newZoneName.trim() || !newZonePrice) return;
    if (newZoneType === 'GENERAL' && !newZoneCapacity) return;

    setAddingZone(true);
    try {
      const zone = await api.createZone({
        venueId: venue.id,
        name: newZoneName.trim(),
        price: Number(newZonePrice),
        ...newDeposit,
        capacity: newZoneType === 'GENERAL' ? Number(newZoneCapacity) : 1,
        sortOrder: zones.length,
        type: newZoneType,
        color: newZoneColor,
        tableChairs: newZoneType === 'TABLE' ? newFurniture.slots.length : null,
        tableShape: newZoneType === 'TABLE' ? newFurniture.shape : null,
      });
      setZones(prev => [...prev, zone]);
      if (zone.type === 'TABLE') setBrushes(prev => ({ ...prev, [zone.id]: newFurniture }));
      choose(zone.id);
      setShowZoneForm(false);
      resetZoneForm();
      toast.success('Зона создана');
    } catch (err) {
      toast.error(errMsg(err, 'Не удалось создать зону'));
    } finally {
      setAddingZone(false);
    }
  };

  const removeZone = async (zone: Zone) => {
    if (!confirm('Удалить зону «' + zone.name + '»? Это действие сразу изменит данные на сервере и очистит историю отмены.')) return;
    try {
      await api.deleteZone(zone.id);
      resetHistory(true);
      setFurniture(placedFurniture.filter(t => cells[t.row][t.col] !== zone.id));
      setMoving(null);
      setZones(prev => prev.filter(z => z.id !== zone.id));
      setCells(prev => prev.map(row => row.map(c => (c === zone.id ? 'empty' : c))));
      setActiveTool(t => (t === zone.id ? 'block' : t));
      toast.success('Зона удалена');
    } catch (err) {
      toast.error(errMsg(err, 'Не удалось удалить зону — возможно, на неё уже есть билеты'));
    }
  };

  const startEditZone = (zone: Zone) => {
    setEditDeposit({ depositMode: zone.depositMode ?? 'NONE', depositAmount: zone.depositAmount ?? 0, depositNote: zone.depositNote ?? '' });
    setEditingZoneId(zone.id);
    setEditZoneName(zone.name);
    setEditZonePrice(String(zone.price));
    setEditZoneCapacity(zone.type === 'GENERAL' ? String(zone.capacity) : '');
    setEditZoneColor(zone.color ?? ZONE_COLORS[0]);
  };

  const saveZoneEdit = async (zone: Zone) => {
    if (!editZoneName.trim() || !editZonePrice) return;
    setSavingZoneEdit(true);
    try {
      const updated = await api.updateZone(zone.id, {
        name: editZoneName.trim(),
        price: Number(editZonePrice),
        ...editDeposit,
        color: editZoneColor,
        ...(zone.type === 'GENERAL' && editZoneCapacity && { capacity: Number(editZoneCapacity) }),
      });
      setZones(prev => prev.map(z => (z.id === updated.id ? updated : z)));
      setEditingZoneId(null);
      toast.success('Зона обновлена');
    } catch (err) {
      toast.error(errMsg(err, 'Не удалось сохранить зону'));
    } finally {
      setSavingZoneEdit(false);
    }
  };

  const clearAll = () => {
    if (heldSeats.size || booked.size) return toast.error('На схеме есть забронированные места');
    if (!confirm('Очистить схему? Размещение можно вернуть кнопкой отмены.')) return;
    checkpoint();
    setMoving(null);
    setFurniture([]);
    setCells(buildCells(rows, cols));
  };

  const saveAsTemplate = async () => {
    const usedZoneIds = new Set(
      cells.flat().filter(cell => isZoneCell(cell)),
    );
    const paintedZones = zones.filter(zone => usedZoneIds.has(zone.id));
    if (!templateName.trim() || paintedZones.length === 0) {
      if (templateName.trim() && paintedZones.length === 0) {
        toast.error('На схеме нет зон — нечего сохранять');
      }
      return;
    }
    setSavingTemplate(true);
    try {
      const slotMap = new Map(paintedZones.map((zone, i) => [zone.id, `slot-${i}`]));
      const templateCells = cells.map(row => row.map(cell => slotMap.get(cell) ?? cell));
      const templateZones: GridTemplateZoneSlot[] = paintedZones.map((zone, i) => ({
        slotId: `slot-${i}`,
        name: zone.name,
        color: zone.color,
        type: zone.type,
        price: zone.price,
        ...(zone.type === 'GENERAL' && { capacity: zone.capacity }),
        ...(zone.type === 'TABLE' && { furniture: placedFurniture.filter(t => cells[t.row][t.col] === zone.id), tableChairs: zone.tableChairs ?? undefined, tableShape: zone.tableShape ?? undefined }),
      }));
      const created = await api.saveGridTemplate({
        name: templateName.trim(), rows, cols, cells: templateCells, zones: templateZones,
      });
      setTemplates(prev => [
        { id: created.id, name: created.name, rows: created.rows, cols: created.cols, zoneCount: templateZones.length, createdAt: created.createdAt },
        ...prev,
      ]);
      setShowSaveTemplateForm(false);
      setTemplateName('');
      toast.success('Шаблон сохранён');
    } catch (err) {
      toast.error(errMsg(err, 'Не удалось сохранить шаблон'));
    } finally {
      setSavingTemplate(false);
    }
  };

  const applyTemplate = async (templateId: string) => {
    if (!templateId) return;
    if (heldSeats.size || booked.size) return toast.error('На схеме есть забронированные места');
    if (zones.length && !confirm('Заменить зоны шаблоном? Прежние зоны удалятся сразу, история отмены будет очищена.')) return;
    setApplyingTemplateId(templateId);
    try {
      const template = await api.getGridTemplate(templateId);
      const missingPrice = template.zones.some(slot => !(typeof slot.price === 'number' && slot.price > 0));
      if (missingPrice) {
        toast.error('В шаблоне нет цен зон. Сохраните схему заново с мероприятия, где цены уже указаны.');
        return;
      }
      resetHistory(true);
      for (const zone of zones) {
        await api.deleteZone(zone.id);
      resetHistory(true);
      setFurniture(placedFurniture.filter(t => cells[t.row][t.col] !== zone.id));
      }
      const slotToRealId = new Map<string, string>();
      const createdZones: Zone[] = [];
      for (const [index, slot] of template.zones.entries()) {
        const zone = await api.createZone({
          venueId: venue.id,
          name: slot.name,
          price: slot.price as number,
          capacity: slot.type === 'GENERAL' ? (slot.capacity ?? 1) : 1,
          sortOrder: index,
          type: slot.type as ZoneType,
          color: slot.color,
          tableChairs: slot.type === 'TABLE' ? (slot.tableChairs ?? 4) : null,
          tableShape: slot.type === 'TABLE' ? (slot.tableShape ?? 'ROUND') : null,
        });
        slotToRealId.set(slot.slotId, zone.id);
        createdZones.push(zone);
      }
      setMoving(null);
      setFurniture(template.zones.flatMap(z => z.furniture ?? []));
      setZones(createdZones);
      choose('block');
      setRows(template.rows);
      setCols(template.cols);
      setPendingRows(template.rows);
      setPendingCols(template.cols);
      setCells(template.cells.map(row =>
        row.map(cell => (!isZoneCell(cell) ? cell : (slotToRealId.get(cell) ?? 'empty'))),
      ));
      setLocked(false);
      setTemplateMenuOpen(false);
      toast.success('Шаблон загружен');
    } catch (err) {
      const fresh = await api.getZones(venue.id).catch(() => null);
      if (fresh) setZones(fresh);
      toast.error(errMsg(err, 'Не удалось загрузить шаблон'));
    } finally {
      setApplyingTemplateId(null);
    }
  };

  const removeTemplate = async () => {
    if (!templateToDelete || deletingTemplateId) return;
    const id = templateToDelete.id;
    setDeletingTemplateId(id);
    try {
      await api.deleteGridTemplate(id);
      setTemplates(prev => prev.filter(t => t.id !== id));
      if (templates.length <= 1) setTemplateMenuOpen(false);
      setTemplateToDelete(null);
      toast.success('Шаблон удалён');
    } catch (err) {
      toast.error(errMsg(err, 'Не удалось удалить шаблон'));
    } finally {
      setDeletingTemplateId(null);
    }
  };

  // A single zone (or the stage) can be painted in more than one disconnected
  // area — a plain min/max bounding box would span the whole gap between
  // them, and with grid-column/grid-row placement that forces CSS to
  // generate a pile of extra empty implicit rows to fit it (this is exactly
  // what broke the buyer-facing grid for a real venue). connectedComponents
  // gives one correctly-sized box per physically separate area, same as tables.
  const generalZoneComponents = useMemo(() => {
    const generalIds = new Set(zones.filter(z => z.type === 'GENERAL').map(z => z.id));
    return connectedComponents(cells, generalIds);
  }, [cells, zones]);

  const stageComponents = useMemo(() => connectedComponents(cells, new Set(['stage', 'bar'])), [cells]);

  // Wait until zones are known: before that every painted table looks missing
  // and reconcile would replace saved numbers with fresh ones.
  useEffect(() => {
    if (!numbersReady || zonesLoading || zonesError) return;
    const anchors = tableBoxes.map(({ zoneId, box }) => ({
      zoneId,
      row: box.minRow,
      col: box.minCol,
    }));
    setNumberDraft(prev => {
      const next = reconcileTableNumbers(anchors, prev, reservedNumbers);
      const resolved = sameTableNumberDraft(prev, next) ? prev : next;
      numberDraftRef.current = resolved;
      return resolved;
    });
  }, [tableBoxes, numbersReady, zonesLoading, zonesError, reservedNumbers]);

  // Mirrors the backend's own solidity check (see gridGeometry.ts) — the
  // current stamp/erase-whole-blob interaction never actually produces a
  // non-rectangular table, so this should never fire today. It's here so a
  // future change to that interaction fails immediately and clearly instead
  // of only surfacing as a confusing 400 when the layout is saved.
  const nonSolidTableZoneNames = useMemo(() => {
    const bad = tableBoxes.filter(c => !isSolidRectangle(c));
    return [...new Set(bad.map(c => zoneById.get(c.zoneId)?.zone.name ?? c.zoneId))];
  }, [tableBoxes, zoneById]);

  const revenue = useMemo(() => {
    const flat = cells.flat();
    const countsByZone = countCellsByZone(flat);
    let total = 0;
    const details = zones.map(zone => {
      const count =
        zone.type === 'GENERAL' ? zone.capacity :
        zone.type === 'TABLE' ? tableBoxes.reduce((sum, { zoneId, box }) =>
          sum + (zoneId === zone.id ? configs.get(box.minRow * 100 + box.minCol)?.slots.length ?? zone.tableChairs ?? 1 : 0), 0) :
        (countsByZone[zone.id] ?? 0);
      const amount = count * zone.price;
      total += amount;
      return { zone, count, amount };
    });
    return { total, details };
  }, [cells, zones, tableBoxes, configs]);

  const rowPreview = useMemo(() => {
    if (!rowNumbering) return null;
    let rowNumber = 0;
    return cells.map(line => {
      let number = 0;
      const numbers = line.map(id => zoneById.get(id)?.zone.type === 'SEATED' ? ++number : null);
      return { numbers, label: number ? ++rowNumber : null };
    });
  }, [rowNumbering, cells, zoneById]);

  const save = async (exit: boolean) => {
    if (busy || !numbersReady || zonesLoading || zonesError) return;
    if (nonSolidTableZoneNames.length > 0) {
      toast.error(`Стол должен быть сплошным прямоугольником: ${nonSolidTableZoneNames.join(', ')}`);
      return;
    }
    setSaving(true);
    try {
      const layout: GridLayout & {
        tableNumbers?: { zoneId: string; row: number; col: number; number: number }[];
      } = { rows, cols, cells, rowNumbering, furniture: placedFurniture };
      if (numbersReady) {
        const draft = numberDraftRef.current;
        layout.tableNumbers = tableBoxes.flatMap(({ zoneId, box }) => {
          const number = draft.numbers[tableNumberKey(zoneId, box.minRow, box.minCol)];
          if (number == null) return [];
          return [{ zoneId, row: box.minRow, col: box.minCol, number }];
        });
      }
      const { venue: updatedVenue, zones: updatedZones } = await api.saveGridLayout(venue.id, layout);
      onVenueUpdated(updatedVenue);
      setZones(updatedZones);
      setMoving(null);
      resetHistory();
      if (exit) leave(false, true);
      toast.success('Схема сохранена');
    } catch (err) {
      toast.error(errMsg(err, 'Ошибка сохранения'));
    } finally {
      setSaving(false);
    }
  };

  const zoneEditForm = (zone: Zone) => (
    <div className="bg-gray-50 rounded-xl p-3 flex flex-wrap items-end gap-3 border border-gray-200">
      <div>
        <label className="block text-xs text-gray-500 mb-1">Название</label>
        <input
          type="text"
          value={editZoneName}
          onChange={e => setEditZoneName(e.target.value)}
          className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm w-28 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
          autoFocus
        />
      </div>
      <div>
        <label className="block text-xs text-gray-500 mb-1">Цена ({currency})</label>
        <input
          type="number"
          value={editZonePrice}
          onChange={e => setEditZonePrice(e.target.value)}
          className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm w-28 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
          min="0"
        />
      </div>
      <DepositFields value={editDeposit} change={setEditDeposit} table={zone.type === 'TABLE'} />
      {zone.type === 'GENERAL' && (
        <div>
          <label className="block text-xs text-gray-500 mb-1">Вместимость</label>
          <input
            type="number"
            value={editZoneCapacity}
            onChange={e => setEditZoneCapacity(e.target.value)}
            className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm w-24 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
            min="1"
          />
        </div>
      )}
      <div>
        <label className="block text-xs text-gray-500 mb-1">Цвет</label>
        <div className="flex gap-1 flex-wrap max-w-[160px]">
          {ZONE_COLORS.map(c => (
            <button
              key={c}
              type="button"
              onClick={() => setEditZoneColor(c)}
              style={{ backgroundColor: c }}
              className={`w-6 h-6 rounded-full border-2 transition-transform ${
                editZoneColor === c ? 'border-gray-900 scale-110' : 'border-transparent hover:scale-105'
              }`}
            />
          ))}
        </div>
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => saveZoneEdit(zone)}
          disabled={savingZoneEdit || !editZoneName.trim() || !editZonePrice}
          className="px-4 py-1.5 text-sm bg-brand text-neutral-950 rounded-lg hover:bg-brand-hover transition-colors disabled:opacity-40"
        >
          {savingZoneEdit ? '...' : 'Сохранить'}
        </button>
        <button
          type="button"
          onClick={() => setEditingZoneId(null)}
          className="px-3 py-1.5 text-sm text-gray-500 hover:text-gray-700 transition-colors"
        >
          Отмена
        </button>
      </div>
    </div>
  );

  return (
    <>
    <div className={expanded ? 'hall-editor bg-white' : 'space-y-4'} aria-label="Редактор схемы">
      <header className="hall-header">
        {expanded && <button type="button" className="hall-btn" disabled={busy} onClick={() => leave()}>← Назад</button>}
        <div className="hall-name">
          <h3 className="font-semibold truncate">{expanded ? venue.name : 'Схема зала'}</h3>
          {expanded && <span className="text-xs text-gray-500">{locked ? 'Просмотр' : dirty ? 'Есть изменения' : 'Без изменений'}</span>}
        </div>
        {locked ? <>
          {!expanded && <button className="hall-btn" onClick={() => setExpanded(true)}>На весь экран</button>}
          <button className="hall-btn hall-primary" onClick={() => { setExpanded(true); setLocked(false); }}>Редактировать</button>
        </> : <>
          <span className="hall-dot" data-dirty={dirty} aria-label={dirty ? 'Есть несохранённые изменения' : 'Без изменений'} />
          <button className="hall-btn hall-history" title="Отменить · Ctrl+Z" aria-label="Отменить действие"
            disabled={!past.length || busy} onClick={() => step(false)}>↶</button>
          <button className="hall-btn hall-history" title="Повторить · Ctrl+Shift+Z" aria-label="Повторить действие"
            disabled={!future.length || busy} onClick={() => step(true)}>↷</button>
          <button className="hall-btn hall-templates" onClick={() => {
            setToolsOpen(true); setShowSaveTemplateForm(false);
            requestAnimationFrame(() => document.getElementById('hall-templates')?.scrollIntoView({block:'nearest'}));
          }}>Шаблоны</button>
          <button className="hall-btn" onClick={() => save(false)} disabled={busy || !numbersReady || zonesLoading || zonesError}>
            {saving ? 'Сохраняю…' : 'Сохранить'}
          </button>
          <button className="hall-btn hall-primary" onClick={() => save(true)}
            disabled={busy || !numbersReady || zonesLoading || zonesError}>Сохранить и выйти</button>
        </>}
      </header>
      <div className={expanded ? 'hall-body' : 'space-y-3'}>
      {expanded && !locked && toolsOpen && <button className="hall-shade" aria-label="Скрыть панель" onClick={() => setToolsOpen(false)} />}
      <aside className={expanded ? 'hall-tools bg-white' : 'space-y-3'} hidden={expanded && (!toolsOpen || locked)}>
      {expanded && <div className="hall-tools-title bg-white">
        <strong>Инструменты</strong>
        <button className="hall-btn" aria-label="Свернуть инструменты" onClick={() => setToolsOpen(false)}>×</button>
      </div>}
      <fieldset disabled={busy} className="min-w-0 space-y-4">
      {zonesLoading && (
        <p className="text-sm text-gray-400">Загрузка зон...</p>
      )}
      {!zonesLoading && zonesError && (
        <div className="flex items-center gap-2 text-sm text-red-600">
          <span>Не удалось загрузить зоны.</span>
          <button
            type="button"
            onClick={loadZones}
            className="underline hover:text-red-700"
          >
            Повторить
          </button>
        </div>
      )}

      {/* Toolbar */}
      {!locked && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <button className="hall-btn" aria-pressed={hand} onClick={() => { setHand(true); setMoving(null); if (window.innerWidth < 900) setToolsOpen(false); }}>Рука</button>
            {/* Block tool */}
            <button
              type="button"
              onClick={() => choose('block')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors border-2 ${
                !hand && activeTool === 'block'
                  ? 'border-gray-700 bg-gray-700 text-white'
                  : 'border-transparent bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              <span className="w-3 h-3 rounded-sm bg-gray-400 shrink-0" />
              Блок
            </button>

            {/* Erase tool */}
            <button
              type="button"
              onClick={() => choose('erase')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors border-2 ${
                !hand && activeTool === 'erase'
                  ? 'border-gray-700 bg-gray-700 text-white'
                  : 'border-transparent bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              <span className="w-3 h-3 rounded-sm border border-gray-400 shrink-0" />
              Стереть
            </button>

            {Object.entries(fixtures).map(([id, fixture]) => (
              <button key={id} type="button" onClick={() => choose(id)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors border-2 ${
                  !hand && activeTool === id ? 'border-gray-700 bg-gray-700 text-white'
                    : 'border-transparent bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}>
                <span className="w-3 h-3 rounded-sm shrink-0" style={{ backgroundColor: fixture.color }} />
                {fixture.label}
              </button>
            ))}

            {/* Divider */}
            <h4 className="hall-section w-full">Зоны</h4>

            {/* Zone tools */}
            {zones.map((zone, i) => (
              editingZoneId === zone.id ? (
                <div key={zone.id} className="w-full">{zoneEditForm(zone)}</div>
              ) : (
                <div
                  key={zone.id}
                  className={`w-full flex items-center rounded-lg border-2 transition-all overflow-hidden ${
                    !hand && activeTool === zone.id ? 'border-gray-800' : 'border-transparent'
                  }`}
                  style={{ backgroundColor: `${zoneColor(zone, i)}18` }}
                >
                  <button
                    type="button"
                    onClick={() => choose(zone.id)}
                    className="flex flex-1 min-w-0 flex-wrap items-center gap-1.5 pl-2.5 pr-1.5 py-1.5 text-sm"
                  >
                    <span className="w-3 h-3 rounded-sm shrink-0" style={{ backgroundColor: zoneColor(zone, i) }} />
                    <span className="font-medium text-gray-800">{zone.name}</span>
                    <span className="text-gray-400 text-xs">{formatPrice(zone.price, currency)}</span>
                    {zone.type === 'GENERAL' && (
                      <span className="text-gray-400 text-xs">· без мест</span>
                    )}
                    {zone.type === 'TABLE' && (
                      <span className="text-gray-400 text-xs">· мест {revenue.details.find(d => d.zone.id === zone.id)?.count}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => startEditZone(zone)}
                    className="text-gray-300 hover:text-brand px-1 py-1.5 text-xs transition-colors"
                    title="Редактировать зону"
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    onClick={() => removeZone(zone)}
                    className="text-gray-300 hover:text-red-400 pr-2 pl-0.5 py-1.5 text-xs transition-colors"
                    title="Удалить зону"
                  >
                    ✕
                  </button>
                </div>
              )
            ))}

            {/* Add zone button */}
            <button
              type="button"
              onClick={() => setShowZoneForm(s => !s)}
              className="flex items-center gap-1 px-3 py-1.5 text-sm text-brand border-2 border-dashed border-brand rounded-lg hover:bg-brand/10 transition-colors"
            >
              + Зона
            </button>
          </div>

          {/* Zone creation form */}
          {showZoneForm && (
            <div className="bg-gray-50 rounded-xl p-3 flex flex-wrap items-end gap-3 border border-gray-200">
              <div>
                <label className="block text-xs text-gray-500 mb-1">Название</label>
                <input
                  type="text"
                  value={newZoneName}
                  onChange={e => setNewZoneName(e.target.value)}
                  className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm w-28 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
                  placeholder="VIP"
                  autoFocus
                />
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">Цена ({currency})</label>
                <input
                  type="number"
                  value={newZonePrice}
                  onChange={e => setNewZonePrice(e.target.value)}
                  className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm w-28 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
                  placeholder="5000"
                  min="0"
                />
              </div>
              <DepositFields value={newDeposit} change={setNewDeposit} table={newZoneType === 'TABLE'} />
              <div>
                <label className="block text-xs text-gray-500 mb-1">Тип зоны</label>
                <select
                  value={newZoneType}
                  onChange={e => { setNewZoneType(e.target.value as ZoneType); setNewDeposit(noDeposit); }}
                  className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
                >
                  <option value="SEATED">Места на сетке</option>
                  <option value="GENERAL">Без конкретных мест</option>
                  <option value="TABLE">Столы</option>
                </select>
                {newZoneType === 'GENERAL' && (
                  <input
                    type="number"
                    value={newZoneCapacity}
                    onChange={e => setNewZoneCapacity(e.target.value)}
                    className="mt-1.5 border border-gray-300 rounded-lg px-3 py-1.5 text-sm w-full focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
                    placeholder="Вместимость"
                    min="1"
                  />
                )}
                {newZoneType === 'TABLE' && (
                  <FurnitureButton value={newFurniture} open={() => setPicker({ mode: 'new', value: newFurniture })} />
                )}
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">Цвет</label>
                <div className="flex gap-1 flex-wrap max-w-[160px]">
                  {ZONE_COLORS.map(c => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setNewZoneColor(c)}
                      style={{ backgroundColor: c }}
                      className={`w-6 h-6 rounded-full border-2 transition-transform ${
                        newZoneColor === c ? 'border-gray-900 scale-110' : 'border-transparent hover:scale-105'
                      }`}
                    />
                  ))}
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={addZone}
                  disabled={
                    addingZone || !newZoneName.trim() || !newZonePrice ||
                    (newZoneType === 'GENERAL' && !newZoneCapacity)
                  }
                  className="px-4 py-1.5 text-sm bg-brand text-neutral-950 rounded-lg hover:bg-brand-hover transition-colors disabled:opacity-40"
                >
                  {addingZone ? '...' : 'Добавить'}
                </button>
                <button
                  type="button"
                  onClick={() => { setShowZoneForm(false); resetZoneForm(); }}
                  className="px-3 py-1.5 text-sm text-gray-500 hover:text-gray-700 transition-colors"
                >
                  Отмена
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {!locked && brush && !showZoneForm && (
        <div className="flex flex-wrap gap-3 items-center">
          <FurnitureButton value={brush} open={() => setPicker({ mode: 'brush', value: brush })} />
          <p className="text-sm">Нажмите на пустую клетку, чтобы поставить стол. Столы можно ставить вплотную.</p>
        </div>
      )}
      {(tableBoxes.length > 0 || numbersError) && (
        <p className="text-sm text-gray-500">
          {locked
            ? 'Номера на столах совпадают с заведением. Разблокируйте схему, чтобы изменить их.'
            : 'Нажмите на стол, чтобы изменить его номер, зону или рассадку.'}
          {numbersError && (
            <>
              {' '}
              <button
                type="button"
                onClick={() => { loadTableNumbers(); }}
                className="underline hover:text-gray-700"
              >
                Повторить загрузку номеров
              </button>
            </>
          )}
        </p>
      )}
      {!locked && <section className="hall-section space-y-3">
        <h4>Размер и ряды</h4>
      {(!locked || rowNumbering) && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" disabled={locked} checked={rowNumbering}
            onChange={e => { checkpoint(); setRowNumbering(e.target.checked); }} />
          <span>Нумеровать места по рядам
            <span className="block text-xs text-gray-500">Ряды идут сверху вниз. В каждом ряду места идут слева направо с 1, без пропусков на проходах. Столы не учитываются.</span>
          </span>
        </label>
      )}
      {/* Grid size controls */}
      {!locked && (
        <div className="flex items-end gap-2">
          <label className="text-xs min-w-0">Строки
            <input type="number" min={1} max={100} value={pendingRows}
              onChange={e => setPendingRows(Number(e.target.value))}
              className="mt-1 w-full border rounded-lg p-1.5 text-sm text-center" />
          </label>
          <label className="text-xs min-w-0">Столбцы
            <input type="number" min={1} max={100} value={pendingCols}
              onChange={e => setPendingCols(Number(e.target.value))}
              className="mt-1 w-full border rounded-lg p-1.5 text-sm text-center" />
          </label>
          <button
            type="button"
            onClick={applyGridSize}
            className="shrink-0 whitespace-nowrap px-3 py-1.5 text-sm bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors"
          >
            Применить
          </button>
        </div>
      )}

      </section>}
      {!locked && <section className="hall-section space-y-2" id="hall-templates">
        <h4>Шаблоны</h4>
          {!locked && (
            <>
              <button
                type="button"
                onClick={() => setShowSaveTemplateForm(s => !s)}
                disabled={zones.length === 0}
                className="px-3 py-1.5 text-sm border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-40"
              >
                Сохранить как шаблон
              </button>
              <div className="relative" ref={templateMenuRef}>
                <button
                  type="button"
                  onClick={() => setTemplateMenuOpen(open => !open)}
                  disabled={applyingTemplateId !== null || templates.length === 0}
                  className="px-3 py-1.5 text-sm border border-gray-300 rounded-lg bg-white hover:bg-gray-50 transition-colors disabled:opacity-40"
                >
                  {applyingTemplateId ? 'Применяю...' : templates.length === 0 ? 'Нет шаблонов' : 'Загрузить шаблон...'}
                </button>
                {templateMenuOpen && templates.length > 0 && (
                  <div className="absolute left-0 z-30 mt-1 w-64 max-h-72 overflow-auto bg-white border border-gray-200 rounded-lg shadow-lg py-1">
                    {templates.map(t => (
                      <div key={t.id} className="flex items-center gap-1 px-1.5">
                        <button
                          type="button"
                          onClick={() => applyTemplate(t.id)}
                          className="flex-1 min-w-0 text-left text-sm px-2 py-1.5 rounded-md hover:bg-gray-50 truncate"
                        >
                          {t.name} ({t.rows}×{t.cols}, {t.zoneCount} зон)
                        </button>
                        {canDeleteTemplates && (
                          <button
                            type="button"
                            title="Удалить шаблон"
                            onClick={() => setTemplateToDelete(t)}
                            className="shrink-0 px-2 py-1 text-xs text-red-600 hover:text-red-700"
                          >
                            Удалить
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
      {showSaveTemplateForm && (
        <div className="bg-gray-50 rounded-xl p-3 flex flex-wrap items-end gap-3 border border-gray-200">
          <div>
            <label className="block text-xs text-gray-500 mb-1">Название шаблона</label>
            <input
              type="text"
              value={templateName}
              onChange={e => setTemplateName(e.target.value)}
              className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm w-56 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
              placeholder="Кирхе — основной зал"
              autoFocus
            />
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={saveAsTemplate}
              disabled={savingTemplate || !templateName.trim()}
              className="px-4 py-1.5 text-sm bg-brand text-neutral-950 rounded-lg hover:bg-brand-hover transition-colors disabled:opacity-40"
            >
              {savingTemplate ? '...' : 'Сохранить'}
            </button>
            <button
              type="button"
              onClick={() => { setShowSaveTemplateForm(false); setTemplateName(''); }}
              className="px-3 py-1.5 text-sm text-gray-500 hover:text-gray-700 transition-colors"
            >
              Отмена
            </button>
          </div>
        </div>
      )}

      {/* Zones load status */}
      </section>}
      {/* Legend when locked */}
      {locked && zones.length > 0 && (
        <div className="flex flex-wrap gap-3">
          {zones.map((zone, i) => {
            const count = revenue.details.find(d => d.zone.id === zone.id)?.count ?? 0;
            return (
              <div key={zone.id} className="flex items-center gap-1.5 text-sm">
                <span className="w-3 h-3 rounded-sm shrink-0" style={{ backgroundColor: zoneColor(zone, i) }} />
                <span className="text-gray-700">{zone.name}</span>
                <span className="text-gray-400">({count} мест)</span>
              </div>
            );
          })}
          <div className="flex items-center gap-1.5 text-sm">
            <span className="w-3 h-3 rounded-sm shrink-0 bg-gray-400" />
            <span className="text-gray-400">Нет мест</span>
          </div>
        </div>
      )}

      {/* Revenue summary */}
      {zones.length > 0 && revenue.details.some(d => d.count > 0) && (
        <div className="bg-white rounded-xl shadow-sm p-4 space-y-2.5 border border-gray-100">
          <span className="text-xs font-medium text-gray-500 uppercase tracking-wide">Ожидаемая выручка</span>
          <div className="space-y-1.5">
            {revenue.details
              .filter(d => d.count > 0)
              .map(({ zone, count, amount }) => (
                <div key={zone.id} className="flex items-center justify-between text-sm">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-3 h-3 rounded-sm shrink-0" style={{ backgroundColor: zone.color ?? '#9ca3af' }} />
                    <span className="text-gray-700 truncate">{zone.name}</span>
                    <span className="text-gray-400 text-xs shrink-0">
                      {count} × {formatPrice(zone.price, currency)}
                    </span>
                  </div>
                  <span className="font-medium text-gray-800 ml-2 shrink-0">
                    {formatPrice(amount, currency)}
                  </span>
                </div>
              ))}
          </div>
          <div className="flex justify-between items-center border-t border-gray-100 pt-2">
            <span className="font-semibold text-gray-700">Итого</span>
            <span className="font-bold text-brand text-lg">{formatPrice(revenue.total, currency)}</span>
          </div>
        </div>
      )}

      {!locked && <>
        <p className="text-xs leading-relaxed text-gray-500">Колесо меняет масштаб. Удерживайте пробел или среднюю кнопку мыши, чтобы двигать схему. На телефоне меняйте масштаб двумя пальцами.</p>
        <button type="button" className="hall-btn text-red-600" onClick={clearAll} disabled={!numbersReady}>Очистить схему</button>
      </>}
      </fieldset>
      </aside>
      {moving && <button className="hall-moving" onClick={() => setMoving(null)}>Выберите новое место стола · Отмена</button>}
      {picker && <FurniturePicker initial={picker.value}
        fields={target && <>
          <div className="flex gap-3">
            <label className="text-xs flex-1 min-w-0">Зона
              <select className="block border rounded-lg p-2 mt-1 w-full text-sm" value={tableZone}
                onChange={e => setTableZone(e.target.value)}>
                {zones.filter(z => z.type === 'TABLE').map(z => <option key={z.id} value={z.id}>{z.name} · {formatPrice(z.price,currency)}</option>)}
              </select>
            </label>
            <label className="text-xs">Номер стола
              <input className="block border rounded-lg p-2 mt-1 w-24 text-sm" type="number" min={1} max={MAX_TABLE_NUMBER}
                value={tableNumber} onChange={e => setTableNumber(e.target.value)}/>
            </label>
          </div>
        </>}
        title={targetKey ? `Стол № ${numberDraft.numbers[targetKey]}` : 'Шаблон для новых столов'}
        whole={(picker.mode === 'new' ? newDeposit.depositMode :
          (target ? zoneById.get(tableZone)?.zone : selected)?.depositMode) === 'WHOLE'}
        placed={!!target} booked={!!targetKey && booked.has(targetKey)}
        close={() => setPicker(null)}
        apply={(value, action) => {
          const zoneId = target ? tableZone : activeTool;
          const number = Number(tableNumber);
          if (target && (action === 'apply' || action === 'move')) {
            if (!Number.isInteger(number) || number < MIN_TABLE_NUMBER || number > MAX_TABLE_NUMBER) return 'Введите номер от 1 до 9999';
            if (Object.entries(numberDraft.numbers).some(([key,n]) =>
              key !== targetKey && key.startsWith(zoneId + ':') && n === number) ||
              reservedNumbers[zoneId]?.includes(number)) return 'Номер уже занят в этой зоне';
          }
          if (target && action === 'batch') {
            if (target.slots.length !== value.slots.length) return 'Сначала сохраните изменение количества мест.';
            const updated = [...placedFurniture];
            for (const { zoneId: id, box } of tableBoxes) {
              const row = box.minRow, col = box.minCol;
              if (id !== zoneId || booked.has(tableNumberKey(id,row,col))) continue;
              const zone = zones.find(z => z.id === id)!;
              const original = configs.get(row*100+col) ?? { ...preset(zone.tableShape ?? 'ROUND', zone.tableChairs ?? 4), row,col };
              if (original.slots.length !== value.slots.length) continue;
              const i = updated.indexOf(original);
              updated[i < 0 ? updated.length : i] = { ...original, groups: value.groups };
            }
            checkpoint();
            setFurniture(updated);
          }
          else if (picker.mode === 'new') setNewFurniture(value);
          else if (target && action === 'delete') eraseTable(target);
          else if (target && action === 'move') {
            setHand(false); setMoving({ ...value, row: target.row, col: target.col, destination:zoneId, number });
            if (window.innerWidth < 900) setToolsOpen(false);
          }
          else {
            if (target && action === 'apply' && !place(zoneId, target.row, target.col, value, target, number)) {
              return 'Стол не помещается. Нажмите «Переместить» и выберите свободное место на схеме.';
            }
            setBrushes(prev => ({ ...prev, [zoneId]: value }));
            choose(zoneId);
          }
          setPicker(null);
          return undefined;
        }}
      />}

      <EditorViewport cells={cells} cols={cols + (rowPreview ? 2 : 0)} zones={zones} expanded={expanded}
        locked={locked} hand={hand} toggleHand={() => { setMoving(null); setHand(v => !v); }}
        toolsOpen={toolsOpen} toggleTools={() => setToolsOpen(v => !v)}
        start={handleCellMouseDown} paint={handleCellMouseEnter} stop={() => { isDrawing.current = false; }}
        info={<>
          <span>{cols} × {rows}</span>
          <span>Столов {tableBoxes.length}</span>
          <span>Мест {revenue.details.reduce((sum,d) => sum + d.count,0)}</span>
          {!locked && <strong>{moving ? 'Укажите новое место стола' : hand ? 'Перемещение' :
            selected?.name ?? (isFixture(activeTool) ? fixtures[activeTool].label : activeTool === 'block' ? 'Блок' : 'Стереть')}</strong>}
        </>}>
        {rowPreview?.map(({ label }, r) => label && (
          <span key={`row-${r}`} className="flex items-center justify-center text-xs text-gray-600"
            style={{ gridRow: r + 1, gridColumn: `${cells[r].length + 1} / span 2` }}>
            Ряд {label}
          </span>
        ))}
        {cells.map((row, r) =>
          row.map((cell, c) => {
            const fixture = isFixture(cell) ? fixtures[cell] : null;
            const entry = isZoneCell(cell) ? zoneById.get(cell) : undefined;
            const zone = entry?.zone ?? null;
            const zoneIndex = entry?.index ?? -1;
            const mergeFill = zone?.type === 'GENERAL' || zone?.type === 'TABLE' || !!fixture;
            const mergeId = fixture ? cell : zone?.id;
            return (
              <div
                key={`${r}-${c}`}
                style={{
                  // Explicit placement — see cellToGridArea
                  ...cellToGridArea(r, c),
                  backgroundColor:
                    cell === 'blocked' ? '#9ca3af' :
                    fixture ? fixture.color :
                    zone?.type === 'TABLE' ? 'var(--hall-cell, white)' :
                    zone ? zoneColor(zone, zoneIndex) + 'cc' : 'var(--hall-cell, white)',
                  cursor: locked ? 'default' : 'crosshair',
                  borderWidth: 1,
                  borderStyle: 'solid',
                  borderTopColor: mergeFill && sameZoneNeighbor(cells, r - 1, c, mergeId!) ? 'transparent' : `var(--hall-line, ${GRID_LINE})`,
                  borderBottomColor: mergeFill && sameZoneNeighbor(cells, r + 1, c, mergeId!) ? 'transparent' : `var(--hall-line, ${GRID_LINE})`,
                  borderLeftColor: mergeFill && sameZoneNeighbor(cells, r, c - 1, mergeId!) ? 'transparent' : `var(--hall-line, ${GRID_LINE})`,
                  borderRightColor: mergeFill && sameZoneNeighbor(cells, r, c + 1, mergeId!) ? 'transparent' : `var(--hall-line, ${GRID_LINE})`,
                }}
                title={fixture?.label}
                data-grid-row={r} data-grid-col={c}
                data-booked={heldSeats.has(r + '-' + c) || undefined}
                className="flex items-center justify-center text-xs font-semibold text-white"
              >{rowPreview?.[r].numbers[c]}</div>
            );
          }),
        )}

        {/* Zone name overlay for GENERAL areas — one per physically separate
            painted region (see generalZoneComponents), drawn over the same
            cells and clipped to them, clicks pass through to the cells below */}
        {generalZoneComponents.map(({ zoneId, box }, i) => {
          const zone = zones.find(z => z.id === zoneId);
          if (!zone) return null;
          return (
            <div
              key={`${zoneId}-${i}`}
              className="flex items-center justify-center text-center font-semibold pointer-events-none px-1"
              style={{
                ...boxToGridArea(box),
                overflow: 'hidden',
                color: '#ffffff',
                textShadow: '0 1px 2px rgba(0,0,0,0.6)',
                fontSize: 14,
                lineHeight: 1.2,
              }}
            >
              {zone.name}
            </div>
          );
        })}

        {/* Stage label overlay — decorative, not a real zone, one per separate area */}
        {stageComponents.map(({ box, zoneId }, i) => (
          <div
            key={i}
            className="flex items-center justify-center text-center font-semibold uppercase tracking-wide pointer-events-none px-1"
            style={{
              ...boxToGridArea(box),
              overflow: 'hidden',
              color: '#ffffff',
              fontSize: 14,
              writingMode: zoneId === 'bar' && box.maxRow - box.minRow > box.maxCol - box.minCol ? 'vertical-rl' : 'horizontal-tb',
              lineHeight: 1.2,
            }}
          >
            {zoneId === 'stage' ? 'Сцена' : 'Бар'}
          </div>
        ))}

        {/* Table icons — one per connected footprint, not per cell.
            The number is the venue's own table number, editable in place. */}
        {tableBoxes.map(({ zoneId, box }) => {
          const zone = zones.find(z => z.id === zoneId);
          if (!zone) return null;
          const footprint: Footprint = { rows: box.maxRow - box.minRow + 1, cols: box.maxCol - box.minCol + 1 };
          const key = tableNumberKey(zoneId, box.minRow, box.minCol);
          const config = configs.get(box.minRow * 100 + box.minCol);
          const number = numberDraft.numbers[key];
          return (
            <div
              key={key}
              className="relative pointer-events-none p-0.5"
              style={{ ...boxToGridArea(box), overflow: 'hidden' }}
            >
              <TableIcon
                config={config}
                shape={config?.shape ?? zone.tableShape ?? 'ROUND'}
                chairs={config?.slots.length ?? zone.tableChairs ?? 1}
                footprint={footprint}
                label={number != null ? String(number) : undefined}
              />
              {!locked && number != null && <button type="button" className="absolute inset-0 pointer-events-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-500"
                disabled={busy || hand} aria-label={`Настроить стол № ${number}`}
                onClick={() => handleCellMouseDown(box.minRow,box.minCol)} />}
            </div>
          );
        })}
      </EditorViewport>

      </div>
    </div>
    {exitPrompt && <ConfirmDialog title="Выйти без сохранения?"
      message="Изменения расстановки будут потеряны. Уже сохранённые настройки зон останутся."
      confirmLabel="Выйти без сохранения" cancelLabel="Остаться"
      onConfirm={() => leave(true)} onCancel={() => setExitPrompt(false)} />}
    {templateToDelete && (
      <ConfirmDialog
        title="Удалить шаблон"
        message={`Шаблон «${templateToDelete.name}» будет удалён. Схемы уже созданных мероприятий не изменятся.`}
        confirmLabel={deletingTemplateId ? 'Удаление...' : 'Удалить'}
        onConfirm={removeTemplate}
        onCancel={() => { if (!deletingTemplateId) setTemplateToDelete(null); }}
      />
    )}
    </>
  );
}
