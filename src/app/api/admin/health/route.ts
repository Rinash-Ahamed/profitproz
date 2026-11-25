import { NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/api-auth'
import { getServiceHealth, withHealthTimeout } from '@/lib/service-health'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 15

const headers = { 'Cache-Control': 'private, no-store, max-age=0' }

export async function GET() {
  try {
    // Keep live account/session-version checks; cached health never bypasses auth.
    const admin = await withHealthTimeout(requireAdminSession)
    if (!admin) return NextResponse.json({ message: 'Admin access is required.' }, { status: 403, headers })
    const report = await getServiceHealth()
    return NextResponse.json(report, { status: report.status === 'healthy' ? 200 : 503, headers })
  } catch {
    return NextResponse.json({ status: 'unavailable', message: 'Health check temporarily unavailable.' }, { status: 503, headers })
  }
}
