import { referral } from '../../assembly';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function Page() {
  return referral.page();
}
