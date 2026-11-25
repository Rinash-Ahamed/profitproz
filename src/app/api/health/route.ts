import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

/** Public liveness only; service details require an admin session. */
export async function GET() {
  return NextResponse.json({ status: 'up' }, { headers: { 'Cache-Control': 'no-store, max-age=0' } })
}
