import { EyeIcon, EyeOffIcon } from 'lucide-react'
import { useState } from 'react'
import {
  RACKY_STATUS_LABELS,
  type RackyReaction,
  type RackyStatus,
} from '@/components/branding/racky'
import { Racky } from '@/components/branding/racky/racky'
import { RACKY_STATUSES } from '@/components/branding/racky/racky.types'
import { useRackyPreferences } from '@/components/branding/racky/use-racky-preferences'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

const SIZES = [16, 24, 32, 40, 64, 96, 160, 256, 400]

export function RackyPlayground() {
  const { preferences, update, reset } = useRackyPreferences()
  const [status, setStatus] = useState<RackyStatus>('healthy')
  const [variant, setVariant] = useState<'full' | 'compact'>('full')
  const [interaction, setInteraction] = useState<'none' | 'follow-pointer' | 'cover-eyes'>(
    'follow-pointer',
  )
  const [reaction, setReaction] = useState<{ kind: RackyReaction; key: number } | null>(null)
  const [darkPreview, setDarkPreview] = useState(true)
  const [emailFocused, setEmailFocused] = useState(false)
  const [passwordFocused, setPasswordFocused] = useState(false)
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [mockPassword, setMockPassword] = useState('')
  const privacy = passwordFocused || passwordVisible

  const trigger = (kind: RackyReaction) => {
    setReaction({ kind, key: Date.now() })
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">Racky playground</h1>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Development-only visual harness. No authentication service is contacted and mock inputs
          are local-only. Use this page to inspect every persistent state, reaction and size.
        </p>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_300px]">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Interactive preview</CardTitle>
            <CardDescription>
              Current status: {status} — {RACKY_STATUS_LABELS[status]}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div
              data-testid="racky-preview-background"
              className="flex min-h-72 flex-col items-center justify-center gap-2 rounded-lg border p-4"
              style={{
                background: darkPreview ? '#0b111c' : '#f7f9fc',
                color: darkPreview ? '#edf6ff' : '#142033',
              }}
            >
              <span className="text-[10px] tracking-wider uppercase opacity-70">
                {darkPreview ? 'Dark background' : 'Light background'}
              </span>
              <Racky
                size={196}
                status={status}
                variant={variant}
                interaction={interaction}
                animated={preferences.animation !== 'static'}
                motionPreference={preferences.animation}
                reaction={reaction?.kind ?? null}
                reactionKey={reaction?.key}
                onReactionComplete={() => setReaction(null)}
                label={`Racky ${status}`}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setDarkPreview(!darkPreview)}>
                Toggle background preset: {darkPreview ? 'dark' : 'light'}
              </Button>
              <Button size="sm" variant="outline" onClick={() => trigger('wave')}>
                Wave
              </Button>
              <Button size="sm" variant="outline" onClick={() => trigger('success')}>
                Success
              </Button>
              <Button size="sm" variant="outline" onClick={() => trigger('failure')}>
                Failure
              </Button>
              <Button size="sm" variant="outline" onClick={() => trigger('recovery')}>
                Recovery
              </Button>
              <Button size="sm" variant="outline" onClick={() => setInteraction('cover-eyes')}>
                Cover eyes
              </Button>
              <Button size="sm" variant="outline" onClick={() => setInteraction('none')}>
                Uncover eyes
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Controls</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div>
              <Label htmlFor="playground-status">Status</Label>
              <Select value={status} onValueChange={(value) => setStatus(value as RackyStatus)}>
                <SelectTrigger id="playground-status" className="mt-1 h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RACKY_STATUSES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {value}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="playground-variant">Variant</Label>
              <Select
                value={variant}
                onValueChange={(value) => setVariant(value as 'full' | 'compact')}
              >
                <SelectTrigger id="playground-variant" className="mt-1 h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="full">Full</SelectItem>
                  <SelectItem value="compact">Compact</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="playground-interaction">Interaction</Label>
              <Select
                value={interaction}
                onValueChange={(value) =>
                  setInteraction(value as 'none' | 'follow-pointer' | 'cover-eyes')
                }
              >
                <SelectTrigger id="playground-interaction" className="mt-1 h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  <SelectItem value="follow-pointer">Follow pointer</SelectItem>
                  <SelectItem value="cover-eyes">Cover eyes</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="playground-motion">Animation preference</Label>
              <Select
                value={preferences.animation}
                onValueChange={(value) =>
                  update({ animation: value as typeof preferences.animation })
                }
              >
                <SelectTrigger id="playground-motion" className="mt-1 h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="full">Full animations</SelectItem>
                  <SelectItem value="reduced">Reduced animations</SelectItem>
                  <SelectItem value="static">Static mascot</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button size="sm" variant="outline" onClick={() => reset()}>
              Reset stored preferences
            </Button>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Mock login privacy interaction</CardTitle>
          <CardDescription>
            Focus password or show password to test the articulated eye-covering pose. No values
            leave this page.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-[auto_minmax(0,1fr)] md:items-center">
          <Racky
            size={150}
            status={passwordFocused || passwordVisible ? 'idle' : 'idle'}
            interaction={privacy ? 'cover-eyes' : emailFocused ? 'none' : 'follow-pointer'}
            gaze={emailFocused || passwordFocused ? 'down' : 'center'}
            motionPreference={preferences.animation}
            reaction={reaction?.kind ?? null}
            reactionKey={reaction?.key}
            onReactionComplete={() => setReaction(null)}
            label="Racky playground login preview"
          />
          <div className="max-w-sm space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="playground-email">Mock email</Label>
              <Input
                id="playground-email"
                value=""
                placeholder="operator@example.invalid"
                onFocus={() => setEmailFocused(true)}
                onBlur={() => setEmailFocused(false)}
                onChange={() => undefined}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="playground-password">Mock password</Label>
              <div className="relative">
                <Input
                  id="playground-password"
                  type={passwordVisible ? 'text' : 'password'}
                  value={mockPassword}
                  onChange={(event) => setMockPassword(event.target.value)}
                  onFocus={() => setPasswordFocused(true)}
                  onBlur={() => setPasswordFocused(false)}
                  className="pr-9"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="absolute top-1/2 right-1 -translate-y-1/2"
                  aria-label={passwordVisible ? 'Hide mock password' : 'Show mock password'}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setPasswordVisible((visible) => !visible)}
                >
                  {passwordVisible ? <EyeOffIcon /> : <EyeIcon />}
                </Button>
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Mock interaction: {privacy ? 'covering eyes' : emailFocused ? 'attentive' : 'idle'}
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Size previews</CardTitle>
          <CardDescription>
            Check recognizability from 16px favicon scale to 400px illustration.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-4">
          {SIZES.map((size) => (
            <div
              key={size}
              className="flex flex-col items-center gap-1 text-[10px] text-muted-foreground"
            >
              <Racky
                size={size}
                status={status}
                variant={size <= 32 ? 'compact' : variant}
                interaction="none"
                motionPreference={preferences.animation}
                label={`Racky at ${size} pixels`}
              />
              <span>{size}px</span>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  )
}
