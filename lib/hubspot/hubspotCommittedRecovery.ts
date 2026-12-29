import 'server-only';
import { createHubSpotClaimLookup, type ClaimLookupGet } from './hubspotClaimLookup';
import { readHubSpotInitialObservation } from './hubspotInitialReadback';
import { exactObservation } from './intakeReadback';
import { reconcileInterruptedSubmission } from './interruptedSubmission';

type Recovery = Parameters<typeof reconcileInterruptedSubmission>;
type Readback = Parameters<typeof readHubSpotInitialObservation>;
type Settlement = Omit<Extract<Recovery[1]['outcome'], { status: 'committed' }>, 'observed'>;

/** Read-only reconciliation. The independent settlement authority supplies the
 * exact committed receipt, never the observed graph. No grant is available. */
export async function recoverHubSpotCommittedSubmission(
    original: Recovery[0], settlement: Settlement, pins: Readback[2], evidence: Readback[3],
    claims: ClaimLookupGet, native: Recovery[2], deals: Readback[4], associations: Readback[5],
): Promise<'verified' | 'hold'> {
    try {
        const supplied = { original, settlement, pins, evidence };
        if (!exactObservation(supplied, supplied)) return 'hold';
        const snapshot = structuredClone(supplied);
        const { index, native: pin } = snapshot.original;
        const { requestId } = pin;
        const { commit, expected, evidence: marker } = snapshot.settlement;
        if (!exactObservation(settlement, {
            source: 'independent-server', status: 'committed', coverage: 'complete', requestId,
            evidence: marker, commit, expected,
        }) || commit.source !== 'independent-commit' || commit.status !== 'committed' ||
            commit.requestId !== requestId || expected.requestId !== requestId ||
            !exactObservation(expected.original.target, pin.target) ||
            expected.original.retainedBinding !== pin.retainedBinding) return 'hold';

        const key = { requestId, index };
        const readMarker = claims.readMarker;
        const current = () => exactObservation(supplied, snapshot) && claims.readMarker === readMarker &&
            claims.authenticated === true && claims.isolated === true && exactObservation(claims.boundIndex, index);
        const claim = await createHubSpotClaimLookup(key, claims)(key);
        if (!current() || !exactObservation(claim.records, [marker])) return 'hold';
        const saved = JSON.parse(marker);
        if (!exactObservation(saved.native, pin) || !exactObservation(commit, {
            ...saved.claim, requestId, source: 'independent-commit', status: 'committed',
        })) return 'hold';

        const observed = await readHubSpotInitialObservation(
            JSON.parse(commit.retained), expected, pins, evidence, deals, associations,
        );
        if (observed === 'unverified' || !current()) return 'hold';
        const custody = await readMarker.call(claims, requestId);
        if (!current() || !exactObservation(custody, { coverage: 'complete', records: [marker] })) return 'hold';
        const verdict = await reconcileInterruptedSubmission(snapshot.original, {
            custody, claim, outcome: { ...snapshot.settlement, observed },
        }, native, async () => null);
        return current() && verdict === 'verified' ? 'verified' : 'hold';
    } catch {
        return 'hold';
    }
}
