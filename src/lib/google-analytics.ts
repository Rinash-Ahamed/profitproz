export const GA_MEASUREMENT_ID = 'G-6DXNW1W4TR'
export const ANALYTICS_CONSENT_KEY = 'profitpro:analytics-consent:v1'
export const ANALYTICS_SETTINGS_EVENT = 'profitpro:analytics-settings'
export type AnalyticsConsent = 'granted' | 'denied' | null

const publicPages: Record<string, string> = {
  '/': 'ProfitPro', '/about': 'About ProfitPro', '/contact': 'Contact ProfitPro',
  '/revenue': 'Revenue Management', '/onboarding': 'OTA Onboarding', '/privacy-policy': 'Privacy Policy',
}
type AnalyticsWindow = Window & {
  dataLayer?: unknown[]
  gtag?: (...args: unknown[]) => void
  'ga-disable-G-6DXNW1W4TR'?: boolean
}
let initialized = false
let lastPage = ''

export function isPublicAnalyticsPage(pathname: string) {
  return Object.hasOwn(publicPages, pathname)
}

export function isAnalyticsHost(hostname: string) {
  return hostname === 'profitproz.com' || hostname === 'www.profitproz.com'
}

export function readAnalyticsConsent(): AnalyticsConsent {
  try {
    const value = localStorage.getItem(ANALYTICS_CONSENT_KEY)
    return value === 'granted' || value === 'denied' ? value : null
  } catch { return null }
}

export function setAnalyticsEnabled(enabled: boolean) {
  const target = window as AnalyticsWindow
  target['ga-disable-G-6DXNW1W4TR'] = !enabled
}

export function saveAnalyticsConsent(value: Exclude<AnalyticsConsent, null>) {
  try { localStorage.setItem(ANALYTICS_CONSENT_KEY, value) } catch {
    // Unload the tracker even when the browser cannot persist an opt-out.
    if (value === 'denied') setAnalyticsEnabled(false)
  }
  setAnalyticsEnabled(value === 'granted')
  if (value === 'denied') {
    // Clear only GA cookies, not authentication or other application data.
    for (const cookie of document.cookie.split(';')) {
      const name = cookie.trim().split('=')[0]
      if (!/^_ga(?:_|$)/.test(name)) continue
      for (const domain of ['', `; Domain=${window.location.hostname}`, '; Domain=profitproz.com']) {
        document.cookie = `${name}=; Max-Age=0; Path=/${domain}; SameSite=Lax; Secure`
      }
    }
    if (initialized) window.location.reload()
  }
}

export function trackPublicPage(pathname: string) {
  if (!initialized || !isPublicAnalyticsPage(pathname) || pathname !== window.location.pathname
    || !isAnalyticsHost(window.location.hostname) || readAnalyticsConsent() === 'denied') return
  if (lastPage === pathname) return
  lastPage = pathname
  const target = window as AnalyticsWindow
  setAnalyticsEnabled(true)
  const page = { page_location: `${window.location.origin}${pathname}`, page_title: publicPages[pathname], page_referrer: '' }
  // Never pass query strings, fragments, form values or account identifiers.
  target.gtag?.('set', page)
  target.gtag?.('event', 'page_view', { ...page, send_to: GA_MEASUREMENT_ID })
}

export function initializeGoogleAnalytics(pathname: string) {
  if (!isPublicAnalyticsPage(pathname) || pathname !== window.location.pathname
    || !isAnalyticsHost(window.location.hostname) || readAnalyticsConsent() === 'denied') return
  const target = window as AnalyticsWindow
  setAnalyticsEnabled(true)
  if (!initialized) {
    target.dataLayer = target.dataLayer || []
    target.gtag = function () { target.dataLayer!.push(arguments) }
    target.gtag('consent', 'default', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' })
    target.gtag('js', new Date())
    target.gtag('config', GA_MEASUREMENT_ID, {
      send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false,
      page_location: `${window.location.origin}${pathname}`, page_title: publicPages[pathname], page_referrer: '',
    })
    initialized = true
  }
  trackPublicPage(pathname)
}

export function resetAnalyticsPage() { lastPage = '' }
