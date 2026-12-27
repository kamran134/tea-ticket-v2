import { forwardRef, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { fittedCellSize, GRID_CELL_SIZE } from './gridGeometry';

interface Props {
  rows: number;
  cols: number;
  /** CSS length capping the canvas height before it starts scrolling. */
  maxHeight: string;
  /** Fit the entire hall before applying buyer zoom. The editor keeps fixed cells. */
  fitHall?: boolean;
  cellSize?: number;
  /** Visual scale on top of the fitted cell size. Pan remains native overflow. */
  zoom?: number;
  tone?: 'light' | 'dark';
  className?: string;
  onMouseLeave?: () => void;
  onScroll?: () => void;
  onDoubleClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
  children: ReactNode;
}

// The scrollable venue canvas, shared by the admin editor and the buyer's
// seat picker so the two cannot drift apart geometrically.
export const GridCanvas = forwardRef<HTMLDivElement, Props>(function GridCanvas(
  {
    rows,
    cols,
    maxHeight,
    fitHall = false,
    cellSize = GRID_CELL_SIZE,
    zoom = 1,
    tone = 'light',
    className,
    onMouseLeave,
    onScroll,
    onDoubleClick,
    children,
  },
  ref,
) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [fit, setFit] = useState(cellSize);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!fitHall || !canvas || !cols || !rows) return;
    const measure = () => {
      // Use the outer box so scrollbars appearing during zoom don't change the baseline.
      setFit(fittedCellSize(canvas.offsetWidth, canvas.offsetHeight, cols, rows, cellSize));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(canvas, { box: 'border-box' });
    measure();
    return () => observer.disconnect();
  }, [fitHall, cols, rows, cellSize]);
  if (rows < 1 || cols < 1) return null;
  const track = fitHall ? fit * zoom : cellSize;
  const trackSize = `${track}px`;

  return (
    <div
      ref={node => {
        canvasRef.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
      }}
      data-small-seats={fitHall && track < 14 ? 'true' : undefined}
      className={[
        'w-full rounded-xl border select-none overflow-auto overscroll-contain',
        tone === 'dark' ? 'seat-map-canvas' : 'border-gray-200 bg-gray-100',
        fitHall ? 'grid-canvas-fit' : '',
        className ?? '',
      ].join(' ')}
      style={{ maxHeight, cursor: fitHall && zoom > 1 ? 'grab' : undefined }}
      onMouseLeave={onMouseLeave}
      onScroll={onScroll}
      onDoubleClick={onDoubleClick}
    >
      <div style={{ width: 'max-content', margin: 'auto', flexShrink: 0 }}>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${cols}, ${trackSize})`,
            gridTemplateRows: `repeat(${rows}, ${trackSize})`,
            width: 'max-content',
            '--grid-track-size': trackSize,
          } as React.CSSProperties}
        >
          {children}
        </div>
      </div>
    </div>
  );
});

GridCanvas.displayName = 'GridCanvas';

