import { type ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { adminLogin, adminLoginVerify, adminLogout, webAuthnLoginBegin, webAuthnLoginFinish } from '@/api/auth'
import { startAuthentication } from '@simplewebauthn/browser'
import { getMe } from '@/api/me'
import { queryClient } from '@/lib/query-client'

/** Password-step outcome: either fully logged in (tokens stored), or a second-factor challenge to resolve
 *  next. `factors` tells the login page which affordances to show (TOTP/backup vs passkey). */
export type LoginStepResult =
  | { done: true }
  | { twoFactorRequired: true; challengeToken: string; factors: { totp: boolean; webauthn: boolean } }

interface AuthContextValue {
  isAuthenticated: boolean
  /** True while the existing httpOnly session is being verified on initial navigation. */
  isChecking: boolean
  /** True when the logged-in administrator must replace a one-time bootstrap password. */
  mustChangePassword: boolean
  /** Login (password step): stores tokens + bumps state on success, or returns a second-factor challenge. */
  login: (account: string, password: string) => Promise<LoginStepResult>
  /** Verify the challenge with a TOTP or backup code → stores tokens + bumps state. */
  verifyTwoFactor: (challengeToken: string, code?: string, backupCode?: string) => Promise<void>
  /** Verify the challenge with a passkey (assertion) → stores tokens + bumps state. */
  verifyPasskey: (challengeToken: string) => Promise<void>
  /** Refresh current identity after completing the forced initial password change. */
  completeInitialPasswordChange: () => Promise<void>
  /** Logout: calls backend revoke + clears tokens + navigates to /login. */
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const onLoginPage = pathname.endsWith('/login')
  const [authState, setAuthState] = useState<'checking' | 'authenticated' | 'unauthenticated'>(
    onLoginPage ? 'unauthenticated' : 'checking',
  )
  const [mustChangePassword, setMustChangePassword] = useState(false)

  const syncMe = useCallback(async () => {
    const me = await queryClient.fetchQuery({
      queryKey: ['admin', 'me'],
      queryFn: () => getMe(),
      staleTime: 0,
    })
    setMustChangePassword(me.mustChangePassword === true)
    return me
  }, [])

  // The session cookie is httpOnly, so the browser cannot inspect it locally. Verify it before
  // mounting any protected layout; otherwise the real console flashes until its first API call
  // discovers the expired/missing session and redirects.
  useEffect(() => {
    if (onLoginPage || authState !== 'checking') return
    let active = true
    void queryClient
      .fetchQuery({ queryKey: ['admin', 'me'], queryFn: () => getMe() })
      .then((me) => {
        if (active) {
          setMustChangePassword(me.mustChangePassword === true)
          setAuthState('authenticated')
        }
      })
      .catch(() => {
        if (active) {
          setMustChangePassword(false)
          setAuthState('unauthenticated')
        }
      })
    return () => {
      active = false
    }
  }, [authState, onLoginPage])

  const login = useCallback(
    async (account: string, password: string): Promise<LoginStepResult> => {
      const data = await adminLogin(account, password)
      if ('twoFactorRequired' in data) {
        // Password verified, but a second factor is required before any session is issued.
        return { twoFactorRequired: true, challengeToken: data.challengeToken, factors: data.factors }
      }
      await syncMe()
      setAuthState('authenticated')
      return { done: true }
    },
    [syncMe],
  )

  const verifyTwoFactor = useCallback(
    async (challengeToken: string, code?: string, backupCode?: string) => {
      await adminLoginVerify(challengeToken, code, backupCode)
      await syncMe()
      setAuthState('authenticated')
    },
    [syncMe],
  )

  const verifyPasskey = useCallback(
    async (challengeToken: string) => {
      const begin = await webAuthnLoginBegin(challengeToken)
      // The browser drives the platform authenticator; the backend generated the options.
      const assertion = await startAuthentication({ optionsJSON: begin.options })
      await webAuthnLoginFinish(challengeToken, begin.pendingToken, assertion)
      await syncMe()
      setAuthState('authenticated')
    },
    [syncMe],
  )

  const completeInitialPasswordChange = useCallback(async () => {
    await syncMe()
  }, [syncMe])

  const logout = useCallback(async () => {
    await adminLogout()
    queryClient.removeQueries({ queryKey: ['admin'] })
    setMustChangePassword(false)
    setAuthState('unauthenticated')
    navigate('/login', { replace: true })
  }, [navigate])

  const value = useMemo<AuthContextValue>(
    () => ({
      isAuthenticated: authState === 'authenticated',
      isChecking: authState === 'checking',
      mustChangePassword,
      login,
      verifyTwoFactor,
      verifyPasskey,
      completeInitialPasswordChange,
      logout,
    }),
    [
      authState,
      mustChangePassword,
      login,
      verifyTwoFactor,
      verifyPasskey,
      completeInitialPasswordChange,
      logout,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider')
  return ctx
}
