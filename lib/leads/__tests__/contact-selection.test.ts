import { describe, expect, it } from 'vitest';
import { US_STATES } from '@/constants/usStates';
import { parseContactSelection } from '../contact-selection';

describe.each(['agent', 'lender'] as const)('%s contact selector', role => {
  it('normalizes all supported state slugs, codes and names without copying arbitrary URL fields', () => {
    for (const { code, slug, name } of US_STATES) {
      for (const state of [code, slug, name]) {
        const query = new URLSearchParams({ form: role, state, fn: 'Fixture', token: 'private', utm_source: 'google' });
        expect(parseContactSelection('?' + query, role)).toEqual({ id: null, state: code, query: '?state=' + slug });
      }
    }
  });
  it('keeps only canonical routing fields and ignores unrelated repeated parameters', () => {
    const id = '001000000000001';
    const result = parseContactSelection(`?fn=Foo&fn=Bar&%69d=${id}&state=TX&sid=spoof&email=example`, role);
    expect(result).toEqual({ id, state: 'TX', query: `?id=${id}&state=texas` });
    expect(parseContactSelection(result?.query ?? '', role)).toEqual(result);
  });
});
