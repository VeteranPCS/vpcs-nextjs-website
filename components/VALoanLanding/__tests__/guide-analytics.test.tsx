// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import posthog from 'posthog-js';
import TrackedCtaLink from '@/components/common/TrackedCtaLink';
import { blogGuideTracking } from '@/lib/blog/contact-link';
import VALoanCta from '../VALoanCta';

vi.mock('posthog-js', () => ({ default: { capture: vi.fn() } }));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) =>
    <a {...props} onClick={event => { event.preventDefault(); props.onClick?.(event); }}>{children}</a>,
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it.each([
  ['va-loan-eligibility-requirements-how-to-know-if-you-qualify-for-the-va-loan', '/va-loan-help#va-expert-matching', 'blog_va_expert_matching'],
  ['prepare-to-pcs-understanding-your-pcs-entitlements-and-benefits', '/how-it-works#how-the-veteranpcs-bonus-works', 'blog_relocation_grant_terms'],
])('captures one private-data-free handoff from %s', (slug, href, id) => {
  window.history.replaceState(null, '', '/blog/' + slug + '?test=private');
  const cta = blogGuideTracking(href, slug);
  if (!cta) throw new Error('Missing guide tracking');
  render(<TrackedCtaLink href={href} cta={cta}>Read more</TrackedCtaLink>);
  fireEvent.click(screen.getByRole('link'));
  expect(posthog.capture).toHaveBeenCalledTimes(1);
  expect(posthog.capture).toHaveBeenCalledWith('cta_clicked', expect.objectContaining({
    cta_id: id, source_page_path: '/blog/' + slug, destination_path: href.split('#')[0],
    content_slug: slug, cta_intent: 'content_navigation',
  }));
});

it('captures the lender introduction click independently of form submission', () => {
  window.history.replaceState(null, '', '/va-loan-help#va-expert-matching');
  render(<VALoanCta id="va_eligibility" href="/contact-lender">Request a VA loan expert introduction</VALoanCta>);
  fireEvent.click(screen.getByRole('link'));
  expect(posthog.capture).toHaveBeenCalledTimes(1);
  expect(posthog.capture).toHaveBeenCalledWith('cta_clicked', expect.objectContaining({
    cta_id: 'va_eligibility', source_page_path: '/va-loan-help', destination_path: '/contact-lender',
    partner_type: 'lender', cta_intent: 'contact_lender',
  }));
});
