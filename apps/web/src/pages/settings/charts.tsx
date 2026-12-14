import { createRoute } from '@tanstack/react-router'
import { RotateCcwIcon } from 'lucide-react'
import { PageHeader } from '@/components/page'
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
import { useChartPreferences } from '@/hooks/use-chart-preferences'
import {
  CHART_RANGE_OPTIONS,
  type ChartArea,
  resetChartPreferences,
  updateChartPreferences,
} from '@/lib/chart-preferences'
import { cn } from '@/lib/utils'
import { rootRoute } from '@/routes/root'
import { SettingsTabs } from './settings-layout'

const AREAS: Array<{ key: ChartArea; label: string; description: string }> = [
  {
    key: 'cpuMemory',
    label: 'CPU and memory',
    description: 'Machine detail CPU, memory, and temperature line charts.',
  },
  {
    key: 'storage',
    label: 'Storage',
    description: 'Filesystem utilization and disk I/O line charts.',
  },
  {
    key: 'network',
    label: 'Network',
    description: 'Machine detail download and upload throughput charts.',
  },
]

function ChartSmoothingSettings() {
  const preferences = useChartPreferences()
  const setRange = (key: string, enabled: boolean) => {
    updateChartPreferences({
      ranges: enabled
        ? [...preferences.ranges, key as (typeof CHART_RANGE_OPTIONS)[number]['key']]
        : preferences.ranges.filter((range) => range !== key),
    })
  }

  return (
    <div>
      <PageHeader
        title="Chart smoothing"
        description="Draw selected monitoring charts with a smooth curve. Recorded samples and hover values are never changed."
        actions={
          <Button variant="outline" size="sm" onClick={() => resetChartPreferences()}>
            <RotateCcwIcon className="size-3.5" />
            Reset defaults
          </Button>
        }
      />
      <SettingsTabs active="charts" />

      <div className="space-y-4">
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <CardTitle>Where curves apply</CardTitle>
                <CardDescription>
                  Machine-card sparklines show a fixed five-minute window ending at the latest
                  sample, independent of collector poll frequency. Machine-detail charts follow the
                  selected time range below. The speedtest graph uses phase-relative elapsed time,
                  so it has its own switch and ignores machine time ranges. Curves are rendering
                  only.
                </CardDescription>
              </div>
              <Badge variant="outline">Saved in this browser</Badge>
            </div>
          </CardHeader>
          <CardContent className="divide-y p-0">
            <PreferenceRow
              id="chart-smoothing-cards"
              label="Machine card sparklines"
              description="Small CPU and network histories in the overview and machine cards."
              checked={preferences.cards}
              onCheckedChange={(checked) => updateChartPreferences({ cards: checked })}
            />
            <PreferenceRow
              id="chart-smoothing-detail"
              label="Machine detail charts"
              description="Larger historical charts on machine pages. Select the chart areas that should use curves."
              checked={preferences.detail}
              onCheckedChange={(checked) => updateChartPreferences({ detail: checked })}
            />
            {AREAS.map((area) => (
              <PreferenceRow
                key={area.key}
                id={`chart-smoothing-${area.key}`}
                label={area.label}
                description={area.description}
                checked={preferences.areas[area.key]}
                disabled={!preferences.detail}
                onCheckedChange={(checked) =>
                  updateChartPreferences({ areas: { [area.key]: checked } })
                }
                className="pl-7"
              />
            ))}
            <PreferenceRow
              id="chart-smoothing-speedtest"
              label="Speedtest"
              description="Live download and upload graph in the machine Speedtest tab. Both phases start at zero and share an elapsed-time axis."
              checked={preferences.areas.speedtest}
              onCheckedChange={(checked) =>
                updateChartPreferences({ areas: { speedtest: checked } })
              }
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Time ranges</CardTitle>
            <CardDescription>
              Curves apply only to selected machine-detail ranges. Shorter windows stay straight for
              faster anomaly detection; custom ranges are never curved.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {CHART_RANGE_OPTIONS.map((range) => {
                const active = preferences.ranges.includes(range.key)
                return (
                  <label
                    key={range.key}
                    htmlFor={`chart-range-${range.key}`}
                    className={cn(
                      'flex cursor-pointer items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-xs transition-colors',
                      active ? 'bg-muted/50' : 'text-muted-foreground',
                    )}
                  >
                    <span>{range.label.replace('Last ', '')}</span>
                    <Switch
                      id={`chart-range-${range.key}`}
                      checked={active}
                      onCheckedChange={(checked) => setRange(range.key, checked)}
                    />
                  </label>
                )
              })}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Curve style</CardTitle>
            <CardDescription>
              Light uses a monotone curve that stays close to every sample. Strong uses a smoother
              Catmull-Rom spline. Both pass through every recorded sample; neither setting fills
              gaps or changes the raw figures shown in tooltips.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-3">
              <Label htmlFor="chart-smoothing-strength">Curve style</Label>
              <Select
                value={preferences.strength}
                onValueChange={(value) =>
                  updateChartPreferences({ strength: value === 'strong' ? 'strong' : 'light' })
                }
              >
                <SelectTrigger
                  id="chart-smoothing-strength"
                  aria-label="Curve style"
                  className="w-36"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="light">Light curve</SelectItem>
                  <SelectItem value="strong">Strong curve</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <p className="mt-3 text-[11px] text-muted-foreground">
              Hovering any chart still reports the exact collected value at that timestamp.
              Smoothing only changes the rendered line.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

function PreferenceRow({
  id,
  label,
  description,
  checked,
  disabled,
  onCheckedChange,
  className,
}: {
  id: string
  label: string
  description: string
  checked: boolean
  disabled?: boolean
  onCheckedChange: (checked: boolean) => void
  className?: string
}) {
  return (
    <div
      className={cn(
        'grid gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center',
        disabled && 'opacity-60',
        className,
      )}
    >
      <div>
        <Label htmlFor={id} className="text-xs">
          {label}
        </Label>
        <p className="mt-0.5 text-[11px] text-muted-foreground">{description}</p>
      </div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
    </div>
  )
}

export const settingsChartsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/charts',
  component: ChartSmoothingSettings,
})
