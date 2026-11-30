'use client'

import { Settings2 } from 'lucide-react'
import { ANALYTICS_SETTINGS_EVENT } from '@/lib/google-analytics'

export function AnalyticsPreferencesButton() {
  return <button type="button" onClick={() => window.dispatchEvent(new Event(ANALYTICS_SETTINGS_EVENT))} className="inline-flex items-center gap-2 rounded-lg border border-zinc-600 px-4 py-2.5 text-sm text-ink hover:bg-zinc-800">
    <Settings2 size={16} aria-hidden="true" />Analytics preferences
  </button>
}
