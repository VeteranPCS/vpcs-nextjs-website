import type { CaptureResult } from 'posthog-js';
import { describe, expect, it } from 'vitest';
import {
  sanitizePostHogBeforeSendEvent,
  shouldInitializePostHog,
} from '@/lib/analytics/posthog-before-send';

function captureResult(event: string, properties: Record<string, unknown>): CaptureResult {
  return {
    uuid: '00000000-0000-4000-8000-000000000000',
    event,
    properties,
  };
}

describe('PostHog before_send handling', () => {
  it('retains approved campaign values and drops untrusted event, session and person fields', () => {
    const result = sanitizePostHogBeforeSendEvent({
      ...captureResult('$pageview', {
        utm_source: 'google', $session_entry_utm_medium: 'cpc', $session_entry_utm_campaign: 'pcs-guide',
        utm_content: ['private-text'], utm_term: 'private-name', utm_other: 'private',
        gclid: 'private-id', $session_entry_fbclid: 'private-id', $initial_wbraid: 'private-id',
        ph_keyword: 'private-keyword', $session_entry_utm_term: 'private-term',
      }),
      $set: { utm_source: 'google', gbraid: 'private-click', $session_entry_li_fat_id: 'private' },
      $set_once: {
        $initial_utm_campaign: 'pcs-guide', $initial_utm_term: 'private-text',
        $initial_msclkid: 'private-id', $initial_ph_keyword: 'private-keyword',
      },
    }, 'vpcs_test_visitor');
    expect(result?.properties).toEqual({
      utm_source: 'google', $session_entry_utm_medium: 'cpc',
      $session_entry_utm_campaign: 'pcs-guide', vpcs_visitor_id: 'vpcs_test_visitor',
    });
    expect(result?.$set).toEqual({ utm_source: 'google' });
    expect(result?.$set_once).toEqual({ $initial_utm_campaign: 'pcs-guide' });
  });

  it('retains the required anonymous distinct id in a real guide event envelope', () => {
    const id = 'vpcs_d8a351ef-9f74-43bc-826a-6111857758b5';
    const result = sanitizePostHogBeforeSendEvent(captureResult('guide_download_started', {
      distinct_id: id, $device_id: '01912345-6789-7123-8123-123456789012',
      guide_id: 'va_loan_guide', email: 'private@example.com',
    }), id);
    expect(result?.properties.distinct_id).toBe(id);
    expect(result?.properties.vpcs_visitor_id).toBe(id);
    expect(result?.properties.$device_id).toBe('01912345-6789-7123-8123-123456789012');
    expect(result?.properties.email).toBeUndefined();
  });

  it('handles entry aliases and nested initials without exposing referrers, query values or click IDs', () => {
    const event = captureResult('$pageview', {
      $entry_utm_source: 'Google', $entry_utm_campaign: 'private-name', $entry_utm_term: 'private',
      $entry_url: '/?id=private', $entry_referrer: '/?q=private', $entry_pathname: '/alabama?id=private',
      $session_entry_referring_domain: 'www.example.org/?id=private', $initial_ph_keyword: 'private',
      $entry_gclid: 'private', $initial_session_entry_fbclid: 'private', $initial_$entry_utm_content: 'private',
    });
    expect(sanitizePostHogBeforeSendEvent(event, 'vpcs_test_visitor')?.properties).toEqual({
      $entry_utm_source: 'google', $entry_pathname: '/alabama', vpcs_visitor_id: 'vpcs_test_visitor',
    });
  });

  it('sanitizes normal events with path-only URL metadata and visitor id', () => {
    const result = sanitizePostHogBeforeSendEvent(
      captureResult('$pageview', {
        $current_url: 'https://www.veteranpcs.com/contact-agent?email=alex@example.com',
        $referrer: 'https://www.google.com/search?q=pcs+move',
        $initial_current_url: 'https://www.veteranpcs.com/contact-agent?phone=5555551212',
        $initial_referrer: 'https://www.google.com/search?q=raw',
        email: 'alex@example.com',
        source_page_path: '/contact-agent?email=alex@example.com',
        safe_flag: true,
      }),
      'vpcs_test_visitor',
    );

    expect(result?.properties).toEqual({
      source_page_path: '/contact-agent',
      safe_flag: true,
      $pathname: '/contact-agent',
      $referring_domain: 'google.com',
      $initial_pathname: '/contact-agent',
      $initial_referring_domain: 'google.com',
      vpcs_visitor_id: 'vpcs_test_visitor',
    });
  });

  it.each(['/unknown/fixture%40example.org', '/private-label', '//external.test/blog', '/bad%252Fpath'])(
    'drops unregistered paths from events, aliases, exceptions and both kinds of person update (%s)', path => {
      const fields = {
        $current_url: path, $pathname: '/blog', $initial_current_url: path, $initial_pathname: path,
        $referrer: path, $initial_referrer: path, $entry_pathname: path, $session_entry_pathname: path, $prev_pageview_pathname: path,
        $referring_path: path, source_page_path: path, destination_path: path,
        first_touch_attribution: { landing_page_path: path, utm_source: 'google' },
      };
      const result = sanitizePostHogBeforeSendEvent({
        ...captureResult('$pageview', fields), $set: fields, $set_once: fields,
      }, 'vpcs_test_visitor');
      const clean = { first_touch_attribution: { utm_source: 'google' } };
      expect(result?.properties).toEqual({ ...clean, vpcs_visitor_id: 'vpcs_test_visitor' });
      expect(result?.$set).toEqual(clean);
      expect(result?.$set_once).toEqual(clean);
    },
  );

  it('keeps only a domain for external referrals, even on matching public paths', () => {
    const fields = {
      $referrer: 'https://example.org/contact-agent?fn=private',
      $initial_referrer: 'https://user:secret@example.com/blog',
      $current_url: 'https://www.veteranpcs.com/blog/page/2?fn=private',
      $referring_path: '/alabama',
      $initial_referring_domain: 'fixture%40example.org',
    };
    const result = sanitizePostHogBeforeSendEvent(captureResult('$pageview', fields), 'vpcs_test_visitor');
    expect(result?.properties).toEqual({
      $pathname: '/blog/page/2', $referring_domain: 'example.org', vpcs_visitor_id: 'vpcs_test_visitor',
    });
  });

  it('sanitizes SDK top-level person updates as well as event properties', () => {
    const original = {
      ...captureResult('guide_download_started', { guide_id: 'va_loan_guide' }),
      $set_once: {
        $initial_current_url: 'http://127.0.0.1:3100/pcs-resources?private_query=do-not-record-this',
        $current_url: 'http://127.0.0.1:3100/pcs-resources?email=private@example.com',
        $initial_referrer: 'https://www.google.com/search?q=private-search',
        email: 'private@example.com',
        first_name: 'PrivateGivenName',
        safe_flag: true,
      },
      $set: {
        $referrer: 'https://www.veteranpcs.com/blog?phone=5555551212',
        $pathname: '/pcs-resources?private_query=do-not-record-this',
        phone: '5555551212',
        message: 'Private free text',
        lead_source: 'VA Loan Guide',
      },
    };
    const result = sanitizePostHogBeforeSendEvent(original, 'vpcs_test_visitor');
    expect(result?.$set_once).toEqual({ $initial_pathname: '/pcs-resources', $pathname: '/pcs-resources', $initial_referring_domain: 'google.com', safe_flag: true });
    expect(result?.$set).toEqual({ $referring_path: '/blog', $pathname: '/pcs-resources', lead_source: 'VA Loan Guide' });
    expect(result?.properties.guide_id).toBe('va_loan_guide');
    expect(original.$set_once.$initial_current_url).toContain('do-not-record-this');
    for (const privateValue of ['do-not-record-this', 'private@example.com', 'PrivateGivenName', 'private-search', '5555551212', 'Private free text']) expect(JSON.stringify(result)).not.toContain(privateValue);
  });

  it('does not skip person-update sanitization when an event lacks properties', () => {
    const event = { event: '$set', uuid: 'test', $set: { email: 'private@example.com', safe_flag: true } } as unknown as CaptureResult;
    const result = sanitizePostHogBeforeSendEvent(event, 'vpcs_test_visitor');
    expect(result?.$set).toEqual({ safe_flag: true });
    expect(result?.properties.vpcs_visitor_id).toBe('vpcs_test_visitor');
  });

  it('uses exception-specific sanitization for valid exception events', () => {
    const result = sanitizePostHogBeforeSendEvent(
      captureResult('$exception', {
        $current_url: 'https://www.veteranpcs.com/contact-agent?email=alex@example.com',
        $referrer: 'https://www.veteranpcs.com/?phone=5555551212',
        $lib: 'web',
        $exception_level: 'error',
        $exception_values: ['Bad email alex@example.com at https://www.veteranpcs.com/foo?bar=baz'],
        $exception_list: [
          {
            type: 'Error',
            value: 'Bad email alex@example.com at https://www.veteranpcs.com/foo?bar=baz',
            stacktrace: {
              frames: [
                {
                  filename: 'https://www.veteranpcs.com/_next/static/chunks/app.js?bar=baz',
                  function: 'render',
                  lineno: 10,
                  colno: 2,
                  in_app: true,
                },
              ],
            },
          },
        ],
      }),
      'vpcs_test_visitor',
    );

    expect(result).not.toBeNull();
    expect(result?.properties.$current_url).toBeUndefined();
    expect(result?.properties.$referrer).toBeUndefined();
    expect(result?.properties.$pathname).toBe('/contact-agent');
    expect(result?.properties.$referring_path).toBe('/');
    expect(result?.properties.vpcs_visitor_id).toBe('vpcs_test_visitor');
    expect(result?.properties.$exception_values).toEqual([
      'Bad email [redacted_email] at [redacted_url]',
    ]);

    const exceptionList = result?.properties.$exception_list as Array<Record<string, unknown>> | undefined;
    expect(exceptionList).toHaveLength(1);
    const exception = exceptionList?.[0];
    if (!exception) throw new Error('Expected sanitized exception');

    expect(exception.value).toBe('Bad email [redacted_email] at [redacted_url]');
  });

  it('drops exception events without a valid exception list', () => {
    const result = sanitizePostHogBeforeSendEvent(
      captureResult('$exception', {
        $lib: 'web',
        $exception_level: 'error',
      }),
      'vpcs_test_visitor',
    );

    expect(result).toBeNull();
  });

  it('gates browser initialization to production hosts unless local capture is explicit', () => {
    expect(shouldInitializePostHog('www.veteranpcs.com')).toBe(true);
    expect(shouldInitializePostHog('veteranpcs.com')).toBe(true);
    expect(shouldInitializePostHog('WWW.VETERANPCS.COM')).toBe(true);
    expect(shouldInitializePostHog('127.0.0.1')).toBe(false);
    expect(shouldInitializePostHog('localhost')).toBe(false);
    expect(shouldInitializePostHog('preview.veteranpcs.com')).toBe(false);
    expect(shouldInitializePostHog('127.0.0.1', { enableLocalCapture: true })).toBe(true);
    expect(shouldInitializePostHog('localhost', { enableLocalCapture: true })).toBe(true);
  });

  it('keeps experiment exposure and flag properties, which the A/B analysis depends on', () => {
    const viewId = '01994000-0000-7000-8000-123456789012';
    const exposure = sanitizePostHogBeforeSendEvent(captureResult('$feature_flag_called', {
      $feature_flag: 'desktop-contact-agent-v2',
      $feature_flag_response: 'test',
      '$feature/desktop-contact-agent-v2': 'test',
      contact_agent_experiment_view_id: viewId,
      $current_url: 'https://www.veteranpcs.com/contact-agent?fn=Private&id=partner',
    }), 'vpcs_test_visitor');
    expect(exposure?.properties).toMatchObject({
      $feature_flag: 'desktop-contact-agent-v2',
      $feature_flag_response: 'test',
      '$feature/desktop-contact-agent-v2': 'test',
      contact_agent_experiment_view_id: viewId,
      $pathname: '/contact-agent',
    });
    const started = sanitizePostHogBeforeSendEvent(captureResult('form_started', {
      form_id: 'contact_agent', '$feature/desktop-contact-agent-v2': 'control', $active_feature_flags: ['desktop-contact-agent-v2'],
    }), 'vpcs_test_visitor');
    expect(started?.properties['$feature/desktop-contact-agent-v2']).toBe('control');
    const experimentStart = sanitizePostHogBeforeSendEvent(captureResult('contact_agent_experiment_form_started', {
      form_id: 'contact_agent', contact_agent_experiment_view_id: viewId,
    }), 'vpcs_test_visitor');
    expect(experimentStart?.properties.contact_agent_experiment_view_id).toBe(viewId);
  });
});
