import { forwardRef, useEffect, useRef, useState, type ReactNode } from 'react';
import { GRID_CELL_SIZE } from './gridGeometry';

interface Props {
  rows: number;
  cols: number;
  /** CSS length capping the canvas height before it starts scrolling. */
  maxHeight: string;
  /**
   * Number of columns that must fit within the container's width without a
   * horizontal scrollbar. When set, the cell shrinks below GRID_CELL_SIZE as
   * needed to fit min(cols, fitCols) columns; past fitCols columns it stops
   * shrinking and the canvas scrolls instead.
   * Omit to keep the cell fixed at GRID_CELL_SIZE (used by the admin editor).
   */
  fitCols?: number;
  /** Fit the entire hall on narrow screens. */
  fitMobile?: boolean;
  /** Pixel size of one cell before fitCols shrinking. Default GRID_CELL_SIZE. */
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
//
// Both tracks always use the same size, keeping cells square. Without
// fitCols the cell is fixed at GRID_CELL_SIZE (admin painting). With fitCols
// the cell shrinks via a CSS calc() so min(cols, fitCols) columns fit in the
// container — including on mobile, so the buyer first sees the whole plan
// (stage as the landmark) and then zooms in. `zoom` scales that fitted grid
// with a CSS transform; a sizer wrapper keeps scrollWidth/Height in sync so
// pan is ordinary overflow. Fixed tracks stop overlay content from growing a
// row and shifting the whole grid.
export const GridCanvas = forwardRef<HTMLDivElement, Props>(function GridCanvas(
  {
    rows,
    cols,
    maxHeight,
    fitCols,
    fitMobile = false,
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
  const [mobileTrack, setMobileTrack] = useState<number>();
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!fitMobile || !canvas) return;
    const measure = () => {
      if (window.matchMedia('(max-width: 767px)').matches && cols && rows) {
        setMobileTrack(Math.min((canvas.clientWidth - 2) / cols, (canvas.clientHeight - 2) / rows, cellSize));
      } else {
        setMobileTrack(undefined);
      }
    };
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    measure();
    return () => observer.disconnect();
  }, [fitMobile, cols, rows, cellSize]);
  if (rows < 1 || cols < 1) return null;

  // --grid-cell-min is the floor under the fitted size, set per surface in CSS rather
  // than inline so a media query can raise it for touch: fitting 45 columns into a phone
  // produced ~8px cells, well under a tappable target. Defaults to 0, i.e. fit as before.
  const trackSize = mobileTrack && mobileTrack > 0 ? `${mobileTrack * zoom}px` : fitCols
    ? `max(var(--grid-cell-min, 0px), min(${cellSize}px, calc((100cqw - 2px) / var(--grid-fit-cols, ${Math.min(cols, fitCols)}))))`
    : `${cellSize}px`;

  const scale = !mobileTrack && zoom > 0 && zoom !== 1 ? zoom : 1;

  return (
    <div
      ref={node => {
        canvasRef.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
      }}
      data-small-seats={mobileTrack !== undefined && mobileTrack * zoom < 14 ? 'true' : undefined}
      className={[
        'w-full rounded-xl border select-none overflow-auto overscroll-contain',
        tone === 'dark' ? 'seat-map-canvas' : 'border-gray-200 bg-gray-100',
        fitMobile ? 'grid-canvas-fit-mobile' : '',
        className ?? '',
      ].join(' ')}
      style={{ maxHeight, containerType: 'inline-size', '--grid-mobile-cols': cols } as React.CSSProperties}
      onMouseLeave={onMouseLeave}
      onScroll={onScroll}
      onDoubleClick={onDoubleClick}
    >
      <div
        style={
          scale === 1
            ? { width: 'max-content', margin: '0 auto' }
            : {
              width: `calc((${trackSize}) * ${cols} * ${scale})`,
              height: `calc((${trackSize}) * ${rows} * ${scale})`,
              margin: '0 auto',
            }
        }
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${cols}, ${trackSize})`,
            gridTemplateRows: `repeat(${rows}, ${trackSize})`,
            width: 'max-content',
            '--grid-track-size': trackSize,
            '--grid-zoom': scale,
            transform: scale === 1 ? undefined : `scale(${scale})`,
            transformOrigin: '0 0',
            willChange: scale === 1 ? undefined : 'transform',
          } as React.CSSProperties}
        >
          {children}
        </div>
      </div>
    </div>
  );
});

GridCanvas.displayName = 'GridCanvas';

