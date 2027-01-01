import 'server-only';
import { createHash } from 'node:crypto';
import { exactObservation as same } from '@/lib/hubspot/intakeReadback';
import type { PartnerPort } from './contract';
import { createPartnerActions, type ActionApproval, type PartnerActionSource } from './partnerActions';
import { createPartnerLedgerObserver, type PartnerLedgerObserverInputs } from './partnerLedger';

export type PartnerResumeInputs = Readonly<{
  // Server admission supplies both decisions independently. The browser can
  // supply only the progress command, never the binding or View approval.
  source: Omit<PartnerActionSource, 'observe'>;
  ledger: PartnerLedgerObserverInputs;
  reopen(): ActionApproval | null;
}>;

const denied = Object.freeze({ kind: 'unavailable' } as const);
const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** One cold progress request. No state crosses requests other than the existing
 * verified private entry. A different login must return to a deliberate View.
 * The internal reopen is read-only and its result never leaves this function. */
export function createPartnerResume(input: PartnerResumeInputs, signal: AbortSignal): PartnerPort {
  let used = false;
  return Object.freeze({
    async summary() { return denied; },
    async submit(command) {
      if (used || signal.aborted || command?.action !== 'progress') return denied;
      used = true;
      try {
        const { source, ledger, reopen } = input;
        const { approval, commitOnce, login, assignment, crosswalk, businessDate, now, status } = source;
        const { current, observe, blob, ...original } = ledger;
        const { get } = blob;
        const pins = structuredClone(original);
        const update = structuredClone(approval.call(source));
        const view = structuredClone(reopen.call(input));
        if (!view || !update || !same(command, update.command) ||
          !same(view.command, { action: 'view', version: pins.initialVersion + 1 }) ||
          update.command.version !== view.command.version || !same(update.binding, pins.binding) ||
          !same(view.binding, pins.binding)) return denied;
        const session = digest(pins.binding.session);
        let phase: 'reopen' | 'progress' | 'readback' = 'reopen';
        let previous: { text: string; etag: string } | null = null;

        const active = () => {
          const { current: gate, observe: read, blob: store, ...latest } = ledger;
          return !signal.aborted && input.source === source && input.ledger === ledger && input.reopen === reopen &&
            source.approval === approval && source.commitOnce === commitOnce && source.login === login &&
            source.assignment === assignment && source.crosswalk === crosswalk && source.now === now &&
            source.businessDate === businessDate && source.status === status &&
            gate === current && read === observe && store === blob && blob.get === get && same(pins, latest) &&
            current.call(ledger) === true && same(command, update.command) &&
            same(reopen.call(input), view) && same(approval.call(source), update) && !signal.aborted;
        };
        if (!active()) return denied;

        // Check session provenance on the very bytes the common observer uses.
        // It still validates path, strong ETag, canonical chain, version, exact
        // assignment, physical properties and a stable second private GET.
        const inspect = createPartnerLedgerObserver({
          ...pins, current: active, observe: s => observe.call(ledger, s),
          blob: { async get(path, options) {
            const result = await get.call(blob, path, options);
            if (!active() || !result?.stream || result.statusCode !== 200) throw Error('View unavailable');
            const { etag } = result.blob;
            const bytes = await new Response(result.stream).arrayBuffer();
            if (!active() || bytes.byteLength > 4096 || etag !== result.blob.etag) throw Error('View unavailable');
            const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            const item = JSON.parse(text);
            if (item.reserved.sessionDigest !== session) throw Error('View unavailable');
            if (phase === 'readback') {
              if (item.step !== 'verified-progress' || !previous ||
                JSON.stringify(item.reserved.previous) !== previous.text ||
                item.reserved.priorETagDigest !== digest(previous.etag)) throw Error('Progress unavailable');
            } else {
              if (item.step !== 'verified-view' || (previous &&
                (previous.etag !== etag || previous.text !== text))) throw Error('View unavailable');
              previous = { text, etag };
            }
            return { ...result, stream: new Response(bytes).body };
          } },
        });

        const actions = createPartnerActions({
          login: () => login.call(source), crosswalk: () => crosswalk.call(source),
          assignment: () => assignment.call(source), now: () => now.call(source), status,
          businessDate: at => businessDate.call(source, at), observe: inspect,
          approval: () => active() ? (phase === 'reopen' ? view : update) : null,
          async commitOnce(change, allowed, s) {
            if (phase !== 'progress' || !previous || !same(change.approval, update) ||
              !active() || !allowed()) return 'hold';
            const outcome = await commitOnce.call(source, change, () => active() && allowed(), s);
            if (outcome !== 'committed' || !active() || !allowed()) return 'hold';
            phase = 'readback';
            return 'committed';
          },
        }, signal);
        const prior = await actions.submit(view.command);
        if (prior.kind !== 'viewed' || prior.progress !== null || !previous ||
          prior.referral.version !== view.command.version || !active()) return denied;
        phase = 'progress';
        const result = await actions.submit(update.command);
        return result.kind === 'viewed' && result.progress && active() ? result : denied;
      } catch { return denied; }
    },
  });
}
