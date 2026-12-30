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
const prepare = (change: object = {}) => prepareWebsiteAgentAnswers(href, choice, Object.entries({ ...full, ...change }), server);

it('preserves every Dev Test answer for profile review without releasing a core reservation', async () => {
    const result = await prepare();
    if (typeof result === 'string' || result.kind !== 'pending-profile') throw new Error('Expected profile review');
    expect(Object.fromEntries(result.entries)).toStrictEqual({
        firstname: 'Alex', lastname: 'Example', email: full.email, vpcs_current_base: full.currentBase,
        vpcs_destination_base: full.destinationBase, vpcs_destination_state: 'co',
        vpcs_customer_intake_bucket: 'chose_an_agent', vpcs_how_heard: 'other',
        vpcs_how_heard_details: full.tellusMore, vpcs_additional_comments: full.additionalComments,
    });
    expect(JSON.parse(result.retained).optIn).toBeNull();
    expect(await prepare({ measurement_version: 2, attempt_id: 'unusable' })).toStrictEqual(result);
});

it('plans the complete offline profile with explicit opt-in and separate transaction evidence', async () => {
    const target = { ...identity, environment: 'offline' };
    const selection = { ...scope, identity: target, verified: true, assignmentRevision: 'assignment-one',
        directoryVersion, transaction, binding, websiteProfile: { kind: 'offline-selected-website', verified: true, target } };
    const offline = { ...server, reviewed: JSON.stringify({ choice, originalSelection: JSON.stringify(selection) }),
        form: { ...form, observed: target, optIn: false },
        current: { ...scope, service: current.service, verified: true, directoryVersion, coverageAreaId: binding.areaId,
            area: current.area, assignment: current.assignment } } as const;
    const result = await prepareWebsiteAgentAnswers(href, choice,
        Object.entries({ ...full, phone: '+1 (202) 555-0100' }), offline);
    if (typeof result === 'string' || result.kind !== 'planned') throw new Error('Expected complete plan');
    expect(result.result.plan).toMatchObject({ optIn: false, referral: { title: 'Alex Example - Boulder, CO',
        agent: { id: binding.contact }, area: { id: transaction.areaId } },
        binding: { fields: { mobilephone: '+12025550100', vpcs_current_base: full.currentBase,
            vpcs_destination_base: full.destinationBase, vpcs_how_heard_details: full.tellusMore,
            vpcs_additional_comments: full.additionalComments } } });
    expect(JSON.parse(result.retained).optIn).toBe(false);
});

it('keeps phone-only answers pending without an email, matching or granting a write', async () => {
    const { email, ...rest } = full;
    const values = { ...rest, phone: '(202) 555-0100' };
    const result = await prepareWebsiteAgentAnswers(href, choice, Object.entries(values), server);
    if (typeof result === 'string' || result.kind !== 'pending-identity') throw new Error('Expected identity review');
    expect(Object.keys(result)).toEqual(['kind', 'retained']);
    expect(result.retained).not.toContain(email);
    expect(JSON.parse(result.retained)).toStrictEqual({ reviewed, retainedAttempt, optIn: null,
        original: Object.entries(restWithoutAttempt(values)), answers: { ...restWithoutAttempt(rest), phone: '2025550100' } });
});

function restWithoutAttempt(values: object) {
    return Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'submission_attempt_id'));
}

it.each([{ email: '' }, { phone: '123' }, { email: 'invalid', phone: '2025550100' },
    { state: 'WY' }, { currentBase: ' ' }, { destinationBase: '' }, { howDidYouHear: 'unknown' },
    { additionalComments: 'a'.repeat(5001) }, { preferredContact: 'phone' }, { optIn: 'true' },
    { agent_id: 'other' }, { submission_attempt_id: 'wrong' },
])('holds invalid or unsupported input %#', async change => expect(await prepare(change)).toBe('hold'));

it('rejects duplicate answers and a stale selection even for phone-only input', async () => {
    const entries = Object.entries({ ...full, email: '', phone: '2025550100' });
    expect(await prepareWebsiteAgentAnswers(href, choice, [...entries, ['phone', '2025550100']], server)).toBe('hold');
    expect(await prepareWebsiteAgentAnswers(href, choice, entries, { ...server, current: null })).toBe('hold');
});
