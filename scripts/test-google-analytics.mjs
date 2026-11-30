import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const source = readFileSync('src/lib/google-analytics.ts', 'utf8')
const storage = new Map()
const deletedCookies = []
let reloads = 0
const document = {
  get cookie() { return '_ga=example; _ga_TEST=example; profitpro_session=private' },
  set cookie(value) { deletedCookies.push(value) },
}
const window = { location: {
  origin: 'https://www.profitproz.com', hostname: 'www.profitproz.com', pathname: '/contact',
  href: 'https://www.profitproz.com/contact?email=private@example.invalid#private', reload: () => { reloads++ },
} }
const exports = {}
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports, window, document, Date,
  localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
})
const api = exports
for (const path of ['/login', '/admin', '/staff', '/api/health', '/admin/tasks', '/contact?email=x', '/constructor', '/toString']) {
  assert.equal(api.isPublicAnalyticsPage(path), false)
}
assert.equal(api.isPublicAnalyticsPage('/contact'), true)
for (const host of ['localhost', 'preview.vercel.app', 'profitproz.com.attacker.invalid']) assert.equal(api.isAnalyticsHost(host), false)
assert.equal(api.isAnalyticsHost('profitproz.com'), true)
assert.equal(api.readAnalyticsConsent(), null)
api.saveAnalyticsConsent('denied')
api.initializeGoogleAnalytics('/contact')
assert.equal(window.dataLayer, undefined)
assert.equal(window['ga-disable-G-6DXNW1W4TR'], true)
assert.ok(deletedCookies.every((cookie) => cookie.startsWith('_ga')))
assert.ok(!deletedCookies.some((cookie) => cookie.includes('profitpro_session')))
storage.clear()
window.location.hostname = 'localhost'
api.initializeGoogleAnalytics('/contact')
assert.equal(window.dataLayer, undefined, 'Localhost excluded with no saved preference')
window.location.hostname = 'www.profitproz.com'
api.initializeGoogleAnalytics('/contact')
assert.ok(window.dataLayer, 'Public production host tracks by default without saving assumed consent')
assert.equal(storage.size, 0, 'Default tracking must not fabricate a saved visitor choice')
const commands = () => window.dataLayer.map((args) => Array.from(args))
const consent = commands().find((command) => command[0] === 'consent')[2]
assert.equal(consent.analytics_storage, 'granted')
assert.equal(consent.ad_storage, 'denied')
assert.equal(consent.ad_personalization, 'denied')
const config = commands().find((command) => command[0] === 'config')[2]
assert.equal(config.send_page_view, false)
assert.equal(config.allow_google_signals, false)
assert.equal(config.allow_ad_personalization_signals, false)
assert.equal(config.page_location, 'https://www.profitproz.com/contact')
assert.equal(config.page_referrer, '')
assert.equal(commands().filter((command) => command[1] === 'page_view').length, 1)
api.initializeGoogleAnalytics('/contact')
api.trackPublicPage('/contact')
assert.equal(commands().filter((command) => command[1] === 'page_view').length, 1, 'No duplicate initial view')
window.location.pathname = '/revenue'
api.trackPublicPage('/revenue')
assert.equal(commands().filter((command) => command[1] === 'page_view').length, 2)
window.location.pathname = '/admin'
api.trackPublicPage('/admin')
api.initializeGoogleAnalytics('/admin')
assert.equal(commands().filter((command) => command[1] === 'page_view').length, 2)
api.trackPublicPage('/contact')
assert.equal(commands().filter((command) => command[1] === 'page_view').length, 2, 'Stale callback cannot track a previous route')
assert.ok(!JSON.stringify(commands()).includes('private'))
assert.ok(!JSON.stringify(commands()).includes('?'))
assert.ok(!JSON.stringify(commands()).includes('#'))
api.saveAnalyticsConsent('denied')
assert.equal(reloads, 1, 'Withdrawal unloads third-party event listeners')
assert.equal(window['ga-disable-G-6DXNW1W4TR'], true)
window.location.pathname = '/about'
api.trackPublicPage('/about')
assert.equal(commands().filter((command) => command[1] === 'page_view').length, 2)
console.log('PASS Default-on analytics, prior opt-out honored, public-route/host allowlists, duplicate suppression, redaction and withdrawal without touching session cookies')

const component = readFileSync('src/components/analytics/GoogleAnalytics.tsx', 'utf8')
assert.ok(component.includes("production && liveHost && consent !== 'denied'"))
assert.ok(component.includes('{settingsOpen && ('))
assert.ok(!component.includes('consent === null || settingsOpen'))
assert.ok(component.includes("strategy=\"afterInteractive\""))
assert.ok(component.includes("document.addEventListener('click', navigate, true)"))
assert.ok(component.includes('window.location.assign(url.href)'))
assert.ok(component.includes("window.addEventListener('storage', sync)"))
assert.ok(component.includes('Turn off analytics') && component.includes('Keep analytics on'))
const layout = readFileSync('src/app/layout.tsx', 'utf8')
assert.ok(!layout.includes('@vercel/analytics'))
assert.ok(layout.includes("process.env.VERCEL_ENV !== 'preview'"))
const packages = JSON.parse(readFileSync('package.json', 'utf8'))
assert.equal(packages.dependencies['@vercel/analytics'], undefined)
assert.equal(packages.dependencies.firebase, undefined, 'No full Firebase browser SDK needed')
const configModule = { exports: {} }
vm.runInNewContext(readFileSync('next.config.js', 'utf8'), { module: configModule, process: { env: { NODE_ENV: 'production' } } })
const headers = await configModule.exports.headers()
const csp = headers.find((entry) => entry.source === '/(.*)').headers.find((header) => header.key === 'Content-Security-Policy').value
assert.ok(csp.includes('https://www.googletagmanager.com'))
assert.ok(csp.includes('https://*.google-analytics.com'))
assert.ok(!csp.includes('doubleclick') && !csp.includes('unsafe-eval'))
console.log('PASS Production/preview gates, delayed script, private-route document boundary, preference controls, Vercel removal and CSP restrictions')
console.log('No real Google requests, cookies, browser storage, accounts or production data accessed.')
