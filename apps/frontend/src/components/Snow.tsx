import { useEffect, useRef, type MouseEvent } from 'react';

export function shapeSnow(control: HTMLElement | null) {
  if (!control) return;
  const count = 2 + Math.floor(Math.random() * 4);
  const peaks = Array.from({ length: count }, (_, index) => {
    const center = 12 + (index + Math.random() * 0.6) * (76 / count);
    const radius = 12 + Math.random() * 15;
    const height = 24 + Math.random() * 35;
    return `radial-gradient(ellipse ${radius}% ${height}% at ${center}% 65%, white 85%, transparent 100%)`;
  });
  control.style.setProperty('--snow-peaks', peaks.join(', '));
  control.style.setProperty('--snow-scale', String(0.7 + Math.random() * 0.3));
}

export function CursorSnow() {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const cap = ref.current!;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    let previous: PointerEvent | undefined;
    let hand = false;
    let distance = 0;
    let sampleTime = 0;
    let growth: Animation | undefined;

    function reset() {
      growth?.cancel();
      growth = undefined;
      previous = undefined;
      distance = 0;
    }

    function move(event: PointerEvent) {
      if (event.pointerType !== 'mouse' || reducedMotion.matches) return;
      if (!(event.target instanceof Element)) return;
      const cursor = getComputedStyle(event.target).cursor;
      const nextHand = cursor === 'pointer' ||
        (cursor === 'auto' && !!event.target.closest('a[href]'));

      if (!previous) sampleTime = event.timeStamp;
      else {
        distance += Math.hypot(event.clientX - previous.clientX, event.clientY - previous.clientY);
        const elapsed = Math.min(80, event.timeStamp - sampleTime);
        const fast = distance > Math.max(7, elapsed * 0.16);
        if (fast || hand !== nextHand) {
          const amount = growth?.effect?.getComputedTiming().progress ?? 0;
          if (amount > 0.04) {
            scatterSnow(previous.clientX - (hand ? 8 : 0), previous.clientY, 16, amount * 0.7);
            shapeSnow(cap);
          }
          if (growth) {
            growth.currentTime = 0;
            growth.play();
          }
        }
        if (elapsed >= 45 || fast || hand !== nextHand) {
          sampleTime = event.timeStamp;
          distance = 0;
        }
      }

      hand = nextHand;
      previous = event;
      cap.classList.toggle('on-hand', hand);
      cap.style.translate = `${event.clientX - (hand ? 8 : 1)}px ${event.clientY - 11}px`;
      if (!growth) {
        shapeSnow(cap);
        growth = cap.animate([
          { scale: '0.35 0.1', opacity: 0 },
          { scale: '0.45 0.2', opacity: 1, offset: 0.04 },
          { scale: '1 1', opacity: 1 },
        ], { duration: 8000, delay: 120, fill: 'both' });
      }
    }

    document.addEventListener('pointermove', move);
    document.addEventListener('pointerover', move);
    document.documentElement.addEventListener('pointerleave', reset);
    window.addEventListener('blur', reset);
    reducedMotion.addEventListener('change', reset);
    return () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerover', move);
      document.documentElement.removeEventListener('pointerleave', reset);
      window.removeEventListener('blur', reset);
      reducedMotion.removeEventListener('change', reset);
      reset();
    };
  }, []);

  return <span ref={ref} className="cursor-snow" aria-hidden="true" />;
}

export function Snowfall() {
  return (
    <div className="snowfall" aria-hidden="true">
      {Array.from({ length: 64 }, (_, i) => (
        <span key={i} style={{
          left: `${(i * 61.803) % 100}%`,
          animationDuration: `${14 + (i * 7) % 13}s`,
          animationDelay: `-${(i * 11.37) % 29}s`,
        }} />
      ))}
    </div>
  );
}

export function shakeOffSnow(event: MouseEvent<HTMLElement>) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (!(event.target instanceof Element)) return;
  const control = event.target.closest<HTMLElement>('button, a');
  if (!control) return;

  const cap = getComputedStyle(control, '::after');
  if (cap.content === 'none') return;
  const amount = parseFloat(cap.opacity);
  if (amount < 0.1) return;
  const rect = control.getBoundingClientRect();
  const width = parseFloat(cap.width);
  const startX = rect.left + parseFloat(cap.left);

  shapeSnow(control);
  control.animate([
    { transform: 'scaleY(0)', opacity: 0, offset: 0 },
    { transform: 'scaleY(0)', opacity: 0, offset: 0.18 },
    { transform: 'scaleY(1)', opacity: 1 },
  ], { pseudoElement: '::after', duration: 6500, easing: 'ease-in-out' });

  scatterSnow(startX, rect.top, width, amount);
}

function scatterSnow(startX: number, top: number, width: number, amount: number) {
  for (let i = 0; i < 20 * amount; i++) {
    const piece = document.createElement('span');
    piece.className = 'snow-piece';
    const position = Math.random();
    const size = 2 + Math.random() * 5;
    piece.style.left = `${startX + position * width}px`;
    piece.style.top = `${top - size}px`;
    piece.style.width = piece.style.height = `${size}px`;
    document.body.append(piece);

    const velocityX = (position - 0.5) * 130 + Math.random() * 50 - 25;
    const velocityY = Math.random() * 120;
    const seconds = 0.65 + Math.random() * 0.45;
    const frames = Array.from({ length: 16 }, (_, step) => {
      const progress = step / 15;
      const time = seconds * progress;
      const y = 380 * time * time - velocityY * time;
      return {
        transform: `translate(${velocityX * time}px, ${y}px) rotate(${time * 360}deg)`,
        opacity: Math.min(1, (1 - progress) * 2),
      };
    });
    const fall = piece.animate(frames, seconds * 1000);
    fall.onfinish = fall.oncancel = () => piece.remove();
  }
}
