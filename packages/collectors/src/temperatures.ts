import { readdir } from 'node:fs/promises'
import type { TemperatureSample } from '@monitoring/protocol'
import { readNumber, readTrimmed } from './linux.ts'

export async function collectTemperatures(): Promise<TemperatureSample[]> {
  const samples: TemperatureSample[] = []
  let entries: string[] = []
  try {
    entries = (await readdir('/sys/class/hwmon')).filter((name) => name.startsWith('hwmon'))
  } catch {
    return samples
  }
  for (const hwmon of entries) {
    const base = `/sys/class/hwmon/${hwmon}`
    const chip = (await readTrimmed(`${base}/name`)) ?? hwmon
    let inputs: string[] = []
    try {
      inputs = (await readdir(base)).filter((name) => /^temp\d+_input$/.test(name))
    } catch {
      continue
    }
    for (const input of inputs) {
      const index = input.match(/^temp(\d+)_input$/)?.[1]
      if (!index) continue
      const value = await readNumber(`${base}/${input}`)
      if (value === null) continue
      const celsius = value / 1000
      if (!Number.isFinite(celsius) || celsius < -50 || celsius > 200) continue
      const label = (await readTrimmed(`${base}/temp${index}_label`)) ?? chip
      samples.push({ sensor: `${chip}/${index}`, label, celsius })
    }
  }
  return samples
}
