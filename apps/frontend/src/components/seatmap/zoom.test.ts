import { describe, expect, it } from 'vitest';
import { wheelZoom, clampZoom, INITIAL_ZOOM, MAX_ZOOM, MIN_ZOOM, snapZoom, zoomIn, zoomOut } from './zoom';

describe('clampZoom', () => {
  it('keeps values inside the allowed range', () => {
    expect(clampZoom(1.5)).toBe(1.5);
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(clampZoom(99)).toBe(MAX_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(MIN_ZOOM);
  });
});

describe('snapZoom / zoomIn / zoomOut', () => {
  it('snaps to the zoom step', () => {
    expect(snapZoom(1.12)).toBe(1);
    expect(snapZoom(1.13)).toBe(1.25);
  });

  it('steps in and out without leaving the range', () => {
    expect(zoomIn(INITIAL_ZOOM)).toBe(1.25);
    expect(zoomOut(INITIAL_ZOOM)).toBe(INITIAL_ZOOM);
    expect(zoomIn(MAX_ZOOM)).toBe(MAX_ZOOM);
    expect(zoomOut(MIN_ZOOM)).toBe(MIN_ZOOM);
  });
});

describe('wheel zoom', () => {
  it('zooms in and back out to the entire hall', () => {
    const closer = wheelZoom(INITIAL_ZOOM, -100, 0);
    expect(closer).toBeGreaterThan(INITIAL_ZOOM);
    expect(wheelZoom(closer, 100, 0)).toBeCloseTo(INITIAL_ZOOM);
    expect(wheelZoom(INITIAL_ZOOM, 100, 0)).toBe(INITIAL_ZOOM);
    expect(wheelZoom(MAX_ZOOM, -100, 0)).toBe(MAX_ZOOM);
  });

  it('handles line and page wheel events without large jumps', () => {
    expect(wheelZoom(1, -3, 1)).toBeCloseTo(wheelZoom(1, -96, 0));
    expect(wheelZoom(1, -1, 2)).toBeCloseTo(wheelZoom(1, -120, 0));
    expect(wheelZoom(1, -5000, 0)).toBeLessThan(1.4);
  });
});
