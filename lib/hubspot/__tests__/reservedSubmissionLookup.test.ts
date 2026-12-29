import { expect, it, vi } from 'vitest';
import { lookupReservedSubmission } from '../reservedSubmissionLookup';

vi.mock('server-only', () => ({}));

function fixture() {
    const target = { environment: 'dev-test' as const, account: 'sample', form: 'sample-form', revision: 'r1' };
    const requestId = 'request-one';
    const field = 'synthetic_join';
    const reference = '1234567890abcdef1234567890abcdef';
    const scope = { target, requestId, field, fromMs: 1000, throughMs: 2000, maxPages: 2 };
    const retained = { source: 'independent-server' as const, status: 'reserved' as const,
        requestId, field, reference, target: { ...target }, reservedAtMs: 1000, expiresAtMs: 2000 };
    const row = { conversionId: 'conversion-two', submittedAt: 1500, pageUrl: reference, values: [
        { name: 'email', value: 'sample@example.test' }, { name: field, value: reference },
    ] };
    const first = { target: { ...target }, after: null, body: {
        results: [{ ...structuredClone(row), conversionId: 'conversion-one', values: [{ name: 'attempt_id', value: reference }] }],
        paging: { next: { after: 'second', link: 'ignored' } },
    } };
    const last = { target: { ...target }, after: 'second', body: { results: [row] } };
    const readPage = vi.fn(async (after: string | null) => after === null ? first : last);
    const source = { isolated: true as const, boundTarget: { ...target }, readPage,
        coverage: { coverage: 'complete' as const, target: { ...target }, fromMs: 1000, throughMs: 2000 } };
    const run = () => lookupReservedSubmission(scope, retained, source);
    return { scope, retained, first, last, row, source, readPage, run };
}

it('finds only a candidate pair after browser closure with no known conversion or callback', async () => {
    const f = fixture();
    const saved = JSON.stringify(f.retained);
    const pair = await lookupReservedSubmission(f.scope, JSON.parse(saved), f.source);
    expect(pair).toStrictEqual({ requestId: 'request-one', conversionId: 'conversion-two' });
    expect(Reflect.ownKeys(Object(pair))).toEqual(['requestId', 'conversionId']);
    expect(Object.isFrozen(pair)).toBe(true);
    expect(f.readPage.mock.calls).toEqual([[null], ['second']]);
});

it.each(['missing', 'altered', 'case', 'different-field', 'duplicate-field', 'duplicate-reference',
    'duplicate-conversion', 'before', 'after', 'wrong-target', 'revision', 'cursor', 'loop', 'truncated', 'extra'])(
    'holds %s evidence across the full page set', async fault => {
        const f = fixture();
        const hint = f.row.values[1]!;
        const earlier = f.first.body.results[0]!;
        if (fault === 'missing') f.row.values.pop();
        if (fault === 'altered') hint.value = 'a'.repeat(32);
        if (fault === 'case') hint.value = hint.value.toUpperCase();
        if (fault === 'different-field') hint.name = 'submission_attempt_id';
        if (fault === 'duplicate-field') f.row.values.push({ ...hint, value: 'b'.repeat(32) });
        if (fault === 'duplicate-reference') earlier.values = [{ ...hint }];
        if (fault === 'duplicate-conversion') earlier.conversionId = f.row.conversionId;
        if (fault === 'before') f.row.submittedAt = 999;
        if (fault === 'after') f.row.submittedAt = 2001;
        if (fault === 'wrong-target') f.last.target.account = 'other';
        if (fault === 'revision') f.last.target.revision = 'other';
        if (fault === 'cursor') f.last.after = 'other';
        if (fault === 'loop') Object.assign(f.last.body, { paging: f.first.body.paging });
        if (fault === 'truncated') {
            earlier.values = [{ ...hint }];
            f.scope.maxPages = 1;
        }
        if (fault === 'extra') Object.assign(f.row, { accepted: true });
        expect(await f.run()).toBe('hold');
    });

it.each(['partial', 'wrong-window', 'expired', 'used', 'request', 'form', 'field', 'absent', 'telemetry',
    'client', 'conversion', 'production', 'unbound', 'empty'])('holds %s before lookup', async fault => {
    const f = fixture();
    if (fault === 'partial') Object.assign(f.source.coverage, { coverage: 'partial' });
    if (fault === 'wrong-window') f.source.coverage.throughMs--;
    if (fault === 'expired') f.retained.expiresAtMs--;
    if (fault === 'used') Object.assign(f.retained, { status: 'spent' });
    if (fault === 'request') f.retained.requestId = 'other';
    if (fault === 'form') f.retained.target.form = 'other';
    if (fault === 'field') f.retained.field = 'synthetic_other';
    if (fault === 'absent') Reflect.deleteProperty(f.scope, 'field');
    if (fault === 'telemetry') f.scope.field = f.retained.field = 'attempt_id';
    if (fault === 'client') Object.assign(f.retained, { source: 'browser' });
    if (fault === 'conversion') Object.assign(f.scope, { conversionId: f.row.conversionId });
    if (fault === 'production') Object.assign(f.scope.target, { environment: 'production' });
    if (fault === 'unbound') f.source.boundTarget.account = 'other';
    if (fault === 'empty') f.retained.reference = '';
    expect(await f.run()).toBe('hold');
    expect(f.readPage).not.toHaveBeenCalled();
});

it.each(['exception', 'earlier-page', 'scope', 'reservation', 'sensitive-id'])(
    'returns a private hold on %s', async fault => {
        const f = fixture();
        f.readPage.mockResolvedValueOnce(f.first).mockImplementationOnce(async () => {
            if (fault === 'exception') throw new Error('sample@example.test');
            if (fault === 'earlier-page') f.first.body.results[0]!.values = f.row.values;
            if (fault === 'scope') f.scope.throughMs--;
            if (fault === 'reservation') f.retained.reference = 'b'.repeat(32);
            if (fault === 'sensitive-id') f.row.conversionId = 'sample@example.test';
            return f.last;
        });
        expect(await f.run()).toBe('hold');
    });
