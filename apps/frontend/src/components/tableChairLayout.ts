import type { Furniture, TableShape } from '../types';

export interface Footprint {
  rows: number;
  cols: number;
}

export type ChairMarkerShape = 'circle' | 'rect';

export interface ChairMarker {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  shape: ChairMarkerShape;
}

export function tableChairLayout(
  shape: TableShape,
  chairs: number,
  footprint: Footprint,
): ChairMarker[] {
  const count = Math.max(0, Math.floor(chairs));
  if (count === 0) return [];
  if (shape === 'SQUARE') {
    const { rows, cols } = footprint;
    const size = Math.min(rows, cols) * 0.18;
    const sides = [[0.5, 0.11], [0.89, 0.5], [0.5, 0.89], [0.11, 0.5]];
    return preset(shape, count).slots.map((slot, index) => ({
      index, x: cols * sides[slot][0], y: rows * sides[slot][1],
      width: size, height: size, shape: 'rect' as const,
    }));
  }
  if (shape === 'SOFA') return sofaChairs(count, footprint);
  if (shape === 'RECT') return rectChairs(count, footprint);
  return roundChairs(count, footprint);
}

function roundChairs(chairs: number, { rows, cols }: Footprint): ChairMarker[] {
  const cx = cols / 2;
  const cy = rows / 2;
  const unit = Math.min(rows, cols);
  const chairR = unit * 0.09;
  const orbit = unit * 0.42;
  const size = chairR * 2;
  return Array.from({ length: chairs }, (_, i) => {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / chairs;
    return {
      index: i,
      x: cx + orbit * Math.cos(angle),
      y: cy + orbit * Math.sin(angle),
      width: size,
      height: size,
      shape: 'circle' as const,
    };
  });
}

function rectChairs(chairs: number, { rows, cols }: Footprint): ChairMarker[] {
  const chairSize = Math.min(rows * 0.21, cols * 0.18, cols * 0.76 / Math.ceil(chairs / 2));
  const topCount = Math.ceil(chairs / 2);
  const bottomCount = chairs - topCount;
  const place = (count: number, y: number, startIndex: number) =>
    Array.from({ length: count }, (_, i) => ({
      index: startIndex + i,
      x: cols * (0.1 + ((i + 0.5) / count) * 0.8),
      y,
      width: chairSize,
      height: chairSize,
      shape: 'rect' as const,
    }));
  return [
    ...place(topCount, rows * 0.12, 0),
    ...(bottomCount > 0 ? place(bottomCount, rows * 0.88, topCount) : []),
  ];
}

function sofaChairs(chairs: number, { rows, cols }: Footprint): ChairMarker[] {
  const benchH = rows * 0.4;
  const y = rows * 0.05 + benchH / 2;
  const x0 = cols * 0.05;
  const benchW = cols * 0.9;
  const width = (benchW / chairs) * 0.78;
  return Array.from({ length: chairs }, (_, i) => ({
    index: i,
    x: x0 + ((i + 0.5) / chairs) * benchW,
    y,
    width,
    height: benchH * 0.72,
    shape: 'rect' as const,
  }));
}

// Slots are fixed so adding a chair never moves its neighbours.
export function preset(shape: TableShape, count: number, turn = 0): Furniture {
  const n = Math.min(shape === 'SQUARE' ? 4 : shape === 'SOFA' ? 8 : 12, Math.max(1, count));
  const slots = Array.from({ length: n }, (_, i) => {
    if (shape === 'SQUARE') return n === 2 ? i * 2 : i;
    if (shape === 'ROUND') return Math.round(i * 12 / n);
    if (shape === 'SOFA') return Math.floor((i + 0.5) * 8 / n);
    if (i >= 10) return i;
    const top = Math.ceil(Math.min(n, 10) / 2);
    const bottom = Math.min(n, 10) - top;
    return i < top ? Math.floor((i + 0.5) * 5 / top)
      : 5 + Math.floor((i - top + 0.5) * 5 / bottom);
  });
  return { shape, turn, slots };
}

export function oriented(size: Footprint, turn: number): Footprint {
  return turn % 2 ? { rows: size.cols, cols: size.rows } : size;
}

export function furnitureMarkers(config: Furniture, footprint: Footprint): ChairMarker[] {
  const { shape, slots, turn } = config;
  const size = oriented(footprint, turn);
  const { rows, cols } = size;
  const positions = tableChairLayout(shape, shape === 'SOFA' ? 8 : shape === 'RECT' ? 10 : 12, size);
  if (shape === 'RECT') {
    for (const x of [cols * 0.09, cols * 0.91]) {
      positions.push({ ...positions[0], x, y: rows / 2 });
    }
  }
  return slots.map((slot, index) => {
    const marker = { ...positions[slot], index };
    if (shape === 'ROUND') marker.width = marker.height = Math.min(rows, cols) * 0.16;
    let height = rows;
    let width = cols;
    for (let i = 0; i < turn; i++) {
      [marker.x, marker.y] = [height - marker.y, marker.x];
      [marker.width, marker.height] = [marker.height, marker.width];
      [height, width] = [width, height];
    }
    return marker;
  });
}
