import { createDevTestReferralRoutes } from '@/lib/hubspot/devTestReferralRoutes';

// Closed until the protected server composition is independently bound.
export const POST = createDevTestReferralRoutes().reserve;
