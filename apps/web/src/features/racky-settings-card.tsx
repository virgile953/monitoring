import { RotateCcwIcon } from 'lucide-react'
import { Racky } from '@/components/branding/racky/racky'
import { useRackyPreferences } from '@/components/branding/racky/use-racky-preferences'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

export function RackySettingsCard() {
  const { preferences, update, reset } = useRackyPreferences()
  const previewStatus = preferences.visible ? 'healthy' : 'idle'
  return (
    <Card className="mt-4">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-2">
        <div>
          <CardTitle className="text-sm">Racky mascot</CardTitle>
          <CardDescription>
            Local appearance preferences for the Rackonte mascot. These never affect monitoring,
            thresholds, alerts or server status.
          </CardDescription>
        </div>
        <Badge variant="outline">Saved in this browser</Badge>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center">
        <div className="flex size-28 items-center justify-center rounded-lg border bg-muted/20">
          {preferences.visible ? (
            <Racky
              size={92}
              status={previewStatus}
              variant="full"
              animated={preferences.animation !== 'static'}
              motionPreference={preferences.animation}
              label={`Racky preview (${preferences.animation})`}
            />
          ) : (
            <span className="text-[11px] text-muted-foreground">Mascot hidden</span>
          )}
        </div>
        <div className="space-y-3 text-xs">
          <div className="flex items-center justify-between gap-3 rounded-md border p-3">
            <div>
              <Label htmlFor="racky-visible" className="text-[11px]">
                Show Racky
              </Label>
              <p className="mt-0.5 text-[10px] text-muted-foreground">
                When hidden, compact contexts show the simple Rackonte mark instead.
              </p>
            </div>
            <Switch
              id="racky-visible"
              checked={preferences.visible}
              onCheckedChange={(visible) => update({ visible })}
            />
          </div>
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_200px] sm:items-center">
            <div>
              <Label htmlFor="racky-animation" className="text-[11px]">
                Animation preference
              </Label>
              <p className="mt-0.5 text-[10px] text-muted-foreground">
                The system reduced-motion setting always overrides full animations.
              </p>
            </div>
            <Select
              value={preferences.animation}
              onValueChange={(value) =>
                update({ animation: value as typeof preferences.animation })
              }
              disabled={!preferences.visible}
            >
              <SelectTrigger id="racky-animation" className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="full">Full animations</SelectItem>
                <SelectItem value="reduced">Reduced animations</SelectItem>
                <SelectItem value="static">Static mascot</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => reset()}
              disabled={preferences.visible && preferences.animation === 'full'}
            >
              <RotateCcwIcon /> Reset mascot preferences
            </Button>
            {import.meta.env.DEV ? (
              <a
                href="/dev/racky"
                className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
              >
                Open development playground
              </a>
            ) : null}
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
