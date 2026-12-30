// Compile the same reviewed rollout into the server and browser bundles.
// Keep national navigation independent of the state-by-state rollout.
export function buyerMarketEnabled(stateSlug: string): boolean {
  const markets = (process.env.NEXT_PUBLIC_BUYER_MARKETS ?? '').split(',').map(s => s.trim());
  return /^[a-z]+(?:-[a-z]+)*$/.test(stateSlug) &&
    (markets.includes(stateSlug) || markets.includes('all'));
}

// A single installation can serve buyers in two states. Never enable only half
// the choice. Regional/state roundups do not determine a buyer's property state.
const borderArticles = new Map<string, string[]>([
  ['best-places-to-live-near-fort-benning', ['georgia', 'alabama']],
  ['living-near-fort-benning-local-guide', ['georgia', 'alabama']],
  ['pcs-to-fort-benning-2026-guide', ['georgia', 'alabama']],
  ['pcs-to-fort-leavenworth-complete-guide-for-military-families', ['kansas', 'missouri']],
  ['pcs-to-walter-reed-bethesda-2026-neighborhoods-bah', ['maryland', 'virginia']],
  ['pcs-to-portsmouth-naval-shipyard-2026-guide', ['maine', 'new-hampshire']],
  ['pcs-to-fort-bliss-el-paso-2026-guide', ['texas', 'new-mexico']],
  ['complete-fort-campbell-pcs-guide', ['kentucky', 'tennessee']],
]);

export function buyerStates(slug: string, subject: string | null): string[] {
  const markets = borderArticles.get(slug) ?? (subject ? [subject] : []);
  return markets.every(buyerMarketEnabled) ? markets : [];
}

export function relatedBorderGuides(state: string) {
  return Array.from(borderArticles)
    .filter(([, markets]) => markets.includes(state) && markets.every(buyerMarketEnabled))
    .map(([slug]) => slug);
}

// Check the final union as well as the curated list. A legacy registry or
// manual subject mapping may independently reference the same border URL.
export function availableToBuyers(slug: string) {
  return !borderArticles.has(slug) || buyerStates(slug, null).length > 0;
}
