import { describe, expect, it } from 'vitest';
import { previewSeason, seasonAt } from './season';

const at = (iso: string) => seasonAt(new Date(iso));

describe('the season, by the calendar date in Oslo', () => {
  it.each([
    ['2026-12-13T12:00:00Z', 'winter'],
    ['2027-01-15T12:00:00Z', 'winter'],
    ['2027-02-15T12:00:00Z', 'winter'],
    ['2027-03-15T12:00:00Z', 'spring'],
    ['2027-04-15T12:00:00Z', 'spring'],
    ['2027-05-15T12:00:00Z', 'spring'],
    ['2027-06-15T12:00:00Z', 'summer'],
    ['2027-07-15T12:00:00Z', 'summer'],
    ['2027-08-15T12:00:00Z', 'summer'],
    ['2027-09-15T12:00:00Z', 'autumn'],
    ['2027-10-15T12:00:00Z', 'autumn'],
    ['2027-11-15T12:00:00Z', 'autumn'],
  ])('%s is %s', (instant, season) => {
    expect(at(instant)).toBe(season);
  });

  // Oslo is an hour ahead of UTC in winter and two in summer: each season starts at Oslo's midnight.
  it.each([
    ['autumn to winter', '2026-11-30T22:59:59Z', 'autumn', '2026-11-30T23:00:00Z', 'winter'],
    ['winter to spring', '2027-02-28T22:59:59Z', 'winter', '2027-02-28T23:00:00Z', 'spring'],
    ['spring to summer', '2027-05-31T21:59:59Z', 'spring', '2027-05-31T22:00:00Z', 'summer'],
    ['summer to autumn', '2027-08-31T21:59:59Z', 'summer', '2027-08-31T22:00:00Z', 'autumn'],
  ])('%s at midnight in Oslo, not in UTC', (_change, before, was, after, is) => {
    expect(at(before)).toBe(was);
    expect(at(after)).toBe(is);
  });

  it('stays winter across the new year', () => {
    expect(at('2026-12-31T22:59:59Z')).toBe('winter');
    expect(at('2026-12-31T23:00:00Z')).toBe('winter'); // 1 January in Oslo
    expect(at('2027-01-01T00:00:00Z')).toBe('winter');
  });

  it('29 February is winter; spring starts the day after', () => {
    expect(at('2028-02-29T12:00:00Z')).toBe('winter');
    expect(at('2028-02-29T22:59:59Z')).toBe('winter');
    expect(at('2028-02-29T23:00:00Z')).toBe('spring');
  });

  it('is the same wherever the browser is: only the instant counts', () => {
    // 1 December, 08:00 in Sydney, is still 30 November in Oslo.
    expect(at('2026-12-01T08:00:00+11:00')).toBe('autumn');
    // 30 November, 20:00 in Los Angeles, is already 1 December in Oslo.
    expect(at('2026-11-30T20:00:00-08:00')).toBe('winter');
  });
});

describe('a season asked for in the address', () => {
  it('is one of the four, or nothing', () => {
    expect(previewSeason('?season=winter')).toBe('winter');
    expect(previewSeason('?season=spring')).toBe('spring');
    expect(previewSeason('?season=summer')).toBe('summer');
    expect(previewSeason('?season=autumn')).toBe('autumn');
    expect(previewSeason('')).toBeNull();
    expect(previewSeason('?season=')).toBeNull();
    expect(previewSeason('?season=Winter')).toBeNull();
    expect(previewSeason('?season=monsoon')).toBeNull();
    expect(previewSeason('?other=winter')).toBeNull();
  });
});
