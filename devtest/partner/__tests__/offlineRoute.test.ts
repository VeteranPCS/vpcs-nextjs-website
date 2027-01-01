import { describe, expect, it, vi } from 'vitest';
import { offlineRoute, endpoint } from '../offlineRoute';
import type { PartnerPort } from '../contract';

vi.mock('server-only', () => ({}));

describe('offline HTTP boundary', () => {
  const port = (): PartnerPort => ({
    summary: vi.fn(async () => ({kind: 'unavailable' as const})),
    submit: vi.fn(async () => ({kind: 'unavailable' as const})),
  });
  const headers = {'content-type':'application/json', origin: new URL(endpoint).origin, 'sec-fetch-site':'same-origin'};
  const body = JSON.stringify({action:'view',version:1});
  it.each([
    new Request(endpoint + '?action=view', {headers}),
    new Request(endpoint, {method:'POST',body,headers:{...headers,origin:'https://elsewhere.example.test'}}),
    new Request(endpoint, {method:'POST',body,headers:{...headers,'sec-fetch-site':'cross-site'}}),
    new Request(endpoint, {method:'POST',body,headers:{...headers,'content-type':'text/plain'}}),
    new Request(endpoint, {method:'POST',body:'',headers}),
    new Request(endpoint, {method:'PUT',body,headers}),
  ])('rejects before the synthetic transition %#',async request => {
    const session = port();
    const res = await offlineRoute(session)(request);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({kind: 'unavailable'});
    expect(session.submit).not.toHaveBeenCalled();
    expect(session.summary).not.toHaveBeenCalled();
  });
  it('does not return an unexpected detail response on GET',async () => {
    const session = port();
    vi.mocked(session.summary).mockResolvedValueOnce({
      kind:'viewed',customer:{name:'Alex Example',email:'alex@example.test',phone:'555-0100'},
      referral:{label:'Agent referral',city:'Boulder',state:'CO',version:2},progress:null,attemptDate:'2027-01-07', viewedAt:'2027-01-04T20:30:00.000Z',
    });
    const res=await offlineRoute(session)(new Request(endpoint, {headers}));
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual({kind:'unavailable'});
    expect(session.submit).not.toHaveBeenCalled();
  });
});
