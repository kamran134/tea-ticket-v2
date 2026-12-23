import { describe, expect, it } from 'vitest';
import { furnitureMarkers, oriented, preset, tableChairLayout } from './tableChairLayout';

describe('tableChairLayout', () => {
  it('emits one marker per chair on a round table', () => {
    const markers = tableChairLayout('ROUND', 8, { rows: 4, cols: 4 });
    expect(markers).toHaveLength(8);
    expect(markers.map(m => m.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(new Set(markers.map(m => `${m.x.toFixed(3)},${m.y.toFixed(3)}`)).size).toBe(8);
  });

  it('places rect chairs on two sides', () => {
    const markers = tableChairLayout('RECT', 6, { rows: 2, cols: 4 });
    expect(markers).toHaveLength(6);
    const ys = [...new Set(markers.map(m => m.y))];
    expect(ys).toHaveLength(2);
  });

  it('places sofa chairs in a single row', () => {
    const markers = tableChairLayout('SOFA', 4, { rows: 2, cols: 4 });
    expect(markers).toHaveLength(4);
    expect(new Set(markers.map(m => m.y)).size).toBe(1);
  });

  it('returns no markers for empty tables', () => {
    expect(tableChairLayout('ROUND', 0, { rows: 3, cols: 3 })).toEqual([]);
  });
});

it('keeps chair numbers and slot positions through rotation and manual edits', () => {
  for (const shape of ['RECT', 'SOFA', 'ROUND'] as const) {
    for (let n = 1; n <= 12; n++) {
      const config = preset(shape, n);
      expect(new Set(config.slots).size).toBe(Math.min(n, shape === 'SOFA' ? 8 : 12));
      const size = { rows: 2, cols: 4 };
      const base = furnitureMarkers(config, size);
      const rotated = furnitureMarkers({ ...config, turn: 1 }, oriented(size, 1));
      rotated.forEach((m, i) => {
        expect(m.index).toBe(i);
        expect(m.x).toBeCloseTo(2 - base[i].y);
        expect(m.y).toBeCloseTo(base[i].x);
      });
      const manual = furnitureMarkers({ ...config, slots: [config.slots[n > 1 ? 1 : 0]] }, size);
      expect(manual[0].x).toBe(base[n > 1 ? 1 : 0].x);
    }
  }
});

it('centres one chair on each square side and preserves empty sides', () => {
  const size = { rows: 3, cols: 3 };
  const square = preset('SQUARE', 8);
  expect(square.slots).toEqual([0, 1, 2, 3]);
  const [top, right, bottom, left] = furnitureMarkers(square, size);
  expect([top.x, right.y, bottom.x, left.y]).toEqual([1.5, 1.5, 1.5, 1.5]);
  expect(top.y).toBeLessThan(0.5);
  expect(right.x).toBeGreaterThan(2.5);
  expect(bottom.y).toBeGreaterThan(2.5);
  expect(left.x).toBeLessThan(0.5);
  expect(furnitureMarkers({ ...square, slots: [0, 3] }, size)[1]).toEqual({ ...left, index: 1 });
});
