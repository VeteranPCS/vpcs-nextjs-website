import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureServerEvent, captureServerEventStrict } from '@/lib/posthog-server';
import { logError } from '@/services/loggingService';

vi.mock('@/services/loggingService', () => ({ logError: vi.fn() }));

// Keep the installed SDK real. A capture()/flush() stub hides asynchronous
// preparation of the event and cannot prove delivery completed before return.
const request = vi.fn<typeof fetch>();
const receipt = { distinctId: 'vpcs_test', event: 'lead_conversion_created' };

describe('PostHog server delivery', () => {
  beforeEach(() => {
    request.mockReset().mockResolvedValue(new Response('{}'));
    vi.clearAllMocks();
    vi.stubGlobal('fetch', request);
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'main');
    vi.stubEnv('VPCS_SALESFORCE_PROFILE', 'production');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'test-project-token');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://analytics.example.test');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('discards server events outside production even with an inherited project token', async () => {
    vi.stubEnv('VPCS_SALESFORCE_PROFILE', 'webdev');
    await captureServerEvent(receipt);
    expect(request).not.toHaveBeenCalled();
  });

  it('reports missing production configuration without starting a request', async () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', undefined);
    await expect(captureServerEvent(receipt)).resolves.toBeUndefined();
    expect(request).not.toHaveBeenCalled();
    expect(logError).toHaveBeenCalledTimes(1);
  });

  it('waits for the event transport to finish before returning', async () => {
    let respond!: (value: Response) => void;
    const response = new Promise<Response>(resolve => { respond = resolve; });
    request.mockReturnValueOnce(response);
    let returned = false;
    const pending = captureServerEvent(receipt).then(() => { returned = true; });
    try {
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(request.mock.calls[0]?.[0]).toBe('https://analytics.example.test/batch/');
      expect(returned).toBe(false);
    } finally {
      respond(new Response('{}'));
      await pending;
    }
    expect(returned).toBe(true);
    expect(logError).not.toHaveBeenCalled();
  });

  it('logs a single failed send without leaking event properties or provider details', async () => {
    request.mockRejectedValue(new Error('private response body'));
    await expect(captureServerEvent({
      ...receipt, properties: { form_id: 'contact_agent', email: 'alex@example.com' },
    })).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith('PostHog server capture failed', receipt, expect.any(Error));
    const call = vi.mocked(logError).mock.calls[0];
    expect(call?.[1]).not.toHaveProperty('properties');
    expect(String(call?.[2])).not.toContain('private response body');
  });

  it('isolates a rejected receipt from a concurrent successful delivery', async () => {
    request.mockResolvedValueOnce(new Response('', { status: 503 }));
    const outcomes = await Promise.allSettled([
      captureServerEventStrict(receipt),
      captureServerEventStrict({ ...receipt, distinctId: 'vpcs_other' }),
    ]);
    expect(outcomes.map(item => item.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('aborts a stalled provider after three seconds without retrying', async () => {
    request.mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
    }));
    await captureServerEvent(receipt);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(logError).toHaveBeenCalledTimes(1);
  }, 10_000);
});
