import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface Props {
  text: string;
  x: number;
  y: number;
  bottom: number;
}

export function SeatTooltip({ text, x, y, bottom }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const place = () => {
      const { width, height } = element.getBoundingClientRect();
      const left = Math.max(8, Math.min(x - width / 2, window.innerWidth - width - 8));
      const above = y - height - 10;
      const top = above >= 8 ? above : Math.min(bottom + 10, window.innerHeight - height - 8);
      setPosition({ left, top: Math.max(8, top) });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [text, x, y, bottom]);

  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      className="seat-floating-tooltip"
      style={position}
    >
      {text}
      <span aria-hidden="true" className="absolute w-2.5 h-2.5 rotate-45"
        style={{
          left: x - position.left - 6,
          background: 'inherit',
          borderColor: 'inherit',
          ...(position.top < y ? { bottom: -5, borderBottomWidth: 1, borderRightWidth: 1 }
            : { top: -5, borderTopWidth: 1, borderLeftWidth: 1 }),
        }} />
    </div>,
    document.querySelector('dialog[data-gift-dialog][open]') ?? document.body,
  );
}
