import { expect, it, vi } from 'vitest';
import { confirmSelectedAgent } from '../confirmSelectedAgent';
import { verifyIntakeReadback } from '../intakeReadback';
import { createAgentChoice } from '../agentChoice';
import { planSelectedAgentForm } from '../selectedAgentForm';
import { bindConfirmedSelection, prefillConfirmedSelection } from '../bindConfirmedSelection';
import type { DurableClaimTransport } from '../durableClaim';
import type { NativeSubmissionReader } from '../nativeSubmission';

vi.mock('server-only', () => ({}));

const index = { environment: 'offline', account: 'sample', objectType: 'sample_claim',
    requestProperty: 'sample_request', evidenceProperty: 'sample_evidence', revision: 'v1' };

function storage() {
    const markers = new Map<string, string>();
    const rows = new Map<string, string>();
    function insert(map: Map<string, string>, key: string, value: string) {
        if (map.has(key)) return null;
        map.set(key, value);
        return value;
    }
    const transport: DurableClaimTransport = {
        custody: {
            async createOnce(key, value) { return insert(markers, key, value); },
            async readMarker(key) { return { coverage: 'complete', records: markers.has(key) ? [markers.get(key)!] : [] }; },
        },
        async inspect() {
            return { ...index, purpose: 'dedicated-request-claims', unique: true, writable: true, immutable: true };
        },
        async create({ requestId }, value) { return insert(rows, requestId, value); },
        async read(lookup) { return { ...lookup, coverage: 'complete', records: [rows.get(lookup.requestId)!] }; },
    };
    return { markers, rows, transport };
}

function fixture(store = storage(), south = false) {
    const requestId = south ? 'request-two' : 'request-one';
    const scope = { requestId, state: 'CO' };
    const target = { environment: 'offline', account: 'sample', form: 'agent', revision: 'f1' };
    const transaction = south ? { areaId: 'city-two', city: 'Pueblo' } : { areaId: 'city-one', city: 'Boulder' };
    const binding = { contact: 'partner', areaId: south ? 'coverage-two' : 'coverage-one' };
    const originalSelection = JSON.stringify({ ...scope, identity: target, verified: true,
        directoryVersion: 'directory-v1', assignmentRevision: 'a1', binding, transaction });
    const choice = { alias: 'sample-agent', area: south ? 'South' : 'North', state: 'CO' };
    const reviewed = JSON.stringify({ choice, originalSelection });
    const display = { alias: choice.alias, areaName: choice.area, areaKey: south ? 'south' : 'north',
        displayName: 'Alex Example', state: 'CO', requestKey: requestId, contextKey: 'sample' };
    const confirmed = createAgentChoice().review(display)!(display)!(display)!;
    const resolve = vi.fn((input: typeof choice, version: string) => {
        if (version !== 'directory-v1' || input.alias !== 'sample-agent' || input.state !== 'CO' ||
            !['North', 'South'].includes(input.area)) throw new Error('Unavailable');
        return { contact: 'partner', areaId: input.area === 'North' ? 'coverage-one' : 'coverage-two' };
    });
    const current = {
        ...scope, service: 'agent', verified: true, coverageAreaId: binding.areaId, directoryVersion: 'directory-v1',
        assignment: { ...scope, agentId: 'partner', revision: 'a1', status: 'eligible' },
        area: { ...scope, ...transaction, verified: true },
    } as const;
    const form = { ...scope, observed: { ...target }, bucket: 'chose_an_agent', verified: true, service: 'agent' } as const;
    const person = { requestId, customerKey: 'person', contactId: 'customer' };
    const customer = { ...person, currentIdentityRevision: 'i1', identityEvidence: {
        ...person, target, revision: 'i1', source: 'independent-server', coverage: 'complete',
        resolution: 'verified-existing', distinctIdentities: 1, unresolved: 0, conflicts: 0,
    } };
    const fields = { firstname: 'Sam', lastname: 'Example', email: 'sam@example.test', mobilephone: '',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' };
    const pin = { requestId, target, originalSelection, submissionKey: 'native-' + requestId,
        retainedBinding: JSON.stringify({ requestId, identity: target, fields, optIn: null }),
        customerBinding: JSON.stringify(customer.identityEvidence) };
    const row = { requestId, target, originalSelection, submissionKey: pin.submissionKey,
        entries: Object.entries(fields) as [string, string][], status: 'accepted', optIn: null } as const;
    const readOriginal = vi.fn<NativeSubmissionReader['readOriginal']>(async () => ({
        source: 'native-submission', coverage: 'complete', matches: [row],
    }));
    const run = (answer = confirmed, snapshot = reviewed) => bindConfirmedSelection(answer, snapshot, resolve,
        index, store.transport, 1000, { readOriginal }, pin, customer, Object.entries(fields), form, current, { outcome: 'new' });
    return { ...store, run, resolve, confirmed, reviewed, current, form, row, customer, readOriginal };
}

it('keeps two eligible Areas for one Agent and Customer separate through native acceptance and custody', async () => {
    const store = storage();
    const north = fixture(store);
    const south = fixture(store, true);
    for (const [f, city, id] of [[north, 'Boulder', 'city-one'], [south, 'Pueblo', 'city-two']] as const) {
        const result = await f.run();
        if (result === 'hold') throw new Error('Expected a proposal');
        expect(f.resolve).toHaveBeenCalledWith(f.confirmed, 'directory-v1');
        expect(result.kind).toBe('propose-first-write');
        expect(JSON.parse(result.retained).referral).toMatchObject({
            title: 'Sam Example - ' + city + ', CO', agent: { id: 'partner' }, area: { id },
        });
        expect(await f.run()).toBe('hold');
    }
    expect(store.markers.size).toBe(2);
    expect(store.rows).toEqual(store.markers);
});

it('holds another valid choice or reviewed request before native lookup', async () => {
    const f = fixture();
    const other = fixture(storage(), true);
    for (const answer of [other.confirmed, { ...f.confirmed, state: 'WY' },
        { ...f.confirmed, alias: 'other' }, { ...f.confirmed, contact: 'partner' }]) {
        expect(await f.run(answer)).toBe('hold');
    }
    expect(await f.run(other.confirmed, other.reviewed)).toBe('hold');
    expect(f.readOriginal).not.toHaveBeenCalled();
    expect(f.markers.size).toBe(0);
});

it.each(['contact', 'coverage', 'resolver', 'version', 'assignment', 'ineligible', 'transaction', 'city',
    'form', 'customer', 'native'])('holds a changed %s without reservation', async field => {
    const f = fixture();
    switch (field) {
        case 'contact': f.resolve.mockReturnValue({ contact: 'other', areaId: 'coverage-one' }); break;
        case 'coverage': f.resolve.mockReturnValue({ contact: 'partner', areaId: 'coverage-two' }); break;
        case 'resolver': f.resolve.mockImplementation(() => { throw new Error('Stale'); }); break;
        case 'version': Object.assign(f.current, { directoryVersion: 'd2' }); break;
        case 'assignment': Object.assign(f.current.assignment, { revision: 'a2' }); break;
        case 'ineligible': Object.assign(f.current.assignment, { status: 'ineligible' }); break;
        case 'transaction': Object.assign(f.current.area, { areaId: 'coverage-one' }); break;
        case 'city': Object.assign(f.current.area, { city: 'North' }); break;
        case 'form': Object.assign(f.form.observed, { revision: 'f2' }); break;
        case 'customer': f.customer.contactId = 'other'; break;
        case 'native': Object.assign(f.row, { submissionKey: 'other' }); break;
    }
    expect(await f.run()).toBe('hold');
    expect(f.markers.size).toBe(0);
    expect(f.rows.size).toBe(0);
});

it.each([false, true])('accepts the frozen private card binding without invoking its guard (south=%s)', async south => {
    const f = fixture(storage(), south);
    const guard = vi.fn(() => { throw new Error('Private Agent binding'); });
    const binding = Object.freeze(Object.defineProperty({
        contact: 'partner', areaId: south ? 'coverage-two' : 'coverage-one',
    }, 'toJSON', { value: guard }));
    f.resolve.mockReturnValue(binding);
    expect(await f.run()).toMatchObject({ kind: 'propose-first-write' });
    const projection = f.resolve.mock.calls[0]![0];
    expect(Reflect.ownKeys(projection).sort()).toEqual(['alias', 'area', 'state']);
    expect(projection).toStrictEqual(f.confirmed);
    expect(guard).not.toHaveBeenCalled();
    expect(Object.isFrozen(binding)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(binding, 'toJSON')).toEqual({
        value: guard, writable: false, configurable: false, enumerable: false,
    });
});

it.each(['contact', 'areaId', 'extra', 'symbol', 'accessor', 'contact getter', 'enumerable', 'mutable', 'value', 'public'])(
    'holds malformed private or public evidence without invoking properties: %s', async mode => {
        const f = fixture();
        const guard = vi.fn(() => { throw new Error('Unexpected invocation'); });
        const binding = { contact: mode === 'contact' ? 'other' : 'partner',
            areaId: mode === 'areaId' ? 'coverage-two' : 'coverage-one' };
        Object.defineProperty(binding, 'toJSON', mode === 'accessor' ? { get: guard } :
            { value: mode === 'value' ? true : guard, enumerable: mode === 'enumerable' });
        if (mode === 'extra') Object.defineProperty(binding, 'conflict', { get: guard });
        if (mode === 'symbol') Object.defineProperty(binding, Symbol(), { value: true });
        if (mode === 'contact getter') Object.defineProperty(binding, 'contact', { get: guard });
        f.resolve.mockReturnValue(mode === 'mutable' ? binding : Object.freeze(binding));
        const answer = mode === 'public'
            ? Object.freeze(Object.defineProperty({ ...f.confirmed }, 'toJSON', { value: guard })) : f.confirmed;
        expect(await f.run(answer)).toBe('hold');
        expect(guard).not.toHaveBeenCalled();
        expect(f.readOriginal).not.toHaveBeenCalled();
        expect(f.markers.size).toBe(0);
    });

function cardFixture(south = false) {
    const f = fixture(storage(), south);
    const href = south ? '/sample-south' : '/sample-north';
    const card = { ...f.confirmed, displayName: 'Jordan Example', imageUrl: '/sample.webp' };
    const confirmAgentCard = vi.fn((link: string, choice: typeof f.confirmed, version: string) => {
        if (link !== href || version !== 'directory-v1' || choice.area !== card.area) throw new Error('Mismatch');
        return card;
    });
    const guard = vi.fn(() => { throw new Error('Private'); });
    const resolverForCard = vi.fn((link: string) => {
        if (link !== href) throw new Error('Wrong card');
        return (choice: typeof f.confirmed, version: string) =>
            Object.freeze(Object.defineProperty(f.resolve(choice, version), 'toJSON', { value: guard }));
    });
    const directory = { snapshot: { targetVersion: 'directory-v1', confirmAgentCard }, resolverForCard };
    const prefill = (link = href, answer = f.confirmed, saved = f.reviewed) =>
        prefillConfirmedSelection(directory, link, answer, saved, f.form, f.current);
    return { ...f, href, card, directory, guard, prefill };
}

it.each([false, true])('prefills only public hints for the verified transaction and same reviewed card %#', south => {
    const f = cardFixture(south);
    const destination = south ? 'Pueblo, CO' : 'Boulder, CO';
    const hints = f.prefill();
    expect(hints).toStrictEqual({
        fields: [['vpcs_destination_state', 'co'], ['vpcs_customer_intake_bucket', 'chose_an_agent']],
        display: { agent: 'Jordan Example', destination },
    });
    if (!hints) throw new Error('Missing prefill');
    expect(f.directory.snapshot.confirmAgentCard).toHaveBeenCalledWith(f.href, f.confirmed, 'directory-v1');
    expect(f.directory.resolverForCard).toHaveBeenCalledWith(f.href);
    expect(f.resolve).toHaveBeenCalledWith(f.confirmed, 'directory-v1');
    expect(f.guard).not.toHaveBeenCalled();
    const selection = JSON.parse(JSON.parse(f.reviewed).originalSelection);
    const plan = planSelectedAgentForm([
        ['firstname', 'Sam'], ['lastname', 'Example'], ['email', 'sam@example.test'], ...hints.fields,
    ], selection, f.form, f.current, { outcome: 'new' });
    expect(plan).toMatchObject({ kind: 'plan', referral: { title: 'Sam Example - ' + hints.display.destination,
        area: { id: south ? 'city-two' : 'city-one' }, agent: { id: 'partner' } } });
    expect(f.readOriginal).not.toHaveBeenCalled();
    expect(f.markers.size + f.rows.size).toBe(0);
});

it('holds switched cards, unconfirmed choices and missing current evidence before prefill', () => {
    const f = cardFixture();
    const other = cardFixture(true);
    expect(f.prefill(other.href)).toBeNull();
    expect(f.prefill(f.href, other.confirmed)).toBeNull();
    expect(f.prefill(f.href, f.confirmed, other.reviewed)).toBeNull();
    expect(f.prefill(f.href, f.confirmed, '')).toBeNull();
    expect(prefillConfirmedSelection(f.directory, f.href, f.confirmed, f.reviewed, f.form, null)).toBeNull();
    expect(f.readOriginal).not.toHaveBeenCalled();
});

it.each(['stale', 'contact', 'coverage', 'withdrawn', 'city', 'area', 'revision', 'form', 'alias', 'extra', 'leak'])(
    'withholds prefill on %s evidence', field => {
        const f = cardFixture();
        switch (field) {
            case 'stale': f.directory.snapshot.targetVersion = 'd2'; break;
            case 'contact': f.resolve.mockReturnValue({ contact: 'other', areaId: 'coverage-one' }); break;
            case 'coverage': f.resolve.mockReturnValue({ contact: 'partner', areaId: 'coverage-two' }); break;
            case 'withdrawn': Object.assign(f.current.assignment, { status: 'ineligible' }); break;
            case 'city': Object.assign(f.current.area, { city: 'North' }); break;
            case 'area': Object.assign(f.current, { area: null }); break;
            case 'revision': Object.assign(f.current.assignment, { revision: 'other' }); break;
            case 'form': Object.assign(f.form.observed, { form: 'other' }); break;
            case 'alias': f.card.alias = 'other'; break;
            case 'extra': Object.assign(f.card, { contact: 'partner' }); break;
            case 'leak': f.card.displayName = 'Jordan Coverage-One'; break;
        }
        expect(f.prefill()).toBeNull();
        expect(f.readOriginal).not.toHaveBeenCalled();
        expect(f.markers.size + f.rows.size).toBe(0);
    });

it.each([false, true])('prefills a corroborated name containing a configuration word on either card %#', south => {
    const f = cardFixture(south);
    const review = JSON.parse(f.reviewed);
    const selection = JSON.parse(review.originalSelection);
    selection.identity.account = 'amp';
    review.originalSelection = JSON.stringify(selection);
    Object.assign(f.form.observed, { account: 'amp' });
    f.card.displayName = 'Sam Campbell';
    const prefill = () => f.prefill(f.href, f.confirmed, JSON.stringify(review));
    expect(prefill()?.display).toEqual({ agent: 'Sam Campbell', destination: south ? 'Pueblo, CO' : 'Boulder, CO' });
    f.card.displayName = 'Sam Campbell AMP';
    expect(prefill()).toBeNull();
    expect(f.markers.size + f.rows.size).toBe(0);
});

it('keeps verified service coverage separate from a state-only transaction through claim and replay', async () => {
    const f = cardFixture();
    const { requestId, target, submissionKey } = f.row;
    const originalSelection = JSON.stringify({
        requestId, state: 'CO', identity: target, verified: true, directoryVersion: 'directory-v1',
        assignmentRevision: 'a1', binding: { contact: 'partner', areaId: 'coverage-one' }, transaction: null,
    });
    const reviewed = JSON.stringify({ choice: f.confirmed, originalSelection });
    const current = { ...f.current, area: null };
    const hints = prefillConfirmedSelection(f.directory, f.href, f.confirmed, reviewed, f.form, current);
    const fields = { firstname: 'Sam', lastname: 'Example', email: 'sam@example.test', mobilephone: '',
        vpcs_destination_state: 'co', vpcs_customer_intake_bucket: 'chose_an_agent' };
    const retainedBinding = JSON.stringify({ requestId, identity: target, fields, optIn: null });
    const pin = { requestId, target, submissionKey, originalSelection, retainedBinding,
        customerBinding: JSON.stringify(f.customer.identityEvidence) };
    f.readOriginal.mockResolvedValue({ source: 'native-submission', coverage: 'complete',
        matches: [{ ...f.row, originalSelection }] });
    // Exercise submission independently even if the display gate refuses prefill.
    const submit = () => bindConfirmedSelection(f.confirmed, reviewed, f.directory.resolverForCard(f.href),
        index, f.transport, 1000, { readOriginal: f.readOriginal }, pin, f.customer,
        Object.entries(fields), f.form, current, { outcome: 'new' });
    const result = await submit();
    expect(f.resolve).toHaveBeenCalledWith(f.confirmed, 'directory-v1');
    expect(f.guard).not.toHaveBeenCalled();
    expect.soft(hints).toStrictEqual({
        fields: [['vpcs_destination_state', 'co'], ['vpcs_customer_intake_bucket', 'chose_an_agent']],
        display: { agent: 'Jordan Example', destination: 'CO' },
    });
    expect.soft(f.readOriginal).toHaveBeenCalledTimes(1);
    expect(await submit()).toBe('hold');
    expect.soft([f.markers.size, f.rows.size]).toEqual([1, 1]);
    if (result === 'hold') throw new Error('Verified state-only selection held before first proposal');
    const plan = JSON.parse(result.retained);
    const title = 'Sam Example - CO';
    expect(plan.referral).toMatchObject({
        title, area: null, owner: { role: 'regional-intake', region: 'BETH' },
        customer: { role: 'customer' }, agent: { role: 'assigned-agent', id: 'partner' },
    });
    const deal = ['deal', 'deal-one'];
    const customer = ['contact', 'customer'];
    const agent = ['contact', 'partner'];
    const expected = {
        ...f.customer, dealId: 'deal-one', ownerByRegion: { BETH: 'owner-one' },
        original: { retainedBinding, target, state: 'CO', agentId: 'partner', assignmentRevision: 'a1',
            areaId: null, city: null, region: 'BETH', title },
    };
    const observed = {
        source: 'independent-readback', requestId, target, assignmentRevision: 'a1',
        coverage: { customers: 'complete', deals: 'complete', forward: 'complete', reverse: 'complete' },
        customers: [{ stableKey: 'person', contactId: 'customer' }],
        deals: [{ requestId, dealId: 'deal-one', owner: 'owner-one', service: 'agent', title }],
        links: [
            { requestId, from: deal, role: 'customer', to: customer },
            { requestId, from: customer, role: 'customer-referral', to: deal },
            { requestId, from: deal, role: 'assigned-agent', to: agent },
            { requestId, from: agent, role: 'assigned-referral', to: deal },
        ],
    };
    expect(verifyIntakeReadback(plan, expected, observed)).toBe('verified');

    const winner = JSON.parse(f.markers.get(requestId)!).claim;
    const commit = { ...JSON.parse(f.rows.get(requestId)!).claim, requestId,
        source: 'independent-commit', status: 'committed' } as const;
    const accepted = { source: 'independent-server', status: 'accepted', matches: 1,
        originalSelection, customerBinding: pin.customerBinding, binding: JSON.parse(retainedBinding) } as const;
    const initial = { ...observed, deals: observed.deals.map(row => ({
        ...row, pipeline: 'Customer transactions', stage: 'New Lead', agentStatus: 'Pending', state: 'CO',
    })) };
    const proof = { ...expected, accepted };
    expect(confirmSelectedAgent(winner, commit, current, proof, initial)).toBe('verified');
    for (const links of [initial.links.slice(1), [...initial.links,
        { requestId, from: deal, role: 'transaction-area', to: ['area', 'coverage-one'] }]]) {
        expect(confirmSelectedAgent(winner, commit, current, proof, { ...initial, links })).toBe('hold');
    }
    expect(confirmSelectedAgent(winner, commit, f.current, proof, initial)).toBe('hold');
    expect(confirmSelectedAgent(winner, commit, { ...current, coverageAreaId: 'coverage-two' },
        proof, initial)).toBe('hold');
    expect(confirmSelectedAgent(winner, commit, current,
        { ...proof, accepted: { ...accepted, originalSelection: f.row.originalSelection } }, initial)).toBe('hold');
    expect(confirmSelectedAgent(winner, { ...commit, holderId: 'other' }, current, proof, initial)).toBe('hold');
});

// Synthetic server inputs only. No real portal, provider or delivery.
function regionalFixture(environment = 'dev-test', withOwner = true, state = 'CO') {
    const f = fixture();
    const { requestId, submissionKey } = f.row;
    const fields = { firstname: 'Sam', lastname: 'Example', email: 'sam@example.test', mobilephone: '',
        vpcs_destination_state: state.toLowerCase(), vpcs_customer_intake_bucket: 'chose_an_agent' } as const;
    const entries = Object.entries(fields);
    const config = { ...index, environment, account: 'sample-sandbox' };
    const target = { ...f.row.target, environment, account: config.account };
    const regionalOwner = { environment: 'dev-test', account: config.account, region: 'BETH', ownerId: '41001',
        purpose: 'colorado-stand-in', requestId, state: 'CO' } as const;
    const ownerEvidence = {
        environment: 'dev-test', account: 'sample-sandbox', source: 'independent-server',
        region: 'BETH', purpose: 'colorado-stand-in', state: 'CO', requestId, coverage: 'complete', matches: [{ ownerId: '41001', active: true, assignable: true }],
    } as const;
    const current = { ...f.current, state, ownerEvidence, assignment: { ...f.current.assignment, state },
        area: { ...f.current.area, state } };
    const originalSelection = JSON.stringify({ ...JSON.parse(f.row.originalSelection), state, identity: target,
        ...(withOwner && { regionalOwner }) });
    const confirmed = { ...f.confirmed, state };
    const reviewed = JSON.stringify({ choice: confirmed, originalSelection });
    const customer = { ...f.customer, identityEvidence: { ...f.customer.identityEvidence, target } };
    const binding = { identity: target, requestId, fields, optIn: null,
        ...(withOwner && { regionalOwner }) };
    const pin = { requestId, target, originalSelection, submissionKey, retainedBinding: JSON.stringify(binding),
        customerBinding: JSON.stringify(customer.identityEvidence) };
    f.readOriginal.mockResolvedValue({ source: 'native-submission', coverage: 'complete',
        matches: [{ ...f.row, target, originalSelection, entries }] });
    const inspect = vi.spyOn(f.transport, 'inspect').mockResolvedValue({
        ...config, purpose: 'dedicated-request-claims', unique: true, writable: true, immutable: true,
    });
    const resolve = vi.fn(() => ({ contact: 'partner', areaId: 'coverage-one' }));
    Object.defineProperty(resolve, 'matchesTarget', { value: (env: string, account: string, version: string) =>
        env === 'dev-test' && account === 'sample-sandbox' && version === 'directory-v1' });
    const submit = () => bindConfirmedSelection(confirmed, reviewed, resolve, config, f.transport, 1000,
        { readOriginal: f.readOriginal }, pin, customer, entries, { ...f.form, state, observed: target }, current, { outcome: 'new' });
    return { ...f, current, pin, customer, binding, inspect, submit };
}

it.each(['no pin', 'missing', 'empty', 'duplicate', 'inactive', 'unassignable', 'wrong owner', 'user only',
    'wrong region', 'wrong portal', 'other request', 'outside exercise', 'other BETH state', 'partial', 'production', 'production target'])(
    'holds before any request custody when regional routing is %s', async issue => {
        const f = regionalFixture(issue === 'production target' ? 'production' : 'dev-test',
            issue !== 'no pin', issue === 'other BETH state' ? 'WY' : 'CO');
        const evidence = f.current.ownerEvidence;
        const [match] = evidence.matches;
        switch (issue) {
            case 'missing': Object.assign(f.current, { ownerEvidence: undefined }); break;
            case 'empty': Object.assign(evidence, { matches: [] }); break;
            case 'duplicate': Object.assign(evidence, { matches: [match, match] }); break;
            case 'inactive': Object.assign(match, { active: false }); break;
            case 'unassignable': Object.assign(match, { assignable: false }); break;
            case 'wrong owner': Object.assign(match, { ownerId: '41002' }); break;
            case 'user only': Object.assign(evidence, { matches: [{ userId: '41001', active: true, assignable: true }] }); break;
            case 'wrong region': Object.assign(evidence, { region: 'STEPHANIE' }); break;
            case 'other request': Object.assign(evidence, { requestId: 'request-two' }); break;
            case 'outside exercise': Object.assign(evidence, { purpose: 'standard' }); break;
            case 'wrong portal': Object.assign(evidence, { account: 'other' }); break;
            case 'partial': Object.assign(evidence, { coverage: 'partial' }); break;
            case 'production': Object.assign(evidence, { environment: 'production' }); break;
        }
        expect(await f.submit()).toBe('hold');
        expect(f.readOriginal).not.toHaveBeenCalled();
        expect(f.inspect).not.toHaveBeenCalled();
        expect([f.markers.size, f.rows.size]).toEqual([0, 0]);
    });

it.each(['owner', 'customer', 'assignment', 'getter', 'missing owner', 'wrong region'])(
    'prevents both inserts if the %s changes while awaiting the first marker read', async changed => {
        const f = regionalFixture();
        const { custody } = f.transport;
        const read = custody.readMarker;
        const markerInsert = vi.spyOn(custody, 'createOnce');
        const original = structuredClone(f.current.ownerEvidence);
        const create = f.transport.create;
        // A late restoration must never disguise a failed check at the earlier await.
        const claimInsert = vi.spyOn(f.transport, 'create').mockImplementation(async (lookup, evidence) => {
            if (changed === 'missing owner' || changed === 'wrong region') f.current.ownerEvidence = original;
            return create(lookup, evidence);
        });
        const getter = vi.fn(() => true);
        vi.spyOn(custody, 'readMarker').mockImplementationOnce(async key => {
            const prior = await read(key);
            const owner = f.current.ownerEvidence.matches[0];
            switch (changed) {
                case 'owner': Object.assign(owner, { active: false }); break;
                case 'customer': f.customer.currentIdentityRevision = 'i2'; break;
                case 'assignment': Object.assign(f.current.assignment, { revision: 'a2' }); break;
                case 'getter': Object.defineProperty(owner, 'active', { get: getter }); break;
                case 'missing owner': Reflect.deleteProperty(f.current, 'ownerEvidence'); break;
                case 'wrong region': Object.assign(f.current.ownerEvidence, { region: 'STEPHANIE' }); break;
            }
            return prior;
        });
        expect(await f.submit()).toBe('hold');
        expect(custody.readMarker).toHaveBeenCalledOnce();
        expect(getter).not.toHaveBeenCalled();
        expect(markerInsert).not.toHaveBeenCalled();
        expect(claimInsert).not.toHaveBeenCalled();
        expect([f.markers.size, f.rows.size]).toEqual([0, 0]);
    });

it('retains only the spent marker if the owner becomes inactive while marker creation is pending', async () => {
    const f = regionalFixture();
    const { custody } = f.transport;
    const insert = custody.createOnce;
    const claimInsert = vi.spyOn(f.transport, 'create');
    vi.spyOn(custody, 'createOnce').mockImplementationOnce(async (key, evidence) => {
        const saved = await insert(key, evidence);
        Object.assign(f.current.ownerEvidence.matches[0], { active: false });
        return saved;
    });
    expect(await f.submit()).toBe('hold');
    expect(custody.createOnce).toHaveBeenCalledOnce();
    expect(claimInsert).not.toHaveBeenCalled();
    expect([f.markers.size, f.rows.size]).toEqual([1, 0]);
    Object.assign(f.current.ownerEvidence.matches[0], { active: true });
    expect(await f.submit()).toBe('hold');
    expect(custody.createOnce).toHaveBeenCalledOnce();
    expect(claimInsert).not.toHaveBeenCalled();
    expect([f.markers.size, f.rows.size]).toEqual([1, 0]);
});

it('pins the Colorado owner once and verifies the same owner on the initial Deal and all six typed edges', async () => {
    const f = regionalFixture();
    const { requestId, target, retainedBinding, originalSelection, customerBinding } = f.pin;
    const result = await f.submit();
    if (result === 'hold') throw new Error('Missing Colorado proposal');
    expect(result.initialDeal).toEqual({ ownerId: '41001', pipeline: 'Customer transactions', stage: 'New Lead',
        agentStatus: 'Pending', state: 'CO' });
    expect(await f.submit()).toBe('hold');
    expect([f.markers.size, f.rows.size]).toEqual([1, 1]);
    const winner = JSON.parse(f.markers.get(requestId)!).claim;
    const commit = { ...JSON.parse(f.rows.get(requestId)!).claim, requestId,
        source: 'independent-commit', status: 'committed' } as const;
    const title = 'Sam Example - Boulder, CO';
    const ownerByRegion = { BETH: '41001' };
    const expected = {
        ...f.customer, dealId: 'deal-one', ownerByRegion,
        original: { retainedBinding, target, state: 'CO', agentId: 'partner', assignmentRevision: 'a1',
            areaId: 'city-one', city: 'Boulder', region: 'BETH', title },
        accepted: { source: 'independent-server', status: 'accepted', matches: 1,
            originalSelection, customerBinding, binding: f.binding },
    } as const;
    const deal = ['deal', 'deal-one'];
    const customer = ['contact', 'customer'];
    const agent = ['contact', 'partner'];
    const area = ['area', 'city-one'];
    const row = { requestId, dealId: 'deal-one', owner: '41001', service: 'agent', title,
        pipeline: 'Customer transactions', stage: 'New Lead', agentStatus: 'Pending', state: 'CO' };
    const observed = {
        source: 'independent-readback', requestId, target, assignmentRevision: 'a1',
        coverage: { customers: 'complete', deals: 'complete', forward: 'complete', reverse: 'complete' },
        customers: [{ stableKey: 'person', contactId: 'customer' }], deals: [row],
        links: [
            { requestId, from: deal, role: 'customer', to: customer },
            { requestId, from: customer, role: 'customer-referral', to: deal },
            { requestId, from: deal, role: 'assigned-agent', to: agent },
            { requestId, from: agent, role: 'assigned-referral', to: deal },
            { requestId, from: deal, role: 'transaction-area', to: area },
            { requestId, from: area, role: 'transaction-referral', to: deal },
        ],
    };
    expect(confirmSelectedAgent(winner, commit, f.current, expected, observed)).toBe('verified');
    expect(confirmSelectedAgent(winner, commit, f.current, expected,
        { ...observed, links: observed.links.slice(1) })).toBe('hold');
    row.owner = '41002';
    expect(confirmSelectedAgent(winner, commit, f.current, expected, observed)).toBe('hold');
    ownerByRegion.BETH = '41002';
    expect(confirmSelectedAgent(winner, commit, f.current, expected, observed)).toBe('hold');
    row.owner = ownerByRegion.BETH = '41001';
    Object.assign(f.current.ownerEvidence.matches[0], { active: false });
    expect(confirmSelectedAgent(winner, commit, f.current, expected, observed)).toBe('hold');
});
