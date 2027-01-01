import 'server-only';
import { z } from 'zod';
import type { DealReadGet } from '@/lib/hubspot/hubspotDealReadback';
import { readHubSpotInitialObservation, type InitialReadEvidence, type InitialReadPins } from '@/lib/hubspot/hubspotInitialReadback';
import type { IntakeRelationshipGet } from '@/lib/hubspot/hubspotIntakeRelationships';
import { exactObservation as same } from '@/lib/hubspot/intakeReadback';
import { retainedPlan, type WebsiteStatusAdmission, type WebsiteStatusEvidence, type WebsiteStatusPort } from './websiteStatus';

type Spent = Extract<WebsiteStatusEvidence, { phase: 'spent' }>;
type Inputs = Readonly<{
  proof: Omit<Spent, 'observed'>;
  pins: InitialReadPins;
  evidence: InitialReadEvidence;
  deals: DealReadGet;
  relationships: IntakeRelationshipGet;
}>;

export interface WebsiteObservationSource {
  // Bound by the authenticated status route to one immutable, revocable case.
  current(): WebsiteStatusAdmission | null;
  // Independently verify receipt custody, identity, assignment, schema and
  // complete request-scoped collections. Bind both readers to this signal.
  open(signal: AbortSignal): Promise<Inputs | null>;
}

// One per protected status request. Leave three seconds of the 15s browser
// budget for routing and response handling. No timer restarts between reads.
export function createWebsiteObservation(source?: WebsiteObservationSource): WebsiteStatusPort {
  const deadline = performance.now() + 12_000;
  const current = source?.current;
  const open = source?.open;
  const active = () => source && current && open && source.current === current && source.open === open &&
    performance.now() < deadline ? current.call(source) : null;
  return {
    current: active,
    async read(signal) {
      const stop = new AbortController();
      const limit = AbortSignal.any([signal, stop.signal]);
      const expired = new Promise<null>(resolve => limit.addEventListener('abort', () => resolve(null), { once: true }));
      const timer = setTimeout(() => stop.abort(), Math.max(0, deadline - performance.now()));
      async function readOnce(): Promise<Spent | null> {
        const admitted = active();
        if (!source || !open || !admitted?.protected || limit.aborted) return null;
        const inputs = await open.call(source, limit);
        if (!inputs || limit.aborted || active() !== admitted) return null;
        const { proof, pins, evidence, deals, relationships } = inputs;
        const state = { proof, pins, evidence };
        if (!same(state, state) || pins.deal.requestProperty !== 'vpcs_referral_request_id') return null;
        const saved = structuredClone(state);
        const plan = retainedPlan(admitted.review, admitted.reference, proof);
        if (typeof plan === 'string') return null;
        let revision: string | undefined;
        const { forward, reverse } = pins.relationships;
        const labels = new Map([
          [forward.agent, 'Agent'], [forward.customer, 'Customer'],
          [reverse.agent, 'Deal (agent)'], [reverse.customer, 'Deal (customer)'],
        ]);
        // Inspect the exact same payload as the shared reader. Do not normalize
        // away contradictory labels, a changed Deal revision or provider errors.
        function inspect<T extends Pick<Response, 'status' | 'url' | 'headers' | 'redirected' | 'json'>>(
          raw: T, verify: (body: unknown) => void,
        ) {
          return {
            get status() { return raw.status; }, get url() { return raw.url; },
            get redirected() { return raw.redirected; }, get headers() { return raw.headers; },
            async json() {
              check();
              const body: unknown = await raw.json();
              check();
              if (!same(body, body)) throw Error('Status unavailable');
              verify(body);
              return body;
            },
          };
        }
        const scalar = deals.get;
        const links = relationships.get;
        const check = () => {
          if (limit.aborted || active() !== admitted || !same(state, saved) ||
              inputs.proof !== proof || inputs.pins !== pins || inputs.evidence !== evidence ||
              inputs.deals !== deals || deals.get !== scalar || inputs.relationships !== relationships ||
              relationships.get !== links || !deals.isolated || !relationships.isolated ||
              deals.uniqueDealProperty !== pins.deal.requestProperty || !same(deals.boundTarget, proof.target) ||
              !same(relationships.boundTarget, proof.target)) throw Error('Status unavailable');
        };
        check();
        const observed = await readHubSpotInitialObservation(plan, proof.expected, pins, evidence, {
          isolated: deals.isolated, boundTarget: deals.boundTarget, uniqueDealProperty: deals.uniqueDealProperty,
          async get(...args) {
            check();
            const response = await scalar.call(deals, ...args);
            check();
            return { ...response, response: inspect(response.response, body => {
              const { updatedAt } = z.object({ updatedAt: z.iso.datetime() }).parse(body);
              if (revision !== undefined && revision !== updatedAt) throw Error('Deal changed');
              revision = updatedAt;
            }) };
          },
        }, {
          isolated: relationships.isolated, boundTarget: relationships.boundTarget,
          async get(...args) {
            check();
            const response = await links.call(relationships, ...args);
            check();
            return { ...response, response: inspect(response.response, body => {
              const { results } = z.object({ results: z.array(z.object({
                associationTypes: z.array(z.object({ category: z.string(), typeId: z.number(), label: z.string().nullable() })),
              })) }).parse(body);
              for (const row of results) for (const t of row.associationTypes) {
                if (t.category === 'USER_DEFINED' && labels.has(t.typeId) &&
                    labels.get(t.typeId) !== t.label) throw Error('Role changed');
              }
            }) };
          },
        });
        check();
        return observed === 'unverified' ? null : { ...proof, observed };
      }
      try {
        return await Promise.race([readOnce(), expired]);
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
        stop.abort();
      }
    },
  };
}
