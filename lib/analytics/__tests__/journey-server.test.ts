import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('@/lib/posthog-server', () => ({ captureServerEvent: vi.fn() }));
vi.mock('@/services/loggingService', () => ({ logError: vi.fn() }));
import { featureFlags } from '@/lib/feature-flags';
import { buildLeadConversionProperties, captureLeadConversionCreated } from '../server';
import { captureServerEvent } from '@/lib/posthog-server';
const id = '01994000-0000-7000-8000-123456789012';
const input = { formId: 'contact_agent', leadSource: 'Customer', submissionId: '025284ba-b587-4777-b974-123456789012',
  formData: { vpcs_visitor_id: 'vpcs_test_visitor', posthog_session_id: id, session_entry_path: '/california', journey_attribution_version: 1 } };
afterEach(() => { featureFlags.customerJourneyAttributionEnabled = false; vi.clearAllMocks(); });
describe('accepted customer session linkage', () => {
  it.each(['contact_agent', 'contact_lender'])('checks all attribution again on the %s receipt', async formId => {
    const campaign = {
      utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'pcs-guide',
      utm_content: 'hero', utm_term: 'va-loan', utm_id: 'pcs-2026',
    };
    const data = {
      ...input, formId, sourcePagePath: '/alabama?id=private#private',
      formData: {
        ...input.formData,
        first_touch_attribution: { ...campaign, gclid: 'private', utm_extra: 'private' },
        last_touch_attribution: { utm_source: 'ig', utm_term: 'private', landing_page_path: '/agents?fn=private' },
      },
    };
    expect(JSON.stringify(buildLeadConversionProperties(data))).not.toContain('private');
    await captureLeadConversionCreated(data);
    expect(captureServerEvent).toHaveBeenCalledTimes(1);
    expect(captureServerEvent).toHaveBeenCalledWith(expect.objectContaining({
      properties: expect.objectContaining({
        source_page_path: '/alabama', first_touch_attribution: campaign,
        last_touch_attribution: { utm_source: 'ig', landing_page_path: '/agents' },
      }),
    }));
    expect(JSON.stringify(vi.mocked(captureServerEvent).mock.calls)).not.toContain('private');
  });
  it('contains attribution-property construction errors as well as transport errors', async () => {
    const badData = { get first_touch_attribution(): never { throw new Error('unavailable'); } };
    await expect(captureLeadConversionCreated({ ...input, formData: badData })).resolves.toBeUndefined();
    expect(captureServerEvent).not.toHaveBeenCalled();
  });
  it('maps a validated id to the SDK session property on exactly one existing acceptance event', async () => {
    featureFlags.customerJourneyAttributionEnabled = true;
    await captureLeadConversionCreated(input);
    expect(captureServerEvent).toHaveBeenCalledTimes(1);
    expect(captureServerEvent).toHaveBeenCalledWith(expect.objectContaining({ distinctId: 'vpcs_test_visitor',
      event: 'lead_conversion_created', properties: expect.objectContaining({ $session_id: id,
        posthog_session_id: id, session_entry_path: '/california', submission_id: input.submissionId }) }));
  });
  it.each([input.submissionId, '025284ba-b587-4777-b974-e5ebbf0ef6c7'])('retains matching receipt IDs for %s', async submissionId => {
    const formData = { ...input.formData, measurement_version: 2, view_id: id, form_instance_id: id, attempt_id: id };
    await captureLeadConversionCreated({ ...input, submissionId, formData });
    expect(captureServerEvent).toHaveBeenCalledWith(expect.objectContaining({
      properties: expect.objectContaining({ submission_id: submissionId, event_id: submissionId }),
    }));
  });
  it('omits attribution when disabled, malformed, old, or a non-customer form', () => {
    expect(buildLeadConversionProperties(input)).not.toHaveProperty('$session_id');
    featureFlags.customerJourneyAttributionEnabled = true;
    expect(buildLeadConversionProperties({ ...input, formId: 'contact' })).not.toHaveProperty('$session_id');
    expect(buildLeadConversionProperties({ ...input, formData: {} })).not.toHaveProperty('$session_id');
    expect(buildLeadConversionProperties({ ...input, formData: { ...input.formData, posthog_session_id: 'bad' } })).not.toHaveProperty('$session_id');
  });
});
