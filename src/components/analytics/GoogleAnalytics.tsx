'use client'

import { useEffect, useRef, useState } from 'react'
import Script from 'next/script'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Check, Settings2, ShieldCheck } from 'lucide-react'
import { PortalActionButton } from '@/components/ui/PortalActionButton'
import {
  ANALYTICS_CONSENT_KEY, ANALYTICS_SETTINGS_EVENT, GA_MEASUREMENT_ID,
  initializeGoogleAnalytics, isAnalyticsHost, isPublicAnalyticsPage, readAnalyticsConsent,
  resetAnalyticsPage, saveAnalyticsConsent, setAnalyticsEnabled, trackPublicPage, type AnalyticsConsent,
} from '@/lib/google-analytics'

export function GoogleAnalytics({ production }: { production: boolean }) {
  const pathname = usePathname()
  const currentPath = useRef(pathname)
  currentPath.current = pathname
  const [consent, setConsent] = useState<AnalyticsConsent>(null)
  const [ready, setReady] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [liveHost, setLiveHost] = useState(false)
  const publicPage = isPublicAnalyticsPage(pathname)

  useEffect(() => {
    setConsent(readAnalyticsConsent())
    setLiveHost(isAnalyticsHost(window.location.hostname))
    setReady(true)
    const open = () => setSettingsOpen(true)
    const sync = (event: StorageEvent) => {
      if (event.key !== ANALYTICS_CONSENT_KEY && event.key !== null) return
      const value = readAnalyticsConsent()
      setAnalyticsEnabled(value === 'granted' && isPublicAnalyticsPage(window.location.pathname))
      setConsent(value)
      if (value !== 'granted') window.location.reload()
    }
    window.addEventListener(ANALYTICS_SETTINGS_EVENT, open)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(ANALYTICS_SETTINGS_EVENT, open)
      window.removeEventListener('storage', sync)
    }
  }, [])

  useEffect(() => {
    const allowed = production && liveHost && publicPage && consent === 'granted'
    setAnalyticsEnabled(allowed)
    if (allowed) trackPublicPage(pathname)
    else resetAnalyticsPage()
  }, [consent, liveHost, pathname, production, publicPage])

  useEffect(() => {
    // Leave the analytics document behind before entering a private route.
    const navigate = (event: MouseEvent) => {
      if (!production || !liveHost || consent !== 'granted' || event.defaultPrevented || event.button !== 0
        || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      const anchor = event.target instanceof Element ? event.target.closest('a') : null
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return
      const url = new URL(anchor.href, window.location.href)
      if (url.origin === window.location.origin && !isPublicAnalyticsPage(url.pathname)) {
        setAnalyticsEnabled(false)
        event.preventDefault()
        window.location.assign(url.href)
      }
    }
    document.addEventListener('click', navigate, true)
    return () => document.removeEventListener('click', navigate, true)
  }, [consent, liveHost, production])

  function choose(value: 'granted' | 'denied') {
    saveAnalyticsConsent(value)
    setConsent(value)
    setSettingsOpen(false)
  }

  if (!ready || !publicPage) return null
  return <>
    {production && liveHost && consent === 'granted' && (
      <Script id="profitpro-google-analytics" src={`https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`}
        strategy="afterInteractive" onReady={() => initializeGoogleAnalytics(currentPath.current)} />
    )}
    {(consent === null || settingsOpen) && (
      <section aria-label="Analytics preferences" className="fixed inset-x-3 bottom-3 z-[190] mx-auto max-w-3xl rounded-xl border border-zinc-700 bg-zinc-950 p-4 shadow-xl sm:p-5">
        <div className="flex items-center gap-2 text-sm font-semibold text-ink"><ShieldCheck size={17} className="text-[#66B159]" aria-hidden="true" />Analytics preferences</div>
        <p className="mt-2 text-sm leading-relaxed text-sub">May we use Google Analytics cookies to understand visits to our public pages? You can decline and still use the site. Change your choice anytime in the footer.{' '}<Link href="/privacy-policy#cookie-policy" className="text-[#a2d495] underline">Cookie policy</Link></p>
        <div className="mt-4 flex flex-wrap gap-3">
          <PortalActionButton onClick={() => choose('denied')} className="rounded-lg border border-zinc-600 px-4 py-2.5 text-sm text-ink hover:bg-zinc-800"><Settings2 size={16} aria-hidden="true" />Decline analytics</PortalActionButton>
          <PortalActionButton onClick={() => choose('granted')} className="rounded-lg border border-[#66B159] bg-[#66B159]/15 px-4 py-2.5 text-sm text-ink hover:bg-[#66B159]/25"><Check size={16} aria-hidden="true" />Accept analytics</PortalActionButton>
        </div>
      </section>
    )}
  </>
}
