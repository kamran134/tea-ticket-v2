import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { GridCellState, Zone } from '../../types';
import { fittedCellSize, fixtures, GRID_CELL_SIZE, isFixture } from './gridGeometry';
import { GridCanvas } from './GridCanvas';
import { zoneColor } from './zoneColors';

type Point = { x: number; y: number };
type Props = {
  cells: GridCellState[][];
  cols: number;
  zones: Zone[];
  expanded: boolean;
  locked: boolean;
  hand: boolean;
  toggleHand: () => void;
  toggleTools: () => void;
  toolsOpen: boolean;
  info: ReactNode;
  start: (row: number, col: number) => void;
  paint: (row: number, col: number) => void;
  stop: () => void;
  children: ReactNode;
};

function midpoint(a: Point, b: Point) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function EditorViewport({ cells, cols, zones, expanded, locked, hand, toggleHand, toggleTools,
  toolsOpen, info, start, paint, stop, children }: Props) {
  const rows = cells.length;
  const viewport = useRef<HTMLDivElement>(null);
  const mini = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState(true);
  const [space, setSpace] = useState(false);
  const [size, setSize] = useState(GRID_CELL_SIZE);
  const [fit, setFit] = useState(GRID_CELL_SIZE);
  const auto = useRef(true);
  const cell = expanded ? size : GRID_CELL_SIZE;
  const points = useRef(new Map<number, Point>());
  const mode = useRef<'pan' | 'paint' | 'tap' | 'pinch' | null>(null);
  const tap = useRef<Point | null>(null);
  const anchor = useRef<{ x: number; y: number; at: Point } | null>(null);
  const showMap = expanded && map && size > fit + 0.01;

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!expanded || !el) return;
    auto.current = true;
    const measure = () => {
      const next = fittedCellSize(el.offsetWidth, el.offsetHeight, cols, rows, GRID_CELL_SIZE);
      setFit(next);
      if (auto.current) setSize(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [expanded, cols, rows]);

  // The grid is centered when it fits. Include that margin in the zoom origin.
  function zoom(next: number, at?: Point, previous = at) {
    const el = viewport.current!;
    const target = Math.max(fit, Math.min(120, next));
    auto.current = target === fit;
    if (target === size) return;
    const rect = el.getBoundingClientRect();
    const origin = previous ?? { x: rect.left + el.clientWidth/2, y: rect.top + el.clientHeight/2 };
    const grid = el.firstElementChild!.getBoundingClientRect();
    anchor.current = { x: (origin.x - grid.left) / size, y: (origin.y - grid.top) / size, at: at ?? origin };
    setSize(target);
  }

  useLayoutEffect(() => {
    const el = viewport.current!;
    const point = anchor.current;
    if (!point || !el) return;
    anchor.current = null;
    const grid = el.firstElementChild!.getBoundingClientRect();
    el.scrollBy(grid.left + point.x * size - point.at.x, grid.top + point.y * size - point.at.y);
  }, [size]);

  useEffect(() => {
    const el = viewport.current;
    if (!expanded || !el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (mode.current === 'paint') return;
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      zoom(size * Math.exp(-Math.max(-200, Math.min(200, delta)) * 0.002), { x:e.clientX, y:e.clientY });
    };
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.ctrlKey || e.altKey || e.metaKey || document.querySelector('dialog[open]') ||
          (e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return;
      e.preventDefault();
      setSpace(true);
    };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') setSpace(false); };
    const reset = () => { setSpace(false); points.current.clear(); mode.current = null; stop(); };
    el.addEventListener('wheel', wheel, { passive:false });
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', reset);
    return () => {
      el.removeEventListener('wheel', wheel);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', reset);
    };
  });

  const point = (e: PointerEvent) => ({ x:e.clientX, y:e.clientY });
  function hit(p: Point, action: Props['start']) {
    const target = document.elementFromPoint(p.x,p.y)?.closest<HTMLElement>('[data-grid-row]');
    if (target && viewport.current?.contains(target)) action(Number(target.dataset.gridRow),Number(target.dataset.gridCol));
  }
  function down(e: PointerEvent<HTMLDivElement>) {
    if (!expanded || e.button > 1) return;
    const pan = hand || space || locked || e.button === 1;
    if ((e.target as HTMLElement).closest('.hall-mini') || (!pan && (e.target as HTMLElement).closest('input,button'))) return;
    const el = viewport.current!;
    if (e.target === el) {
      const rect = el.getBoundingClientRect();
      if (e.clientX >= rect.left + el.clientWidth || e.clientY >= rect.top + el.clientHeight) return;
    }
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    const p = point(e);
    points.current.set(e.pointerId,p);
    if (points.current.size > 1) {
      mode.current = 'pinch';
      stop();
    } else if (pan) mode.current = 'pan';
    else if (e.pointerType === 'touch') {
      // Commit only on release so adding a second finger never paints.
      mode.current = 'tap';
      tap.current = p;
    } else {
      mode.current = 'paint';
      hit(p,start);
    }
  }
  function move(e: PointerEvent) {
    const old = points.current.get(e.pointerId);
    if (!old) return;
    const p = point(e);
    points.current.set(e.pointerId,p);
    const el = viewport.current!;
    if (mode.current === 'pinch') {
      const other = [...points.current.entries()].find(([id]) => id !== e.pointerId)?.[1];
      if (other && distance(old,other) > 4) zoom(size * distance(p,other) / distance(old,other), midpoint(p,other), midpoint(old,other));
    } else if (mode.current === 'pan') el.scrollBy(old.x-p.x,old.y-p.y);
    else if (mode.current === 'paint') hit(p,paint);
    else if (mode.current === 'tap' && tap.current && distance(tap.current,p) > 9) mode.current = 'pan';
  }
  function end(e: PointerEvent) {
    if (!points.current.delete(e.pointerId)) return;
    if (mode.current === 'tap' && e.type === 'pointerup') hit(point(e),start);
    stop();
    mode.current = points.current.size ? 'pan' : null;
  }

  useLayoutEffect(() => {
    const ctx = mini.current?.getContext('2d');
    if (!ctx || !showMap) return;
    const colors = new Map(zones.map((z,i) => [z.id,zoneColor(z,i)]));
    ctx.clearRect(0,0,cols,rows);
    cells.forEach((row,r) => row.forEach((id,c) => {
      ctx.fillStyle = isFixture(id) ? fixtures[id].color : colors.get(id) ?? (id === 'blocked' ? '#89909a' : '#edf0f4');
      ctx.fillRect(c,r,1,1);
    }));
  }, [cells,zones,showMap,cols,rows]);
  function updateFrame() {
    const el = viewport.current, box = frame.current;
    if (!el || !box) return;
    Object.assign(box.style, {
      left: el.scrollLeft / el.scrollWidth * 100 + '%', top: el.scrollTop / el.scrollHeight * 100 + '%',
      width: el.clientWidth / el.scrollWidth * 100 + '%', height: el.clientHeight / el.scrollHeight * 100 + '%',
    });
  }
  useLayoutEffect(() => {
    if (!showMap) return;
    updateFrame();
    const observer = new ResizeObserver(updateFrame);
    observer.observe(viewport.current!);
    return () => observer.disconnect();
  }, [showMap,cell,rows,cols]);

  return <div className={expanded ? 'hall-main' : ''}>
    <div className={expanded ? 'hall-stage' : ''} data-pan={hand || space || locked}
      onPointerDownCapture={down} onPointerMove={move} onPointerCancel={end} onPointerUp={end} onLostPointerCapture={end}>
      <GridCanvas ref={viewport} rows={rows} cols={cols} maxHeight={expanded ? '100%' : '55vh'} cellSize={cell}
        className={expanded ? 'hall-scroll' : ''} onScroll={updateFrame}>
        {children}
      </GridCanvas>
      {showMap && <button type="button" aria-label="Перейти по миникарте" className="hall-mini"
        style={{ width: Math.min(154,104*cols/rows), aspectRatio:cols/rows }}
        onClick={e => {
          const rect = e.currentTarget.getBoundingClientRect();
          const el = viewport.current!;
          el.scrollTo((e.clientX-rect.left)/rect.width*el.scrollWidth - el.clientWidth/2,
            (e.clientY-rect.top)/rect.height*el.scrollHeight - el.clientHeight/2);
        }}>
        <canvas ref={mini} width={cols} height={rows} />
        <div ref={frame} />
      </button>}
    </div>
    {expanded && <footer className="hall-footer bg-white">
      {!locked && <>
        <button className="hall-btn" aria-label="Инструменты" aria-expanded={toolsOpen} onClick={toggleTools}>Инструменты</button>
        <button className="hall-btn" aria-pressed={hand || space} onClick={toggleHand} title="Перемещать схему · пробел">Рука</button>
      </>}
      <div className="hall-info">{info}</div>
      <div className="hall-zoom">
        <button className="hall-btn" aria-label="Уменьшить" disabled={size <= fit} onClick={() => zoom(size / 1.25)}>−</button>
        <button className="hall-btn" title="Вернуть 100%" onClick={() => zoom(GRID_CELL_SIZE)}>{Math.round(size/GRID_CELL_SIZE*100)}%</button>
        <button className="hall-btn" aria-label="Увеличить" disabled={size >= 120} onClick={() => zoom(size * 1.25)}>+</button>
        <button className="hall-btn" onClick={() => zoom(fit)}>Вписать</button>
        <button className="hall-btn" aria-pressed={map} onClick={() => setMap(v => !v)} title="Миникарта при увеличении">Карта</button>
      </div>
    </footer>}
  </div>;
}
