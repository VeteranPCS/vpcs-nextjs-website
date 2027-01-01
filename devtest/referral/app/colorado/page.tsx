import { referral } from '../../assembly';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default function Page() {
  return referral.colorado();
}
