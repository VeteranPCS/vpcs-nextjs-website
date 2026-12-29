import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { HubSpotReader } from '../buildDirectorySnapshot';
import { buildVerifiedDirectory } from '../buildVerifiedDirectory';
import type { DirectoryApproval } from '../directoryIngest';

vi.mock('server-only', () => ({}));

function fixture() {
  const targetVersion = 'test-v1';
  const target = { environment: 'dev-test', portalId: 'private-portal', targetVersion } as const;
  const contact = 'private-contact';
  const canonicalKey = 'private-key';
  const reference = 'private-file';
  const sourceReference = 'private-original';
  const bytes = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
  const sha256 = '86be52bdb7547413cafb3ed175a806a798c65de98b40849e0b974c47d187de65';
  const approved = { contact, canonicalKey, sourceReference, portrait: { reference, sha256 } };
  const profile = 'agent-slice';
  const manifestJson = JSON.stringify({ complete: true, profiles: [{ profile, targetVersion, agents: [approved] }] });
  const pin = { target: { ...target }, profile, manifestSha256: createHash('sha256').update(manifestJson).digest('hex') };
  const transfer = {
    profile, targetVersion, contact, canonicalKey, sourceReference, role: 'agent' as const,
    transferred: Buffer.from(bytes), target: {
      provider: 'hubspot' as const, directory: { ...target }, reference, verified: true, bytes: Buffer.from(bytes),
    },
  };
  const evidence = { manifestJson, sources: new Map([[sourceReference, bytes]]), transfers: [transfer] };

  const associations = {
    'agent-to-assignment': { category: 'USER_DEFINED', typeId: 1, label: 'serves' },
    'assignment-to-agent': { category: 'USER_DEFINED', typeId: 2, label: 'assigned' },
    'assignment-to-area': { category: 'USER_DEFINED', typeId: 3, label: 'covers' },
    'area-to-assignment': { category: 'USER_DEFINED', typeId: 4, label: 'coverage' },
  };
  const alias = 'aspen';
  const displayName = 'Sample Aspen';
  const url = '/images/agents/aspen.webp';
  const agent = { contact, canonicalKey, alias, displayName, portrait: { reference, sha256, url },
    coverage: [{ state: 'CO', area: 'North', score: 8, previousPosition: null, tieOrder: 0 }] };
  const approval: Omit<DirectoryApproval, 'portraits'> = {
    target: { ...target }, inventory: { targetVersion, agents: [agent] },
    publication: { targetVersion, areas: [] },
    coverageInventory: { targetVersion,
      areas: [{ id: 'private-area', name: 'North', state: 'CO', kind: 'service' }],
      assignments: [{ id: 'private-link', contact, areaId: 'private-area', state: 'CO',
        eligible: true, status: 'active', role: 'agent', score: 8 }] },
    profiles: { targetVersion, privateKeys: [contact], profiles: [{ alias, displayName, imageUrl: url,
      firstName: 'Sample', brokerage: null, militaryService: '', militaryStatus: '', bio: '' }] },
    associations,
    fields: {
      contacts: { active: 'live', eligible: 'listed', agent: 'agent', administrative: 'staff', canonicalKey: 'key',
        alias: 'slug', displayName: 'name', reference: 'photo', firstName: 'first', brokerage: 'company',
        militaryService: 'service', militaryStatus: 'status', bio: 'about' },
      areas: { active: 'live', name: 'title', state: 'region', kind: 'type' },
      assignments: { active: 'live', eligible: 'listed', role: 'role', score: 'points', state: 'region' },
    },
  };
  const properties = { live: 'true', listed: 'true', agent: 'true', staff: 'false', key: canonicalKey, slug: alias,
    name: displayName, photo: reference, first: 'Sample', company: null, status: '', service: '', about: '' };
  const rows = {
    contacts: [{ id: contact, archived: false, properties }],
    areas: [{ id: 'private-area', archived: false, properties: { title: 'North', region: 'CO', live: 'true', type: 'service' } }],
    assignments: [{ id: 'private-link', archived: false,
      properties: { points: '8', region: 'CO', live: 'true', listed: 'true', role: 'agent' } }],
  };
  const reader: HubSpotReader = async request => {
    const page = { source: request, provider: 'hubspot' as const, verified: true, current: true, completePage: true };
    if (request.kind !== 'associations') return { ...page, results: rows[request.kind] };
    const toObjectId = { 'agent-to-assignment': 'private-link', 'assignment-to-agent': contact,
      'assignment-to-area': 'private-area', 'area-to-assignment': 'private-link' }[request.direction];
    return { ...page, results: [{ toObjectId, associationTypes: [associations[request.direction]] }] };
  };
  const read = vi.fn(reader);
  const build = () => buildVerifiedDirectory(approval, read, pin, evidence);
  return { approval, read, pin, evidence, transfer, agent, properties, bytes, build };
}

it('confirms the approved card using the isolated HubSpot file snapshot', async () => {
  const f = fixture();
  const expected = Buffer.from(f.bytes);
  const pending = f.build();
  f.transfer.target.bytes.fill(0);
  f.bytes.fill(0);
  f.approval.target.portalId = 'different';
  const built = await pending;
  const card = built.snapshot.cardsForArea('CO', 'north').agents[0]!;
  const choice = { alias: 'aspen', state: 'CO', area: 'North' };
  const display = built.snapshot.confirmAgentCard(card.href, choice, 'test-v1');
  const resolve = built.resolverForCard(card.href);
  expect(resolve.matchesTarget('dev-test', 'private-portal', 'test-v1')).toBe(true);
  expect(resolve(choice, 'test-v1')).toStrictEqual({ contact: 'private-contact', areaId: 'private-area' });
  expect(built.snapshot.readPortrait(display.imageUrl).bytes).toEqual(expected);
  expect(JSON.stringify({ built, card, display })).not.toMatch(/private-|agent-slice|manifestSha256|sourceReference/);
});

it.each(['original', 'transfer'])('rejects a target backed by a view of the %s', async origin => {
  const { bytes, transfer, read, build } = fixture();
  const input = origin === 'original' ? bytes : transfer.transferred;
  transfer.target.bytes = input.subarray(0);
  expect(transfer.target.bytes).not.toBe(input);
  await expect(build()).rejects.toThrow(/Independent HubSpot portrait read/);
  expect(read).not.toHaveBeenCalled();
});

it('permits separate read ranges in the same pool', async () => {
  const { bytes, evidence, transfer, build } = fixture();
  const pool = Buffer.concat([bytes, bytes, bytes]);
  const n = bytes.length;
  evidence.sources.set(transfer.sourceReference, pool.subarray(0, n));
  transfer.target.bytes = pool.subarray(n, 2 * n);
  transfer.transferred = pool.subarray(2 * n);
  const { snapshot } = await build();
  expect(snapshot.readPortrait('/images/agents/aspen.webp').bytes).toEqual(bytes);
});

it.each(['unbound portal', 'wrong file portal', 'production', 'stale', 'wrong provider', 'unverified',
  'wrong reference', 'wrong original', 'missing original', 'extra original', 'original changed',
  'changed file', 'missing transfer', 'duplicate transfer', 'substituted Contact', 'canonical key',
  'profile', 'manifest drift', 'roster omission', 'original as target', 'override'])(
  'stops before directory reads on %s', async fault => {
    const { approval, read, pin, evidence, transfer, agent, bytes, build } = fixture();
    switch (fault) {
      case 'unbound portal': Object.assign(pin.target, { portalId: 'other' }); break;
      case 'wrong file portal': Object.assign(transfer.target.directory, { portalId: 'other' }); break;
      case 'production': Object.assign(transfer.target.directory, { environment: 'production' }); break;
      case 'stale': Object.assign(transfer.target.directory, { targetVersion: 'v2' }); break;
      case 'wrong provider': Object.assign(transfer.target, { provider: 'local' }); break;
      case 'unverified': transfer.target.verified = false; break;
      case 'wrong reference': transfer.target.reference = 'other'; break;
      case 'wrong original': transfer.sourceReference = 'other'; break;
      case 'missing original': evidence.sources.clear(); break;
      case 'extra original': evidence.sources.set('other', bytes); break;
      case 'original changed': bytes.fill(0); break;
      case 'changed file': transfer.target.bytes.fill(0); break;
      case 'missing transfer': evidence.transfers.length = 0; break;
      case 'duplicate transfer': evidence.transfers.push(transfer); break;
      case 'substituted Contact': agent.contact = 'other'; break;
      case 'canonical key': agent.canonicalKey = 'other'; break;
      case 'profile': pin.profile = 'other'; break;
      case 'manifest drift': evidence.manifestJson += ' '; break;
      case 'roster omission': approval.inventory.agents = []; break;
      case 'original as target': transfer.target.bytes = bytes; break;
      case 'override': Object.assign(approval, { portraits: evidence.sources }); break;
    }
    await expect(build()).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });

it('rejects a current Contact whose reference differs from the verified file', async () => {
  const f = fixture();
  f.properties.photo = 'other';
  await expect(f.build()).rejects.toThrow();
  expect(f.read).toHaveBeenCalled();
});
