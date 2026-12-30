import 'server-only';
import { createReferral } from './referral';

// Only the isolated server assembler supplies a request-scoped source here.
// No default authority, environment switch or client-controlled admission.
export const referral = createReferral();
