import { describe, expect, it } from 'vitest';
import { applyProgressUpdate, defaultProgressDate, simulateReminder,
  type ReminderObservation, type ReminderState } from '../reminders';

const start: ReminderState = Object.freeze({
  kind: 'unviewed', revision: 1, dueAt: '2027-01-04T21:15:00.000Z',
  count: 0, suspended: false, nextContact: null,
});
const seen: ReminderObservation = Object.freeze({
  at: start.dueAt!, currentRevision: 1, role: 'agent', assignmentEligible: true, confirmed: true,
  viewed: false, held: false, closed: false, superseded: false, adminCleared: false, handoff: 'confirmed',
});
const progress: ReminderState = { ...start, kind: 'progress', dueAt: '2027-01-05T15:00:00.000Z' };
const viewed: ReminderObservation = { ...seen, at: progress.dueAt!, viewed: true };

describe('one observed event per transition', () => {
  it.each([
    { currentRevision: 2 }, { role: 'lender' as const }, { assignmentEligible: false },
    { confirmed: false }, { held: true }, { closed: true }, { superseded: true },
    { adminCleared: true }, { handoff: 'failed' as const }, { at: 'invalid' },
  ])('holds both streams for %j', change => {
    for (const [state, event] of [[start, seen], [progress, viewed]] as const) {
      expect(simulateReminder(state, { ...event, ...change })).toEqual({ action: 'hold', state, escalation: null });
    }
  });

  it('does not count a proposed handoff or mutate the input', () => {
    for (const [state, event] of [[start, seen], [progress, viewed]] as const) {
      const result = simulateReminder(state, { ...event, handoff: 'proposed' });
      expect(result).toEqual({ action: state.kind, state, escalation: null });
      expect(Object.isFrozen(result) && Object.isFrozen(result.state)).toBe(true);
      expect(Object.isFrozen(progress)).toBe(false);
    }
  });

  it('rejects a stale stream, a suspended stream, a missing clock and an early event', () => {
    expect(simulateReminder(start, viewed).action).toBe('hold');
    expect(simulateReminder(progress, seen).action).toBe('hold');
    for (const [state, event] of [[start, seen], [progress, viewed]] as const) {
      for (const patch of [{ suspended: true }, { dueAt: null }, { count: -1 }, { count: 0.5 }]) {
        expect(simulateReminder({ ...state, ...patch }, event).action).toBe('hold');
      }
      const at = new Date(Date.parse(event.at) - 1).toISOString();
      expect(simulateReminder(state, { ...event, at }).action).toBe('hold');
    }
  });

  it('counts an overdue handoff once, then waits a working hour from the handoff', () => {
    const late = { ...seen, at: '2027-01-05T00:30:00.000Z' }; // 16:30 Pacific
    const { state } = simulateReminder(start, late);
    expect(state).toEqual({ ...start, count: 1, dueAt: '2027-01-05T17:30:00.000Z' });
    expect(simulateReminder(state, late).action).toBe('hold');
    expect(simulateReminder(start, { ...late, at: '2027-01-05T01:00:00.000Z' }).action).toBe('hold');
    expect(simulateReminder(start, { ...late, at: '2027-01-05T17:00:00.000Z' }).action).toBe('unviewed');
  });

  it('escalates the fourth unanswered handoff without suspending access', () => {
    let state = start;
    for (let count = 1; count <= 4; count++) {
      const result = simulateReminder(state, { ...seen, at: state.dueAt! });
      expect(result.escalation).toBe(count === 4 ? 'regional-admin-and-shared-inbox' : null);
      expect(result.state.count).toBe(count);
      state = result.state;
    }
    expect(state).toMatchObject({ suspended: false, dueAt: null });
    expect(simulateReminder({ ...state, dueAt: start.dueAt }, seen).action).toBe('hold');
  });

  it('requires an observed time per day and suspends on the fifth unanswered progress request', () => {
    let state = progress;
    for (const day of ['05', '06', '07', '08', '09']) {
      const at = `2027-01-${day}T15:00:00.000Z`;
      const result = simulateReminder({ ...state, dueAt: at }, { ...viewed, at });
      expect(result.state.count).toBe(state.count + 1);
      expect(result.state.dueAt).toBeNull();
      expect(result.escalation).toBe(day === '09' ? 'progress-review' : null);
      state = result.state;
      expect(simulateReminder(state, { ...viewed, at }).action).toBe('hold');
      if (!state.suspended) {
        expect(state.nextContact).toBe(`2027-01-0${Number(day) + 1}`);
        expect(simulateReminder({ ...state, dueAt: at }, { ...viewed, at }).action).toBe('hold');
      }
    }
    expect(state.suspended).toBe(true);
    const updated = applyProgressUpdate(state, '2027-01-20', 2);
    expect(updated).toMatchObject({ suspended: true, nextContact: '2027-01-20' });
    const later = '2027-01-20T15:00:00.000Z';
    expect(simulateReminder({ ...updated, dueAt: later }, { ...viewed, at: later, currentRevision: 2 }).action).toBe('hold');
  });

  it('an explicit date replaces the first check, with no inferred time or stale count', () => {
    const next = applyProgressUpdate(progress, '2027-02-10', 2);
    expect(next).toEqual({ ...progress, revision: 2, dueAt: null, count: 0, nextContact: '2027-02-10' });
    const current = { ...viewed, currentRevision: 2, at: '2027-02-10T15:00:00.000Z' };
    expect(simulateReminder(next, current).action).toBe('hold');
    expect(simulateReminder({ ...next, dueAt: current.at }, current).action).toBe('progress');
    expect(simulateReminder({ ...next, dueAt: current.at }, { ...current, currentRevision: 1 }).action).toBe('hold');
    expect(() => applyProgressUpdate(progress, '2027-02-10', 1)).toThrow();
    expect(() => applyProgressUpdate(progress, '2027-02-10', 3)).toThrow();
    expect(simulateReminder({ ...next, dueAt: progress.dueAt }, viewed).action).toBe('hold');
    expect(() => applyProgressUpdate(progress, '2027-02-29', 2)).toThrow();
    expect(() => applyProgressUpdate(start, '2027-02-10', 2)).toThrow();
  });
});

describe('calendar defaults', () => {
  it.each([
    ['Attempted', '2028-02-29'], ['Tracking <1', '2028-03-04'], ['Tracking 1-2', '2028-03-04'],
    ['Tracking 3-6', '2028-03-11'], ['Tracking 6+', '2028-03-27'], ['Under Contract', '2028-03-04'],
    ['Closing', null], ['No timeline', 'hold'],
  ] as const)('applies %s only to the supplied business date', (reason, expected) => {
    expect(defaultProgressDate('2028-02-26', reason)).toBe(expected);
  });
});
