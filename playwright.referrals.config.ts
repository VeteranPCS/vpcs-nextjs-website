import { defineConfig } from '@playwright/test';
import buyers from './playwright.buyers.config';

// One representative route per property state on the existing nine projects.
// Keep the full expanded-consent suite independent of these standard referrals.
export default defineConfig({
  ...buyers,
  testMatch: 'maxwell-referrals.spec.ts',
  grep: [
    /Regional best-places-to-live-near-fort-benning to alabama lender named$/,
    /Regional pcsing-to-eglin-hurlburt-field-northwest-florida-guide to florida agent named$/,
    /Regional pcs-to-fort-benning-2026-guide to georgia agent general$/,
    /Regional what-military-bases-are-in-indiana to indiana lender general$/,
    /Regional pcs-to-barksdale-afb-bossier-city-2026-guide to louisiana agent general$/,
    /Regional offutt-afb-pcs-guide-2025 to nebraska lender named$/,
  ],
});
