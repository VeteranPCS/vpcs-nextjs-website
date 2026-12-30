import { US_STATES } from '@/constants/usStates';
import type { LenderDirectory } from './lenderDirectory';
import type { LenderSelection } from './lenderSelection';

const route = '/contact-lender?';

function selection(value: LenderSelection): LenderSelection {
  if (!value || typeof value !== 'object' || Reflect.ownKeys(value).length !== 2
    || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) throw new Error('Invalid lender choice');
  const alias = Object.getOwnPropertyDescriptor(value, 'alias');
  const state = Object.getOwnPropertyDescriptor(value, 'state');
  if (!alias?.enumerable || typeof alias.value !== 'string' || !state?.enumerable || typeof state.value !== 'string') {
    throw new Error('Invalid lender choice');
  }
  return { alias: alias.value, state: state.value };
}

function card({ byState }: LenderDirectory, { alias, state }: LenderSelection) {
  const slug = US_STATES.find(row => row.code === state)?.slug;
  if (!slug) throw new Error('Invalid lender state');
  const matches = byState[state]?.filter(row => row.alias === alias);
  const lender = matches?.[0];
  if (!lender || matches.length !== 1) throw new Error('Unavailable lender');
  const href = route + new URLSearchParams({ form: 'lender', lender: alias, state: slug });
  return { href, displayName: lender.displayName };
}

export function buildLenderCardLink(directory: LenderDirectory, choice: LenderSelection): string {
  return card(directory, selection(choice)).href;
}

/** Only the canonical local card URL is accepted. A hint cannot act as confirmation. */
export function readLenderCardHint(directory: LenderDirectory, href: string) {
  if (typeof href !== 'string' || !href.startsWith(route)) throw new Error('Invalid lender route');
  const params = new URLSearchParams(href.slice(route.length));
  const state = US_STATES.find(row => row.slug === params.get('state'))?.code;
  const alias = params.get('lender');
  if (!state || !alias) throw new Error('Missing lender choice');
  const current = card(directory, { alias, state });
  if (current.href !== href) throw new Error('Invalid lender link');
  return { requiresConfirmation: true, lender: { alias, state, displayName: current.displayName } } as const;
}

/** Pass only this confirmed public tuple to the current server-side lender resolver. */
export function resolveLenderCardLink(
  directory: LenderDirectory, href: string, confirmed: LenderSelection,
): LenderSelection {
  const { lender } = readLenderCardHint(directory, href);
  const choice = selection(confirmed);
  if (choice.alias !== lender.alias || choice.state !== lender.state) throw new Error('Lender confirmation required');
  return choice;
}
