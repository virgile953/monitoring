import type { ReactNode } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'

export function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <div className="space-y-1">
      <Label className="text-[11px]">{label}</Label>
      {children}
      {hint ? <p className="text-[10px] text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

export function NumberField({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (value: number) => void
}) {
  return (
    <Field label={label}>
      <Input
        type="number"
        className="h-8 text-xs"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </Field>
  )
}

export function NullableNumberField({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string
  value: number | null
  min: number
  max: number
  onChange: (value: number | null) => void
}) {
  return (
    <Field label={label} hint="Blank means not enforced.">
      <Input
        type="number"
        className="h-8 text-xs"
        value={value ?? ''}
        min={min}
        max={max}
        onChange={(event) =>
          onChange(event.target.value === '' ? null : Number(event.target.value))
        }
      />
    </Field>
  )
}

export function ByteField({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (value: number) => void
}) {
  return (
    <Field label={label} hint="Expressed in GiB.">
      <Input
        type="number"
        className="h-8 text-xs"
        min={0}
        step={0.5}
        value={Number((value / 1024 ** 3).toFixed(2))}
        onChange={(event) => onChange(Math.round(Number(event.target.value) * 1024 ** 3))}
      />
    </Field>
  )
}

export function NullableByteField({
  label,
  value,
  onChange,
}: {
  label: string
  value: number | null
  onChange: (value: number | null) => void
}) {
  return (
    <Field label={label} hint="Expressed in GiB; blank disables the budget.">
      <Input
        type="number"
        className="h-8 text-xs"
        min={0}
        step={0.5}
        value={value === null ? '' : Number((value / 1024 ** 3).toFixed(2))}
        onChange={(event) =>
          onChange(
            event.target.value === '' ? null : Math.round(Number(event.target.value) * 1024 ** 3),
          )
        }
      />
    </Field>
  )
}

export function ToggleField({
  label,
  checked,
  onCheckedChange,
}: {
  label: string
  checked: boolean
  onCheckedChange: (value: boolean) => void
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-2">
      <span className="text-[11px]">{label}</span>
      <Switch checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  )
}

export function NumberInput({
  label,
  value,
  testId,
  onChange,
}: {
  label: string
  value: string
  testId?: string
  onChange: (value: string) => void
}) {
  return (
    <div className="space-y-1">
      <Label className="text-[11px]">{label}</Label>
      <Input
        type="number"
        data-testid={testId}
        className="h-8 text-xs"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}
