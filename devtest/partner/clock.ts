import { z } from 'zod';

const hour = 3_600_000;
const instant = z.iso.datetime({ offset: true }).refine(s => !/\.\d{4}/.test(s));
const calendar = (timeZone: string) => new Intl.DateTimeFormat('en-US', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});
const eastern = calendar('America/New_York');
const pacific = calendar('America/Los_Angeles');

function parse(value: string) {
  const ms = Date.parse(instant.parse(value));
  if (!Number.isFinite(ms)) throw new RangeError('Invalid instant');
  return ms;
}

// At 17:00 UTC both zones are on the intended date and past any DST change.
// Evaluate the offset on the target date, including when clocks change overnight.
function localHour(zone: Intl.DateTimeFormat, ms: number, days: number, target: number) {
  const { year, month, day } = Object.fromEntries(
    zone.formatToParts(ms).map(part => [part.type, part.value]),
  );
  if (!year || !month || !day) throw new RangeError('Invalid calendar date');
  const date = new Date(`${year.padStart(4, '0')}-${month}-${day}T17:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  const local = zone.formatToParts(date).find(part => part.type === 'hour')!;
  return date.getTime() + (target - Number(local.value)) * hour;
}

/** First progress check after an intentional, independently accepted View Lead. */
export function firstProgressAt(viewedAt: string): string {
  return new Date(localHour(eastern, parse(viewedAt), 1, 10)).toISOString();
}

/** VpcsReferralHoursTest covers the half-open Pacific day, including weekends. */
export function nextUnviewedAt(lastHandoff: string, remindersAlreadySent: number): string | null {
  const at = parse(lastHandoff);
  if (!Number.isInteger(remindersAlreadySent) || remindersAlreadySent < 0 || remindersAlreadySent > 4) {
    throw new RangeError('Invalid reminder count');
  }
  if (remindersAlreadySent === 4) return null;
  const open = localHour(pacific, at, 0, 9);
  const close = open + 8 * hour;
  const due = Math.max(open, at) + hour;
  if (due < close) return new Date(due).toISOString();
  const remaining = at >= close ? hour : due - close;
  return new Date(localHour(pacific, at, 1, 9) + remaining).toISOString();
}
