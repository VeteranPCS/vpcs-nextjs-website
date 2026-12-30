import { describe, expect, it, vi } from 'vitest';
import { bindPostHogAttribution } from '../posthog-attribution';
import { campaignKeys } from '../campaign';

function sdk() {
  let notify: (id: string) => void;
  const client = {
    unregister: vi.fn(), unregister_for_session: vi.fn(), register: vi.fn(), register_for_session: vi.fn(), get_property: vi.fn(),
    onSessionId: vi.fn((callback: (id: string) => void) => { notify = callback; return vi.fn(); }),
  };
  return { client, start(id: string, cache: unknown) {
    client.get_property.mockReturnValue(cache);
    notify(id);
    return {
      stored: client.register.mock.lastCall?.[0].$client_session_props,
      sent: client.register_for_session.mock.lastCall?.[0],
    };
  } };
}
const props = {
  u: 'https://www.veteranpcs.com/alabama?email=private&utm_campaign=unregistered#secret',
  r: 'https://example.com/private?q=secret',
};

describe('PostHog attribution at the session boundary', () => {
  it('clears old flag inputs and carries six reviewed fields independently of the entry URL', () => {
    const { client, start } = sdk();
    const landing = {
      utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'pcs-guide',
      utm_content: 'hero', utm_term: 'va-loan', utm_id: 'pcs-2026',
    };
    bindPostHogAttribution(client, landing);
    expect(client.unregister.mock.calls.flat()).toEqual([
      '$initial_person_info', '$initial_campaign_params', '$initial_referrer_info',
    ]);
    expect(client.unregister_for_session.mock.calls.flat()).toEqual(expect.arrayContaining(['$referrer', 'gclid', 'ph_keyword']));
    const first = start('1', { sessionId: '1', props });
    expect(first.stored.props).toEqual({ u: 'https://www.veteranpcs.com/alabama', r: 'https://example.com/' });
    expect(first.sent).toMatchObject({ ...landing, $referring_domain: 'example.com' });
    for (const key of campaignKeys) expect(first.sent['$session_entry_' + key]).toEqual(landing[key]);
    expect(JSON.stringify(first)).not.toMatch(/private|secret|unregistered|[?#]/);
    const next = start('2', { sessionId: '2', props });
    expect(next.sent.$referring_domain).toBe('$direct');
    for (const key of campaignKeys) {
      expect(next.sent[key]).toBeNull();
      expect(next.sent['$session_entry_' + key]).toBeNull();
    }
  });

  it('preserves the session acquisition across documents and revalidates stored labels', () => {
    const { client, start } = sdk();
    bindPostHogAttribution(client, { utm_source: 'bing', utm_medium: 'cpc' });
    const result = start('1', { sessionId: '1', props, campaign: { utm_source: 'ig', utm_medium: 'private' } });
    expect(result.sent).toMatchObject({ utm_source: 'ig', $session_entry_utm_source: 'ig', utm_medium: null });
    expect(JSON.stringify(result)).not.toMatch(/bing|private|cpc/);
  });

  it('ignores mismatched SDK caches, credentials and unknown entry paths', () => {
    const { client, start } = sdk();
    bindPostHogAttribution(client, {});
    const old = start('2', { sessionId: '1', props, campaign: { utm_source: 'ig' } });
    expect(old.stored).toEqual({ sessionId: '2', props: { r: '$direct', u: '' }, campaign: {} });
    const { client: other, start: restart } = sdk();
    bindPostHogAttribution(other, {});
    const bad = restart('3', { sessionId: '3', props: {
      u: 'https://www.veteranpcs.com/unknown-private', r: 'https://private@example.com/',
    } });
    expect(bad.stored.props).toEqual({ r: '$direct', u: '' });
  });
});
