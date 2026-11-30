import { NextResponse } from 'next/server'
import { authConfig, authenticateUser, createSessionToken, getAuthConfigurationError, getConfiguredUsers, getRoleRedirect } from '@/lib/auth'
import { getAdminByEmail, getSecuritySettings, isFirestoreConfigured } from '@/lib/firestore'
import { createMfaLoginToken, MFA_LOGIN_COOKIE } from '@/lib/mfa'

import { limitLoginAccount } from '@/lib/api-rate-limit'
import { isLocalDevelopmentRequest } from '@/lib/local-development'

export async function POST(request: Request) {
  let body: unknown

  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ message: 'Invalid login request.' }, { status: 400 })
  }

  const { email, password } = (body && typeof body === 'object' ? body : {}) as { email?: unknown; password?: unknown }

  if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password || email.length > 254 || password.length > 1024) {
    return NextResponse.json({ message: 'Email and password are required.' }, { status: 400 })
  }

  const authConfigurationError = getAuthConfigurationError()
  if (authConfigurationError) {
    console.error(authConfigurationError)
    return NextResponse.json({ message: authConfigurationError }, { status: 503 })
  }

  if (getConfiguredUsers().length === 0 && !isFirestoreConfigured()) {
    return NextResponse.json(
      { message: 'Login is not configured yet. Add Admin credentials and Firebase settings to the environment.' },
      { status: 503 }
    )
  }

  const limited = await limitLoginAccount(email)
  if (limited) return limited

  try {
    const [user, security] = await Promise.all([
      authenticateUser(email, password),
      getSecuritySettings(),
    ])

    if (!user) {
      return NextResponse.json({ message: 'Invalid email or password.' }, { status: 401 })
    }

    const maxAge = security.sessionHours * 60 * 60

    if (user.role === 'admin' && isFirestoreConfigured()) {
      const admin = await getAdminByEmail(user.email)
      if (admin?.mfaEnabled && !isLocalDevelopmentRequest(request)) {
        const response = NextResponse.json({ role: 'admin', mfaRequired: true })
        response.cookies.set(MFA_LOGIN_COOKIE, createMfaLoginToken(admin.email, admin.sessionVersion), {
          httpOnly: true,
          sameSite: 'strict',
          secure: process.env.NODE_ENV === 'production',
          maxAge: 5 * 60,
          path: '/',
          priority: 'high',
        })
        return response
      }
    }

    const response = NextResponse.json({
      role: user.role,
      mustChangePassword: user.mustChangePassword || false,
      redirectTo: getRoleRedirect(user),
    })

    response.cookies.set(authConfig.cookieName, createSessionToken(user, maxAge), {
      httpOnly: true,
      sameSite: 'strict',
      secure: process.env.NODE_ENV === 'production',
      maxAge,
      path: '/',
      priority: 'high',
    })
    return response
  } catch (error) {
    console.error('Login failed unexpectedly:', error)
    return NextResponse.json({ message: 'The server could not complete login.' }, { status: 500 })
  }
}
