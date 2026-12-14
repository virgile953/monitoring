import { PRODUCT } from '@monitoring/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { createRoute, useNavigate } from '@tanstack/react-router'
import { ActivityIcon, Loader2Icon, LockKeyholeIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { fetchSession, queryKeys } from '@/lib/api'
import { rootRoute } from '@/routes/root'

interface AuthError {
  message?: string
  code?: string
}

async function authRequest<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`/api/auth${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const payload = (await response.json().catch(() => ({}))) as T & AuthError
  if (!response.ok) throw new Error(payload.message ?? `Authentication failed (${response.status})`)
  return payload
}

export const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  beforeLoad: async ({ context }) => {
    const session = await context.queryClient.ensureQueryData({
      queryKey: queryKeys.session,
      queryFn: fetchSession,
      staleTime: 10_000,
    })
    if (session) {
      const { redirect } = await import('@tanstack/react-router')
      throw redirect({ to: '/' })
    }
  },
  component: LoginPage,
})

function LoginPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [twoFactorMode, setTwoFactorMode] = useState<'totp' | 'backup' | null>(null)
  const twoFactor = twoFactorMode !== null

  const login = useMutation({
    mutationFn: async () => {
      if (twoFactorMode) {
        await authRequest(
          twoFactorMode === 'totp' ? '/two-factor/verify-totp' : '/two-factor/verify-backup-code',
          { code },
        )
      } else {
        const result = await authRequest<{ twoFactorRedirect?: boolean }>('/sign-in/email', {
          email,
          password,
          rememberMe: true,
        })
        if (result.twoFactorRedirect) {
          setTwoFactorMode('totp')
          return
        }
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.session })
      const session = await fetchSession()
      if (!session) throw new Error('Session was not established')
      await navigate({ to: '/' })
    },
    onError: (error: Error) => toast.error(error.message),
  })

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-2.5">
          <div className="flex size-9 items-center justify-center rounded-lg border bg-card">
            <ActivityIcon className="size-5 text-primary" />
          </div>
          <div>
            <div className="text-sm font-semibold">
              {PRODUCT.name} · {PRODUCT.tagline}
            </div>
            <div className="text-[11px] text-muted-foreground">Private operations console</div>
          </div>
        </div>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {twoFactor ? 'Two-factor authentication' : 'Sign in'}
            </CardTitle>
            <CardDescription>
              {twoFactorMode === 'totp'
                ? 'Enter the six-digit code from your authenticator app.'
                : twoFactorMode === 'backup'
                  ? 'Enter one of the single-use backup codes you saved when enabling two-factor authentication.'
                  : 'Administrator access is restricted. Sessions expire automatically.'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault()
                login.mutate()
              }}
            >
              {login.error ? (
                <p
                  role="alert"
                  className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-xs text-destructive"
                >
                  {login.error.message}
                </p>
              ) : null}
              {twoFactor ? (
                <div className="space-y-1.5">
                  <Label htmlFor="code">
                    {twoFactorMode === 'backup' ? 'Backup code' : 'Authentication code'}
                  </Label>
                  <Input
                    id="code"
                    inputMode={twoFactorMode === 'backup' ? 'text' : 'numeric'}
                    autoComplete="one-time-code"
                    autoFocus
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    placeholder={twoFactorMode === 'backup' ? 'Backup code' : '000000'}
                    maxLength={twoFactorMode === 'backup' ? 64 : 6}
                  />
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="email">Email</Label>
                    <Input
                      id="email"
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="admin@example.com"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="password">Password</Label>
                    <Input
                      id="password"
                      type="password"
                      autoComplete="current-password"
                      required
                      minLength={12}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                    />
                  </div>
                </>
              )}
              <Button type="submit" className="w-full" disabled={login.isPending}>
                {login.isPending ? <Loader2Icon className="animate-spin" /> : <LockKeyholeIcon />}
                {twoFactor ? 'Verify code' : 'Sign in'}
              </Button>
              {twoFactor ? (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    className="w-full"
                    onClick={() => {
                      setTwoFactorMode(twoFactorMode === 'totp' ? 'backup' : 'totp')
                      setCode('')
                    }}
                  >
                    {twoFactorMode === 'totp' ? 'Use a backup code' : 'Use authenticator code'}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="w-full"
                    onClick={() => {
                      setTwoFactorMode(null)
                      setCode('')
                    }}
                  >
                    Back
                  </Button>
                </>
              ) : null}
            </form>
          </CardContent>
        </Card>
        <p className="mt-4 text-center text-[11px] text-muted-foreground">
          Public registration is disabled. Access requires an administrator-created account.
        </p>
      </div>
    </div>
  )
}
