import { normalizeStateCode, normalizeStateSlug } from '@/lib/states';

export const invalidContactLink = 'This contact link is invalid. Choose an agent or lender again from the state directory.';

// One contract for browser submission, website validation and direct service calls.
// Route names are case-sensitive. A second selector (even percent-encoded) is
// ambiguous, so never choose between first-value and last-value interpretations.
export function parseContactSelection(query: string, role: 'agent' | 'lender') {
  if (typeof query !== 'string') return null;
  const params = new URLSearchParams(query);
  for (const key of params.keys()) {
    if (/^(state|id|form)$/i.test(key) && key !== key.toLowerCase()) return null;
  }
  if (['state', 'id', 'form'].some(key => params.getAll(key).length > 1)) return null;
  if (params.has('form') && params.get('form') !== role) return null;
  const id = params.get('id');
  if (id !== null && !/^001[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/.test(id)) return null;
  const rawState = params.get('state');
  if (rawState !== null && !/^[a-zA-Z .-]{1,64}$/.test(rawState)) return null;
  const state = normalizeStateCode(rawState);
  const slug = typeof state === 'string' ? normalizeStateSlug(state) : null;
  if (rawState !== null && !slug) return null;

  // The page may still use display names and approved attribution separately.
  // The action receives neither the original URL nor arbitrary query fields.
  const selected = new URLSearchParams();
  if (id) selected.set('id', id);
  if (slug) selected.set('state', slug);
  return { id, state, query: selected.size ? `?${selected}` : '' };
}
