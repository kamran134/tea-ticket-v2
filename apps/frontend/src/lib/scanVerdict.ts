import type { PublicTicket } from '../types';

export type GuestState = 'passed' | 'waiting' | 'refunded' | 'unconfirmed' | 'rejected' | 'expired';

export function guestState(guest: Pick<PublicTicket, 'checkedIn' | 'status'>): GuestState {
  if (guest.checkedIn) return 'passed';
  switch (guest.status) {
    case 'CONFIRMED': return 'waiting';
    case 'REFUNDED': return 'refunded';
    case 'BOOKED':
    case 'PENDING': return 'unconfirmed';
    case 'REJECTED': return 'rejected';
    default: return 'expired';
  }
}

/**
 * What the door should do with a scanned checkout. Only confirmed guests may enter, so
 * "everyone is in" is judged by them alone: a refunded or unpaid guest in the group must
 * not turn a fully used ticket into "not confirmed".
 */
export type ScanVerdict =
  | { kind: 'admit' }
  | { kind: 'all-passed' }
  | { kind: 'refunded' }
  | { kind: 'unconfirmed' }
  | { kind: 'invalid' };

export function scanVerdict(roster: Pick<PublicTicket, 'checkedIn' | 'status'>[]): ScanVerdict {
  const states = roster.map(guestState);
  if (states.includes('waiting')) return { kind: 'admit' };
  if (states.includes('passed')) return { kind: 'all-passed' };
  if (states.every(s => s === 'refunded')) return { kind: 'refunded' };
  if (states.includes('unconfirmed')) return { kind: 'unconfirmed' };
  return { kind: 'invalid' };
}
