import crypto from 'crypto'
import { authConfig, verifySessionToken, type SessionUser, type UserRole } from './session-token'
export { authConfig, createSessionToken, verifySessionToken } from './session-token'
export type { SessionUser, UserRole } from './session-token'
import { getAdminByEmail, getStaffByEmail, isFirestoreConfigured, type SecuritySettings } from './firestore'
import 'server-only'


type LoginUser = SessionUser & {
  password: string
}

const PASSWORD_ITERATIONS = 600000
const MIN_SUPPORTED_PASSWORD_ITERATIONS = 120000
const PASSWORD_KEY_LENGTH = 32
const DUMMY_PASSWORD_HASH = '600000:00000000000000000000000000000000:7cc65cdc5b27253d91cfceca7106590fcb5db81eae6fbe18719ad6479cd18cc7'


export function getAuthConfigurationError() {
  if (process.env.NODE_ENV === 'production' && !process.env.AUTH_SECRET && !process.env.NEXTAUTH_SECRET) {
    return 'Server authentication is not configured. Add AUTH_SECRET to the deployment environment and redeploy.'
  }

  if (process.env.NODE_ENV === 'production' && !isFirestoreConfigured()) {
    return 'Server authentication storage is not configured.'
  }

  return null
}

function safeEqual(a: string, b: string) {
  const left = Buffer.from(a)
  const right = Buffer.from(b)

  if (left.length !== right.length) {
    return false
  }

  return crypto.timingSafeEqual(left, right)
}

export function getConfiguredUsers(): LoginUser[] {
  if (process.env.NODE_ENV === 'production') return []

  const users: LoginUser[] = []

  const adminEmail = process.env.ADMIN_EMAIL || process.env.ADMIN_LOGIN_EMAIL
  const adminPassword = process.env.ADMIN_PASSWORD || process.env.ADMIN_LOGIN_PASSWORD

  if (adminEmail && adminPassword) {
    users.push({
      email: adminEmail,
      password: adminPassword,
      role: 'admin',
      sessionVersion: 0,
    })
  }

  if (process.env.STAFF_LOGIN_EMAIL && process.env.STAFF_LOGIN_PASSWORD) {
    users.push({
      email: process.env.STAFF_LOGIN_EMAIL,
      password: process.env.STAFF_LOGIN_PASSWORD,
      role: 'staff',
      sessionVersion: 0,
    })
  }

  return users
}

function derivePasswordKey(password: string, salt: string, iterations: number) {
  return new Promise<Buffer>((resolve, reject) => {
    crypto.pbkdf2(password, salt, iterations, PASSWORD_KEY_LENGTH, 'sha256', (error, derivedKey) => {
      if (error) reject(error)
      else resolve(derivedKey)
    })
  })
}

export async function hashPassword(password: string, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = (await derivePasswordKey(password, salt, PASSWORD_ITERATIONS)).toString('hex')
  return `${PASSWORD_ITERATIONS}:${salt}:${hash}`
}

export async function verifyPassword(password: string, storedPassword: string) {
  const [iterations, salt, storedHash] = storedPassword.split(':')
  const iterationCount = Number(iterations)

  if (
    !Number.isInteger(iterationCount) ||
    iterationCount < MIN_SUPPORTED_PASSWORD_ITERATIONS ||
    iterationCount > 1_000_000 ||
    !/^[a-f0-9]{32}$/i.test(salt || '') ||
    !/^[a-f0-9]{64}$/i.test(storedHash || '')
  ) {
    return false
  }

  const hash = await derivePasswordKey(password, salt, iterationCount)

  return safeEqual(hash.toString('hex'), storedHash)
}

export function getPasswordValidationMessage(password: string, settings: SecuritySettings) {
  if (password.length < settings.minPasswordLength) {
    return `New password must be at least ${settings.minPasswordLength} characters.`
  }

  if (settings.requireUppercase && !/[A-Z]/.test(password)) {
    return 'New password must include an uppercase letter.'
  }

  if (settings.requireNumber && !/\d/.test(password)) {
    return 'New password must include a number.'
  }

  return null
}

export async function authenticateUser(email: string, password: string): Promise<SessionUser | null> {
  const normalizedEmail = email.trim().toLowerCase()

  if (isFirestoreConfigured()) {
    // Both collections are independent. Reading them together removes an entire
    // network round trip for staff logins while preserving admin precedence.
    const [admin, staff] = await Promise.all([
      getAdminByEmail(normalizedEmail),
      getStaffByEmail(normalizedEmail),
    ])

    if (admin?.active && await verifyPassword(password, admin.passwordHash)) {
      return {
        email: admin.email,
        role: 'admin',
        sessionVersion: admin.sessionVersion,
      }
    }

    if (staff?.active && await verifyPassword(password, staff.passwordHash)) {
      return {
        email: staff.email,
        role: 'staff',
        mustChangePassword: staff.mustChangePassword,
        sessionVersion: staff.sessionVersion,
      }
    }

    // Unknown and inactive accounts still perform the same expensive password
    // operation as a normal failed login to avoid exposing account existence.
    if (!admin?.active && !staff?.active) await verifyPassword(password, DUMMY_PASSWORD_HASH)

    return null
  }

  for (const user of isFirestoreConfigured() ? [] : getConfiguredUsers()) {
    const emailMatches = user.email.trim().toLowerCase() === normalizedEmail
    const passwordMatches = safeEqual(password, user.password)

    if (emailMatches && passwordMatches) {
      return {
        email: normalizedEmail,
        role: user.role,
        sessionVersion: user.sessionVersion,
      }
    }
  }

  return null
}


export async function verifyActiveSessionToken(
  token: string | undefined,
  options: { role?: UserRole; allowMustChangePassword?: boolean } = {},
): Promise<SessionUser | null> {
  const session = verifySessionToken(token)
  if (!session || (options.role && session.role !== options.role)) return null

  if (!isFirestoreConfigured()) {
    return process.env.NODE_ENV === 'production' ? null : session
  }

  if (session.role === 'admin') {
    const admin = await getAdminByEmail(session.email)
    if (!admin?.active || admin.sessionVersion !== session.sessionVersion) return null
    return { email: admin.email, role: 'admin', mustChangePassword: false, sessionVersion: admin.sessionVersion, expiresAt: session.expiresAt }
  }

  const staff = await getStaffByEmail(session.email)
  if (!staff?.active || staff.sessionVersion !== session.sessionVersion) return null
  if (staff.mustChangePassword && !options.allowMustChangePassword) return null

  return {
    email: staff.email,
    role: 'staff',
    mustChangePassword: staff.mustChangePassword,
    sessionVersion: staff.sessionVersion,
    expiresAt: session.expiresAt,
    clientAccess: staff.clientAccess,
  }
}

export function getRoleRedirect(user: SessionUser) {
  return user.role === 'admin' ? '/admin' : '/staff'
}
