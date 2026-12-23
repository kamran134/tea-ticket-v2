import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { wheelZoom, clampZoom, INITIAL_ZOOM, MAX_ZOOM, MIN_ZOOM, zoomIn as stepIn, zoomOut as stepOut } from './zoom';

interface PinchOrigin {
  x: number;
  y: number;
}

function touchDistance(a: Touch, b: Touch): number {
  const dx = a.clientX - b.clientX;
  const dy = a.clientY - b.clientY;
  return Math.hypot(dx, dy);
}

function touchMidpoint(a: Touch, b: Touch): PinchOrigin {
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
}

export function useMapZoom(scrollRef: RefObject<HTMLElement | null>) {
  const [zoom, setZoom] = useState(INITIAL_ZOOM);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const pendingScroll = useRef<{ left: number; top: number } | null>(null);
  const pinchRef = useRef<{ distance: number; zoom: number } | null>(null);

  const applyZoom = useCallback((next: number, origin?: PinchOrigin) => {
    const prev = zoomRef.current;
    const clamped = clampZoom(next);
    if (Math.abs(clamped - prev) < 0.001) return;

    const el = scrollRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      const ox = origin ? origin.x - rect.left : rect.width / 2;
      const oy = origin ? origin.y - rect.top : rect.height / 2;
      const ratio = clamped / prev;
      const content = el.firstElementChild?.getBoundingClientRect();
      pendingScroll.current = {
        left: content ? (rect.left + ox - content.left) * ratio - ox : (el.scrollLeft + ox) * ratio - ox,
        top: content ? (rect.top + oy - content.top) * ratio - oy : (el.scrollTop + oy) * ratio - oy,
      };
    }
    setZoom(clamped);
  }, [scrollRef]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const pending = pendingScroll.current;
    if (!el || !pending) return;
    el.scrollLeft = pending.left;
    el.scrollTop = pending.top;
    pendingScroll.current = null;
  }, [zoom, scrollRef]);

  const zoomIn = useCallback(() => applyZoom(stepIn(zoomRef.current)), [applyZoom]);
  const zoomOut = useCallback(() => applyZoom(stepOut(zoomRef.current)), [applyZoom]);
  const zoomAt = useCallback((x: number, y: number) => applyZoom(zoomRef.current * 1.75, { x, y }), [applyZoom]);
  const resetZoom = useCallback(() => {
    pendingScroll.current = { left: 0, top: 0 };
    setZoom(INITIAL_ZOOM);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      pinchRef.current = {
        distance: touchDistance(e.touches[0], e.touches[1]),
        zoom: zoomRef.current,
      };
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2 || !pinchRef.current) return;
      e.preventDefault();
      const distance = touchDistance(e.touches[0], e.touches[1]);
      if (pinchRef.current.distance < 8) return;
      applyZoom(
        pinchRef.current.zoom * (distance / pinchRef.current.distance),
        touchMidpoint(e.touches[0], e.touches[1]),
      );
    };

    const onTouchEnd = () => {
      pinchRef.current = null;
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.deltaY) return;
      e.preventDefault();
      applyZoom(wheelZoom(zoomRef.current, e.deltaY, e.deltaMode), { x: e.clientX, y: e.clientY });
    };

    // Capture only after a drag starts, so an ordinary click still selects a seat.
    let drag: { id: number; x: number; y: number; left: number; top: number } | null = null;
    const startPan = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.button !== 0 || zoomRef.current <= MIN_ZOOM) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
    };
    const pan = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId || !(e.buttons & 1)) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!el.hasPointerCapture(e.pointerId)) {
        if (Math.hypot(dx, dy) < 5) return;
        el.setPointerCapture(e.pointerId);
      }
      el.scrollLeft = drag.left - dx;
      el.scrollTop = drag.top - dy;
    };
    const stopPan = () => { drag = null; };
    el.addEventListener('pointerdown', startPan);
    el.addEventListener('pointermove', pan);
    window.addEventListener('pointerup', stopPan);
    window.addEventListener('pointercancel', stopPan);
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('pointerdown', startPan);
      el.removeEventListener('pointermove', pan);
      window.removeEventListener('pointerup', stopPan);
      window.removeEventListener('pointercancel', stopPan);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('wheel', onWheel);
    };
  }, [applyZoom, scrollRef]);

  return {
    zoom,
    zoomIn,
    zoomOut,
    zoomAt,
    resetZoom,
    canZoomIn: zoom < MAX_ZOOM - 0.001,
    canZoomOut: zoom > MIN_ZOOM + 0.001,
    canReset: zoom !== INITIAL_ZOOM,
  };
}
