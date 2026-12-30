import { compareDevTestWebsiteAnswers } from '../devTestWebsiteAnswers';
import { sources } from '../websiteAgentFields';
import { expect, it, vi } from 'vitest';
import { buildAgentCardLink, resolveAgentCardLink } from '../agentCardLink';
import { prepareWebsiteAgentAnswers } from '../websiteAgentAnswers';

vi.mock('server-only', () => ({}));

const choice = { alias: 'aspen', state: 'CO', area: 'Boulder' };
const aspen = { alias: 'aspen', displayName: 'Sam Example', imageUrl: '/aspen.webp' };
const birch = { ...aspen, alias: 'birch', displayName: 'Jo Example' };
const cards = { directory: { CO: { Boulder: [birch, aspen], South: [aspen] } }, matchingAreas: [] };
const href = buildAgentCardLink(cards, choice);
const scope = { requestId: 'request-one', state: 'CO' } as const;
const identity = { environment: 'dev-test', account: 'sample', form: 'intro', revision: 'form-v1' } as const;
const region = { ...scope, environment: 'dev-test', account: 'sample', purpose: 'colorado-stand-in', region: 'BETH' } as const;
const regionalOwner = { ...region, ownerId: '42001' };
const transaction = { areaId: 'city-one', city: 'Boulder' };
const binding = { contact: 'agent-one', areaId: 'coverage-one' };
const directoryVersion = 'directory-one';
const originalSelection = JSON.stringify({ ...scope, verified: true, identity, assignmentRevision: 'assignment-one',
    directoryVersion, regionalOwner, transaction, binding });
const reviewed = JSON.stringify({ choice, originalSelection });
const current = { ...scope, verified: true, service: 'agent', directoryVersion,
    coverageAreaId: binding.areaId, assignment: { ...scope, agentId: binding.contact, revision: 'assignment-one', status: 'eligible' },
    area: { ...scope, ...transaction, verified: true }, ownerEvidence: { ...region, source: 'independent-server',
        coverage: 'complete', matches: [{ ownerId: '42001', active: true, assignable: true }] } } as const;
const form = { ...scope, verified: true, service: 'agent', observed: identity, bucket: 'chose_an_agent' } as const;
const directory = {
    snapshot: { targetVersion: directoryVersion, confirmAgentCard(link: string, confirmed: typeof choice) {
        return { ...aspen, ...resolveAgentCardLink(cards, link, confirmed) };
    } },
    resolverForCard: () => Object.defineProperty(() => binding, 'matchesTarget', {
        value: (env: string, account: string, version: string) =>
            env === identity.environment && account === identity.account && version === directoryVersion,
    }),
};
const retainedAttempt = 'aaaaaaaa-0000-4000-8000-000000000001';
const server = { directory, reviewed, form, current, retainedAttempt, evidence: { outcome: 'new' } } as const;

const full = {
    firstName: 'Alex', lastName: 'Example', email: 'alex@example.test', state: 'CO',
    currentBase: 'North / A', destinationBase: 'Elsewhere, WY', howDidYouHear: 'Other',
    tellusMore: 'Résumé night', additionalComments: 'First line\nSecond line', submission_attempt_id: retainedAttempt,
};

async function fixture(blank = false, phoneOnly = false, mobile = false, source = 'Other', details = full.tellusMore) {
    const website = { ...full, howDidYouHear: source, tellusMore: details, ...(blank && { howDidYouHear: '', tellusMore: '', additionalComments: '' }),
        ...(mobile && { phone: '+1 (303) 555-0100' }), ...(phoneOnly && { email: '', phone: '3035550100' }) };
    const args: Parameters<typeof prepareWebsiteAgentAnswers> = [href, choice, Object.entries(website), server];
    const candidate = await prepareWebsiteAgentAnswers(...args);
    if (typeof candidate === 'string') throw new Error();
    const { answers } = JSON.parse(candidate.retained);
    const action = { ...answers, submission_attempt_id: retainedAttempt };
    const requestId = scope.requestId;
    const submissionKey = 'conversion-one';
    const reference = '1234567890abcdef1234567890abcdef';
    const blanks = { mobilephone: 'omitted', vpcs_how_heard: 'empty', vpcs_how_heard_details: 'omitted',
        vpcs_additional_comments: 'empty' } as const;
    const pin = { requestId, submissionKey, target: identity, retained: candidate.retained, reference, blanks };
    const field = 'synthetic_join';
    const profile = { source: 'independent-server', coverage: 'complete', target: identity, requestId, originalSelection,
        fields: ['firstname', 'lastname', 'email', 'vpcs_current_base', 'vpcs_destination_state',
            'vpcs_destination_base', 'vpcs_customer_intake_bucket', 'mobilephone', 'vpcs_how_heard',
            'vpcs_how_heard_details', 'vpcs_additional_comments', field],
        options: Object.fromEntries(sources), blanks: { ...blanks } };
    const values = Object.entries({
        firstname: full.firstName, lastname: full.lastName, email: full.email, ...(mobile && { mobilephone: '+13035550100' }), vpcs_current_base: full.currentBase,
        vpcs_destination_state: 'co', vpcs_destination_base: full.destinationBase,
        vpcs_customer_intake_bucket: 'chose_an_agent', vpcs_how_heard: blank ? '' : source.toLowerCase(),
        ...(!blank && details && { vpcs_how_heard_details: details }),
        vpcs_additional_comments: website.additionalComments, [field]: reference,
    }).map(([name, value]) => ({ name, value }));
    const window = { target: identity, requestId, field, fromMs: 1100, throughMs: 1900, maxPages: 1 };
    const reservation = { source: 'independent-server', status: 'reserved', target: identity, requestId,
        field, reference, reservedAtMs: 1100, expiresAtMs: 2000 } as const;
    const pair = { requestId, conversionId: submissionKey };
    const admission = { source: 'independent-server', status: 'accepted', target: identity, coverage: 'complete',
        byRequest: [pair], byConversion: [pair], originalSelection, optIn: null };
    const readPage = vi.fn(async () => ({ target: identity, after: null, body: {
        results: [{ conversionId: submissionKey, submittedAt: 1600, pageUrl: '', values }],
    } }));
    const inspect = vi.fn<() => unknown>(() => profile);
    const run = () => compareDevTestWebsiteAnswers(pin, inspect, action, args, window, reservation, {
        isolated: true, boundTarget: identity, readPage, readAdmission: async () => admission,
        coverage: { target: identity, fromMs: 1100, throughMs: 1900, coverage: 'complete' },
    });
    return { run, values, inspect, profile, admission, action, readPage, pin };
}

it.each([false, true])('compares the complete original with explicit blank contract %s', async blank => {
    const f = await fixture(blank);
    expect(await f.run()).toBe('answers-match');
    expect(f.readPage).toHaveBeenCalledOnce();
});

it.each(['firstname', 'lastname', 'email', 'vpcs_current_base', 'vpcs_destination_base',
    'vpcs_destination_state', 'vpcs_customer_intake_bucket', 'vpcs_how_heard',
    'vpcs_how_heard_details', 'vpcs_additional_comments', 'synthetic_join'])('holds changed %s', async key => {
    const f = await fixture();
    f.values.find(v => v.name === key)!.value += 'x';
    expect(await f.run()).toBe('hold');
});

it.each(['missing', 'core', 'revision', 'request', 'option', 'action', 'phone'])('holds %s before lookup', async mode => {
    const f = await fixture(false, mode === 'phone');
    if (mode === 'missing') f.inspect.mockReturnValue(null);
    if (mode === 'core') f.profile.fields = ['firstname', 'lastname', 'email', 'mobilephone', 'synthetic_join'];
    if (mode === 'revision') Object.assign(f.profile, { target: { ...identity, revision: 'another' } });
    if (mode === 'request') Object.assign(f.profile, { requestId: 'another' });
    if (mode === 'option') f.profile.options.Other = 'changed';
    if (mode === 'action') f.action.currentBase = 'changed';
    expect(await f.run()).toBe('hold');
    expect(f.readPage).not.toHaveBeenCalled();
});

it.each(['duplicate', 'omission', 'extra blank', 'core only', 'ambiguous', 'lost profile'])('holds %s', async mode => {
    const f = await fixture(true);
    if (mode === 'duplicate') f.values[1] = f.values[0]!;
    if (mode === 'omission') f.values.splice(f.values.findIndex(v => v.name === 'vpcs_how_heard'), 1);
    if (mode === 'extra blank') f.values.push({ name: 'mobilephone', value: '' });
    if (mode === 'core only') f.values.splice(3, f.values.length - 4);
    if (mode === 'ambiguous') f.admission.byConversion.push(f.admission.byConversion[0]!);
    if (mode === 'lost profile') f.readPage.mockImplementationOnce(async () => {
        f.inspect.mockReturnValue(null);
        return f.readPage();
    });
    expect(await f.run()).toBe('hold');
});

it('requires the exact normalized optional mobile', async () => {
    const f = await fixture(false, false, true);
    expect(await f.run()).toBe('answers-match');
    f.values.find(v => v.name === 'mobilephone')!.value = '13035550100';
    expect(await f.run()).toBe('hold');
});

it.each(['', 'Google'])('holds corroborated hidden details for source "%s"', async source => {
    const f = await fixture(false, false, false, source);
    expect(await f.run()).toBe('hold');
    expect(f.readPage).not.toHaveBeenCalled();
});

it('keeps Other details optional', async () => {
    const f = await fixture(false, false, false, 'Other', '');
    expect(await f.run()).toBe('answers-match');
});
