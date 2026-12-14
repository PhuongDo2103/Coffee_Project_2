import { NextResponse } from 'next/server';
import { getServerSessionUser } from '@/lib/auth/serverAuth';

export async function GET() {
  const user = await getServerSessionUser();
  return NextResponse.json(
    {
      authenticated: Boolean(user),
      user,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
