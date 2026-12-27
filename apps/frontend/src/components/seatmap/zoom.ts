// 100% is the entire fitted hall.
export const MIN_ZOOM = 1;
export const INITIAL_ZOOM = MIN_ZOOM;
export const MAX_ZOOM = 12;
export const ZOOM_STEP = 0.25;

export function clampZoom(value: number, min = MIN_ZOOM, max = MAX_ZOOM): number {
  if (Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function snapZoom(value: number, step = ZOOM_STEP): number {
  return clampZoom(Math.round(value / step) * step);
}

export function zoomIn(current: number, step = ZOOM_STEP): number {
  return snapZoom(current + step);
}

export function zoomOut(current: number, step = ZOOM_STEP): number {
  return snapZoom(current - step);
}

export function wheelZoom(current: number, deltaY: number, deltaMode: number) {
  const pixels = deltaY * (deltaMode === 1 ? 32 : deltaMode === 2 ? 120 : 1);
  return clampZoom(current * Math.exp(-Math.max(-150, Math.min(150, pixels)) * 0.002));
}
