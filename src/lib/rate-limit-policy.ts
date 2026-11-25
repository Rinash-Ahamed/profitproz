export type RateLimitPolicy = { name: string; limit: number; windowSeconds: number }

const policies = {
  read: { name: 'read', limit: 180, windowSeconds: 60 },
  write: { name: 'write', limit: 60, windowSeconds: 60 },
  login: { name: 'login', limit: 20, windowSeconds: 900 },
  mfa: { name: 'mfa-login', limit: 20, windowSeconds: 900 },
  contact: { name: 'contact', limit: 5, windowSeconds: 900 },
  sensitive: { name: 'sensitive', limit: 8, windowSeconds: 900 },
  export: { name: 'export', limit: 10, windowSeconds: 300 },
  payroll: { name: 'payroll-generate', limit: 6, windowSeconds: 300 },
  invoice: { name: 'invoice-generate', limit: 20, windowSeconds: 60 },
  credentialRead: { name: 'credential-read', limit: 20, windowSeconds: 60 },
  report: { name: 'report', limit: 60, windowSeconds: 60 },
  health: { name: 'health', limit: 6, windowSeconds: 60 },
} satisfies Record<string, RateLimitPolicy>

/** New routes inherit the default read/write budgets. */
export function getRateLimitPolicy(pathname: string, method: string): RateLimitPolicy {
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())
  if (pathname === '/api/admin/health') return policies.health
  if (write && pathname === '/api/login') return policies.login
  if (write && pathname === '/api/login/mfa') return policies.mfa
  if (write && pathname === '/api/submit-contact') return policies.contact
  if (write && /\/(?:change-password|reset-password|mfa|credentials|security-settings)(?:\/|$)/.test(pathname)) return policies.sensitive
  if (pathname.endsWith('/export')) return policies.export
  if (write && pathname === '/api/admin/payroll') return policies.payroll
  if (write && pathname.endsWith('/invoice-number')) return policies.invoice
  if (!write && pathname.endsWith('/credentials')) return policies.credentialRead
  if (!write && ['/api/admin/finance', '/api/admin/payroll', '/api/dashboard'].includes(pathname)) return policies.report
  return write ? policies.write : policies.read
}
