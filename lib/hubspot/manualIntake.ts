import 'server-only';
import { z } from 'zod';
import { planAgentForm, type AgentFormEnvelope, type AgentFormCurrent, type AgentFormEvidence } from './agentForm';

const receiptSchema = z.strictObject({
    verified: z.literal(true),
    requestId: z.string(),
    receivedAt: z.iso.datetime({ offset: true }),
});
const calendarSchema = z.strictObject({
    verified: z.literal(true),
    from: z.iso.date(),
    through: z.iso.date(),
    holidays: z.array(z.iso.date()),
});
export type ManualReceipt = z.input<typeof receiptSchema>;
export type CompanyCalendar = z.input<typeof calendarSchema>;

const timeZone = 'America/New_York';
const easternDate = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
});
const easternHour = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' });

export function manualDeadline(requestId: string, receipt: ManualReceipt | null, calendar: unknown) {
    const original = receiptSchema.safeParse(receipt);
    const coverage = calendarSchema.safeParse(calendar);
    if (!original.success || original.data.requestId !== requestId || !coverage.success) return null;

    const instant = Date.parse(original.data.receivedAt);
    if (!Number.isFinite(instant)) return null;
    const { from, through, holidays } = coverage.data;
    const { year, month, day } = Object.fromEntries(
        easternDate.formatToParts(instant).map(part => [part.type, part.value]),
    );
    const received = `${year}-${month}-${day}`;
    if (received < from || received >= through) return null;

    // Use UTC only for date arithmetic. Never add 24 hours to the receipt instant.
    const candidate = new Date(received + 'T17:00:00Z');
    const end = Date.parse(through + 'T17:00:00Z');
    const closed = new Set(holidays);
    while (candidate.getTime() < end) {
        candidate.setUTCDate(candidate.getUTCDate() + 1);
        const weekday = candidate.getUTCDay();
        if (weekday === 0 || weekday === 6 || closed.has(candidate.toISOString().slice(0, 10))) continue;
        // At 17:00 UTC the Eastern offset is already settled for that afternoon.
        const offsetHours = Number(easternHour.format(candidate)) - candidate.getUTCHours();
        candidate.setUTCHours(17 - offsetHours);
        return candidate.toISOString();
    }
    return null;
}

/** The server supplies the original receipt and inclusive Eastern calendar coverage.
 * A null dueAt preserves manual ownership when the deadline cannot be established.
 */
export function planManualIntake(
    entries: unknown,
    envelope: AgentFormEnvelope,
    current: AgentFormCurrent | null,
    evidence: AgentFormEvidence,
    receipt: ManualReceipt | null,
    calendar: CompanyCalendar | null,
    profile?: Parameters<typeof planAgentForm>[4],
) {
    const result = planAgentForm(entries, envelope, current, evidence, profile, 'ineligible');
    const unassigned = result.kind === 'plan' && result.attempt === 1 && evidence.outcome === 'new' &&
        result.referral.route === 'intake' && result.referral.agent === null;
    if (result.kind !== 'manual' && !unassigned) return result;
    return { ...result, dueAt: manualDeadline(result.binding.requestId, receipt, calendar) } as const;
}
