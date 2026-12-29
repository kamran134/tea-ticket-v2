import type { Furniture, Seat } from '../types';

export function chairGroup(seats: Seat[], seat: Seat, config?: Furniture, whole = false) {
  if (whole) return seats;
  const groups = config?.groups;
  if (!groups) return [seat];
  return seats.filter(s => groups[s.posInSection] === groups[seat.posInSection]);
}
