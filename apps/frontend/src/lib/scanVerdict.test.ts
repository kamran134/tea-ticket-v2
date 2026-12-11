import { describe, expect, it } from 'vitest';
import type { TicketStatus } from '../types';
import { guestState, scanVerdict } from './scanVerdict';

const guest = (status: TicketStatus, checkedIn = false) => ({ status, checkedIn });

describe('scanVerdict', () => {
  it('admits while a confirmed guest has not passed yet', () => {
    expect(scanVerdict([guest('CONFIRMED', true), guest('CONFIRMED')]).kind).toBe('admit');
  });

  it('reports everyone passed when the rest of the group was refunded', () => {
    expect(scanVerdict([guest('CONFIRMED', true), guest('REFUNDED')]).kind).toBe('all-passed');
  });

  it('reports a refund when every guest was refunded', () => {
    expect(scanVerdict([guest('REFUNDED'), guest('REFUNDED')]).kind).toBe('refunded');
  });

  it('reports an unconfirmed ticket', () => {
    expect(scanVerdict([guest('BOOKED')]).kind).toBe('unconfirmed');
    expect(scanVerdict([guest('PENDING'), guest('REFUNDED')]).kind).toBe('unconfirmed');
  });

  it('reports rejected or expired tickets as invalid', () => {
    expect(scanVerdict([guest('REJECTED'), guest('EXPIRED')]).kind).toBe('invalid');
  });
});

describe('guestState', () => {
  it('puts a passed guest before the ticket status', () => {
    expect(guestState(guest('CONFIRMED', true))).toBe('passed');
    expect(guestState(guest('REFUNDED'))).toBe('refunded');
  });
});
