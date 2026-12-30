import { referral } from '../../../assembly';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return referral.portrait();
}
