import { describe, expect, it } from 'vitest';
import { eventTiming, nearestVenueId } from './eventTiming';

const now = Date.parse('2026-12-23T12:00:00Z');
const past = '2026-12-22T12:00:00Z';
const future = '2026-12-24T12:00:00Z';

describe('event timing', () => {
  it('keeps unpublished drafts editable even after the scheduled date', () => {
    for (const date of [null, past, future]) {
      expect(eventTiming({ date, active: false, draft: true }, now)).toBe('draft');
    }
  });

  it('hides an event exactly two hours after it starts', () => {
    const venue = { date: past, active: true };
    const end = Date.parse(past) + 7_200_000;
    expect(eventTiming(venue, end - 1)).toBe('active');
    expect(eventTiming(venue, end)).toBe('past');
  });

  it('prioritizes the date for past events and the publication status for future events', () => {
    expect(eventTiming({ date: past, active: true }, now)).toBe('past');
    expect(eventTiming({ date: past, active: false }, now)).toBe('past');
    expect(eventTiming({ date: future, active: true }, now)).toBe('active');
    expect(eventTiming({ date: future, active: false }, now)).toBe('upcoming');
    expect(eventTiming({ date: null, active: false }, now)).toBe('upcoming');
  });

  it('selects the next dated event, or the latest past event if none is upcoming', () => {
    const venues = [
      { id: 'soon', date: null },
      { id: 'later', date: '2026-12-25T12:00:00Z' },
      { id: 'past', date: past },
      { id: 'next', date: future },
    ];
    expect(nearestVenueId(venues, now)).toBe('next');
    expect(nearestVenueId(venues, Date.parse('2026-12-26T12:00:00Z'))).toBe('later');
    expect(nearestVenueId([{ id: 'soon', date: null }], now)).toBe('');
  });
});
