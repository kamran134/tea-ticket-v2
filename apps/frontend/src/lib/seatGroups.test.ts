import { expect, it } from 'vitest';
import { chairGroup } from './seatGroups';
import { basketRows, pruneOccupiedSeats } from './cart';
import type { Furniture } from '../types';

const seats = Array.from({length:5}, (_,i) => ({
  id:String(i), zoneId:'z', row:0, sectionIndex:0, posInSection:i, number:i+1, occupied:false,
}));
const config: Furniture = {shape:'ROUND',turn:0,slots:[0,2,4,7,9],groups:[1,1,2,2,2]};

it('resolves fixed groups by chair position, including non-adjacent chairs', () => {
  expect(chairGroup(seats,seats[1],config)).toEqual(seats.slice(0,2));
  expect(chairGroup(seats,seats[2],config)).toEqual(seats.slice(2));
  expect(chairGroup(seats,seats[2],config,true)).toEqual(seats);
  expect(chairGroup(seats,seats[2])).toEqual([seats[2]]);
  expect(chairGroup(seats,seats[0],{...config,groups:[1,2,2,2,1]})).toEqual([seats[0],seats[4]]);
});
it('removes only the affected group when availability changes', () => {
  const cart = seats.map(s => ({seatId:s.id,key:s.id,zoneId:'z',zoneName:'A',price:10,quantity:1,bundle:chairGroup(seats,s,config)[0].id}));
  expect(basketRows(cart).map(r => r.quantity)).toEqual([2,3]);
  expect(cart).toHaveLength(5);
  expect(pruneOccupiedSeats(cart,['1'])).toEqual(cart.slice(2));
});
