import 'server-only';
import { createDevTestReferralRoutes } from '@/lib/hubspot/devTestReferralRoutes';

// The isolated server assembler may supply the reviewed DevTestReferralRuntime here.
// Both functions must share durable custody across separately bundled Node handlers.
export const posts = createDevTestReferralRoutes();
