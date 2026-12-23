import { expect, it } from 'vitest';
import { seatRows } from './seatRows';
import { toSeatDto } from './tableSeats';
import { placeFields } from './ticket-dto';

it('skips non-seated rows and keeps numbering across aisles and prices', () => {
  const labels = seatRows([
    ['stage', 'stage', 'stage'],
    ['a', 'empty', 'b'],
    ['table', 'blocked', 'empty'],
    ['b', 'b', 'b'],
  ], new Set(['a', 'b']));
  expect(labels[1]).toEqual([{ rowNumber: 1, numberInRow: 1 }, null, { rowNumber: 1, numberInRow: 2 }]);
  expect(labels[3][0]).toEqual({ rowNumber: 2, numberInRow: 1 });
});

it('shows the same number on the map and ticket while retaining the internal number', () => {
  const seat = { id: 'id', zoneId: 'z', tableId: null, number: 54, row: 7, sectionIndex: 0,
    posInSection: 4, rowNumber: 3, numberInRow: 5 };
  expect(toSeatDto(seat)).toMatchObject({ rowNumber: 3, number: 5 });
  expect(placeFields({ seat }).seatNumber).toBe(5);
  expect(placeFields({ seat: { ...seat, numberInRow: null } }).seatNumber).toBe(54);
});
