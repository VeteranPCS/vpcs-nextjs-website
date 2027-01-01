import { nextUnviewedAt } from './clock';

// Synthetic single-referral projection. It cannot grant, revoke or disclose access.
export type ReminderState = Readonly<{
  kind: 'unviewed' | 'progress';
  revision: number;
  dueAt: string | null;
  count: number;
  suspended: boolean;
  nextContact: string | null;
}>;
export type ReminderObservation = Readonly<{
  at: string;
  currentRevision: number;
  role: 'agent' | 'lender';
  assignmentEligible: boolean;
  confirmed: boolean;
  viewed: boolean;
  held: boolean;
  closed: boolean;
  superseded: boolean;
  adminCleared: boolean;
  handoff: 'proposed' | 'failed' | 'confirmed';
}>;
type Result = Readonly<{
  action: 'hold' | ReminderState['kind'];
  state: ReminderState;
  escalation: null | 'regional-admin-and-shared-inbox' | 'progress-review';
}>;

const days = {
  Attempted: 3, 'Tracking <1': 7, 'Tracking 1-2': 7, 'Tracking 3-6': 14,
  'Tracking 6+': 30, 'Under Contract': 7,
} as const;
export type ProgressReason = keyof typeof days | 'Closing' | 'No timeline';
const pacificHour = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', hour: '2-digit', hourCycle: 'h23',
});
const easternDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});

function addDays(date: string, interval: number): string {
  const day = new Date(date + 'T00:00:00.000Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || day.toISOString().slice(0, 10) !== date) {
    throw new RangeError('Invalid business date');
  }
  day.setUTCDate(day.getUTCDate() + interval);
  return day.toISOString().slice(0, 10);
}

export function defaultProgressDate(businessDate: string, reason: ProgressReason): string | null {
  if (reason === 'Closing') return null;
  return Object.hasOwn(days, reason) ? addDays(businessDate, days[reason as keyof typeof days]) : 'hold';
}

/** Apply only an already verified, explicit progress update. Suspension is sticky. */
export function applyProgressUpdate(state: ReminderState, selectedDate: string, acceptedRevision: number): ReminderState {
  if (state.kind !== 'progress') throw new RangeError('View Lead first');
  if (!Number.isSafeInteger(state.revision) || state.revision < 1 ||
      !Number.isSafeInteger(acceptedRevision) || acceptedRevision !== state.revision + 1) {
    throw new RangeError('Expected the accepted progress revision');
  }
  return Object.freeze({ ...state, revision: acceptedRevision, dueAt: null, count: 0, nextContact: addDays(selectedDate, 0) });
}

function instant(value: string | null): number {
  if (!value) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

/** At most one simulated handoff. Proposals never advance the count or clock. */
export function simulateReminder(state: ReminderState, observation: ReminderObservation): Result {
  const result = (action: Result['action'], next = state, escalation: Result['escalation'] = null): Result =>
    Object.freeze({ action, state: Object.freeze({ ...next }), escalation });
  const { kind, revision, count, dueAt, nextContact } = state;
  const unviewed = kind === 'unviewed';
  const { at, handoff } = observation;
  const now = instant(at);
  const due = instant(dueAt);
  if ((!unviewed && kind !== 'progress') || observation.confirmed !== true ||
      !Number.isSafeInteger(revision) || revision < 1 || revision !== observation.currentRevision ||
      observation.role !== 'agent' || observation.assignmentEligible !== true ||
      observation.viewed !== !unviewed || state.suspended !== false || observation.held !== false ||
      observation.closed !== false || observation.superseded !== false || observation.adminCleared !== false ||
      !Number.isInteger(count) || count < 0 || count >= (unviewed ? 4 : 5) || !(now >= due)) {
    return result('hold');
  }
  if (unviewed) {
    const hour = Number(pacificHour.format(now));
    if (nextContact !== null || hour < 9 || hour >= 17) return result('hold');
  } else if (nextContact !== null ? easternDate.format(due) !== nextContact : count > 0) {
    return result('hold');
  }
  if (handoff === 'proposed') return result(kind);
  if (handoff !== 'confirmed') return result('hold');

  const sent = count + 1;
  if (unviewed) {
    return result(kind, { ...state, count: sent, dueAt: nextUnviewedAt(at, sent) },
      sent === 4 ? 'regional-admin-and-shared-inbox' : null);
  }
  // Daily requests advance the business date only. Later times require separate evidence.
  const suspended = sent === 5;
  return result(kind, { ...state, count: sent, dueAt: null, suspended,
    nextContact: suspended ? nextContact : addDays(easternDate.format(now), 1) },
  suspended ? 'progress-review' : null);
}
