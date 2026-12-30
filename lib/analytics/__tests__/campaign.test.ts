import { describe, expect, it } from 'vitest';
import { campaignKeys, isInternalReferrer, maskedQueryKeys, readCampaign, safeCampaignValue } from '../campaign';

describe('shared manual campaign vocabulary', () => {
  it('decodes once and canonicalizes approved labels without forwarding unrelated information', () => {
    expect(readCampaign('?utm_source=ChatGPT.com&utm_medium=Social&UTM_CAMPAIGN=ALABAMA-military-bases'
      + '&utm_id=pcs-2026&utm_term=VA%20loan&utm_content=link_in_bio&fbclid=abc&email=a%40b.com')).toEqual({
      utm_source: 'chatgpt.com', utm_medium: 'social', utm_campaign: 'alabama-military-bases',
      utm_id: 'pcs-2026', utm_term: 'va loan', utm_content: 'link_in_bio',
    });
    expect(readCampaign('?utm_source=hs_email&utm_medium=email')).toEqual({ utm_source: 'hs_email', utm_medium: 'email' });
  });

  it.each(campaignKeys)('rejects arbitrary data and ambiguous %s fields', key => {
    for (const value of [
      '', 'Jane', 'jane.smith', 'abc123', '90210', '5551234567', 'a@example.com', 'https://google.com',
      'google#name', 'google&email=1', 'google\n', ' google', 'a'.repeat(120), ['ig'], {}, null,
    ]) expect(safeCampaignValue(key, value)).toBeUndefined();
    expect(readCampaign('?' + key + '=google&' + key.toUpperCase() + '=social&' + key + '=pcs')).toEqual({});
  });

  it('rejects lookalikes, repeated keys, unknown fields and double encoding', () => {
    expect(readCampaign('?utm_source=google&%75tm_source=google&utm_term=%2570cs&__proto__=foo'
      + '&constructor=foo&utm_campaign=pcs%26private&utm_medium=google&utm_token=google')).toEqual({});
  });

  it('masks literal keys in the SDK independently of the trusted campaign fields', () => {
    const search = '?utm_source=IG&UTM_Source=facebook&utm_medium=social&utm_id=123&%74oken=private&other=secret';
    const masked = maskedQueryKeys(search);
    expect(masked).toEqual(expect.arrayContaining(['utm_source', 'UTM_Source', 'utm_id', '%74oken', 'other', 'fn', 'email']));
    expect(masked).toContain('utm_medium');
    expect(JSON.stringify(masked)).not.toMatch(/secret|private|facebook/);
  });

  it('treats the apex and its subdomains as internal', () => {
    for (const url of ['https://veteranpcs.com/', 'https://blog.veteranpcs.com./']) expect(isInternalReferrer(url)).toBe(true);
    for (const url of ['', 'https://notveteranpcs.com', 'https://veteranpcs.com.example']) expect(isInternalReferrer(url)).toBe(false);
  });
});
