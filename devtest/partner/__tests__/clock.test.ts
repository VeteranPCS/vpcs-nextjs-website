import { describe, expect, it } from 'vitest';
import { firstProgressAt, nextUnviewedAt } from '../clock';

describe('progress after intentional View Lead', () => {
  it.each([
    ['2026-03-08T04:59:59.999Z', '2026-03-08T14:00:00.000Z'], // Saturday night to spring Sunday
    ['2026-03-08T05:00:00.000Z', '2026-03-09T14:00:00.000Z'], // Eastern midnight
    ['2026-10-31T23:30:00-04:00', '2026-11-01T15:00:00.000Z'],
    ['2026-11-01T01:30:00-04:00', '2026-11-02T15:00:00.000Z'],
    ['2026-11-01T01:30:00-05:00', '2026-11-02T15:00:00.000Z'],
    ['2026-12-31T20:00:00.000Z', '2027-01-01T15:00:00.000Z'],
  ])('uses the next Eastern calendar day after %s', (at, due) => {
    expect(firstProgressAt(at)).toBe(due);
  });
});

describe('unviewed after confirmed handoff', () => {
  it.each([
    ['2026-11-28T16:59:59.999Z', '2026-11-28T18:00:00.000Z'],
    ['2026-11-28T17:00:00.000Z', '2026-11-28T18:00:00.000Z'],
    ['2026-11-28T23:59:59.999Z', '2026-11-29T00:59:59.999Z'],
    ['2026-11-29T00:00:00.000Z', '2026-11-29T17:00:00.000Z'], // exactly close rolls to next open
    ['2026-11-29T00:59:30.125Z', '2026-11-29T17:59:30.125Z'],
    ['2026-11-29T01:00:00.000Z', '2026-11-29T18:00:00.000Z'],
    ['2026-11-29T03:00:00.000Z', '2026-11-29T18:00:00.000Z'],
    ['2026-03-08T00:30:00.000Z', '2026-03-08T16:30:00.000Z'],
    ['2026-10-31T23:30:00.000Z', '2026-11-01T17:30:00.000Z'],
    ['2026-12-25T18:05:00.000Z', '2026-12-25T19:05:00.000Z'],
  ])('adds one Pacific working hour after %s', (at, due) => {
    for (const count of [0, 1, 2, 3]) expect(nextUnviewedAt(at, count)).toBe(due);
  });

  it('stops after four completed reminders', () => {
    expect(nextUnviewedAt('2026-11-28T17:00:00.000Z', 4)).toBeNull();
  });

  it.each([-1, 0.5, 5, NaN, Infinity])('rejects invalid count %s', count => {
    expect(() => nextUnviewedAt('2026-12-25T18:05:00Z', count)).toThrow();
  });
});

it.each(['', '2026-02-30T18:00:00Z', '2026-03-08', '2026-03-08T02:30:00',
  '2026-01-01T24:01:00Z', '2026-01-01T18:01:00.0001Z'])('rejects invalid or ambiguous input %s', at => {
  expect(() => firstProgressAt(at)).toThrow();
  expect(() => nextUnviewedAt(at, 4)).toThrow();
});
