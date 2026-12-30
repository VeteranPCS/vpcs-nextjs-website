import { expect, it, vi } from 'vitest';
import { buildAgentCardLink, resolveAgentCardLink } from '../agentCardLink';
import { reserveAgentSubmission } from '../submissionHandoff';
import { planWebsiteAgentSelection } from '../websiteAgentSelection';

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
const answers = { firstName: 'Alex', lastName: 'Example', email: 'alex@example.test', state: 'CO',
    submission_attempt_id: retainedAttempt };
const callback = Object.entries(answers);

it('hands the reviewed second Boulder card to one reservation independently of measurement', async () => {
    expect(href).toBe('/contact-agent?form=agent&agent=aspen&state=colorado&area=boulder');
    const result = planWebsiteAgentSelection(href, choice, callback, server);
    if (typeof result === 'string') throw new Error('Expected selection');
    expect(result.plan.referral).toMatchObject({ title: 'Alex Example - Boulder, CO',
        owner: { region: 'BETH' }, agent: { id: 'agent-one' }, area: { id: 'city-one' } });
    const measured = Object.entries({ ...answers, measurement_version: 2,
        attempt_id: 'bbbbbbbb-0000-4000-8000-000000000002', view_id: 'cccccccc-0000-4000-8000-000000000003',
        form_instance_id: 'dddddddd-0000-4000-8000-000000000004' });
    expect(planWebsiteAgentSelection(href, choice, measured, server)).toStrictEqual(result);
    let saved = '';
    const reserve = () => reserveAgentSubmission({
        createOnce: async (_key, _ref, record) => saved ? null : (saved = record),
        readMarker: async () => ({ coverage: 'complete', records: [saved] }),
    }, result.callback, retainedAttempt, directory, href, choice, reviewed, form, current);
    expect(await Promise.all([reserve(), reserve()])).toEqual(['reserved', 'hold']);
    expect(JSON.parse(saved)).toStrictEqual({ requestId: scope.requestId, attempt: retainedAttempt,
        reviewed, retainedBinding: result.retainedBinding });
    const evidence = { outcome: 'committed', originalSelection, attempt: 1,
        request: result.plan.request, binding: result.plan.binding } as const;
    expect(planWebsiteAgentSelection(href, choice, measured, { ...server, evidence })).toBe('duplicate');
    expect(planWebsiteAgentSelection(href, choice, Object.entries({ ...answers, firstName: 'Other' }),
        { ...server, evidence })).toBe('hold');
});

it.each([href.replace('aspen', 'birch'), href.replace('boulder', 'south'), href.replace('colorado', 'wyoming'),
    href.replace('form=agent', 'form=lender'), href + '&agent=aspen', href + '&area=south', href + '&state=colorado',
])('holds changed or ambiguous selectors %#', link => {
    expect(planWebsiteAgentSelection(link, choice, callback, server)).toBe('hold');
});

it('holds joint replacement, changed assignment, stale evidence and browser authority', () => {
    const other = { ...choice, alias: 'birch' };
    expect(planWebsiteAgentSelection(buildAgentCardLink(cards, other), other, callback, server)).toBe('hold');
    for (const change of [{ agentId: 'agent-two' }, { revision: 'changed' }, { status: 'ineligible' as const }]) {
        expect(planWebsiteAgentSelection(href, choice, callback, { ...server,
            current: { ...current, assignment: { ...current.assignment, ...change } } })).toBe('hold');
    }
    expect(planWebsiteAgentSelection(href, choice, [...callback, ['agent_id', 'agent-two']], server)).toBe('hold');
    expect(planWebsiteAgentSelection(href, choice, [...callback, ['state', 'CO']], server)).toBe('hold');
});
