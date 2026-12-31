import type { ReviewOnlyRecord, ReviewPort } from '../reviewReceiver';

export function fixture() {
  const choice = { alias: 'aspen', state: 'CO', area: 'Boulder' };
  const href = '/contact-agent?form=agent&agent=aspen&state=colorado&area=boulder';
  const display = { alias: choice.alias, displayName: 'Sam Example', state: choice.state,
    areaName: choice.area, areaKey: 'boulder', contextKey: 'public-region', requestKey: 'public-choice' };
  const scope = { requestId: '340a389e-ef3d-449e-89b7-02db9f4cccea', state: 'CO' } as const;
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
    snapshot: { targetVersion: directoryVersion, confirmAgentCard(link: string) {
      if (link !== href) throw Error();
      return { ...choice, displayName: 'Sam Example', imageUrl: '/directory/reviewed-portrait.webp' };
    } },
    resolverForCard: () => Object.defineProperty(() => binding, 'matchesTarget', {
      value: (env: string, account: string, version: string) =>
        env === identity.environment && account === identity.account && version === directoryVersion,
    }),
  };
  const attempt = 'aaaaaaaa-0000-4000-8000-000000000001';
  const server = { directory, reviewed, form, current, retainedAttempt: attempt, evidence: { outcome: 'new' } } as const;
  const answers = { firstName: 'Alex', lastName: 'Example', email: 'alex@example.test', state: 'CO',
    currentBase: 'North / A', destinationBase: 'Base B', howDidYouHear: 'Other', phone: '(202) 555-0100',
    tellusMore: 'Résumé night', additionalComments: 'First line\nSecond line' };
  const input = structuredClone({ href, attempt, display, answers });
  const authorization = { server, review: { synthetic: true, href, attempt, display, answers } } as const;
  const saved: ReviewOnlyRecord[] = [];
  const port: ReviewPort = {
    current: () => authorization,
    async retainOnce(record, valid) {
      if (!valid() || saved.length) return 'hold';
      saved.push(record);
      return 'retained';
    },
  };
  return { port, saved, input, server, choice, answers, display };
}
